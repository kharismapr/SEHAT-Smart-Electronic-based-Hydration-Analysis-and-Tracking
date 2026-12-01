import React, { useState, useEffect, useCallback, useRef } from 'react';
import { HistoryService } from '../services/historyService';
import { appendSensorTrend, getMeasurementTiming, SENSOR_WINDOW_MS } from '../utils/sensorTrends';
import {
  estimateHoursSinceHydration,
  classifyHydration,
  computeFilteredMean,
  estimateRmssdFromBpmSamples
} from '../utils/calculations';

/**
 * Custom Hook: useSehatTelemetry
 * 
 * Clinical Hardware & Session Control:
 * - 'c': Calibrate Grove GSR open-circuit baseline
 * - 's': Start 30-second continuous acquisition
 * - 'f': Flush partial window buffer and calculate features
 * - 'r': Reset recording state
 */
export const CLINICAL_WINDOW_SEC = 30;

export function useSehatTelemetry() {
  // Live biosignal telemetry feeds (ephemeral display only, updates gauges)
  const [rawSensors, setRawSensors] = useState({
    bpm: null,
    spo2: null,
    spo2Valid: false,
    gsr: null,
    rmssd: null,
    predictedHours: null,
    isLive: false,
    bridgeRunning: false
  });

  // State of measurement session
  const [measurementPhase, setMeasurementPhase] = useState('idle'); // 'idle' | 'sampling' | 'inferring'
  const [measurementProgress, setMeasurementProgress] = useState(0);
  const [secondsRemaining, setSecondsRemaining] = useState(CLINICAL_WINDOW_SEC);
  const [patientName, setPatientName] = useState('');
  const [sensorTrends, setSensorTrends] = useState([]);
  const [trendMode, setTrendMode] = useState('live');
  const [trendStart, setTrendStart] = useState(null);
  const traceRef = useRef({ mode: 'live', start: null, end: Infinity });
  const sessionClockRef = useRef(null);
  const lastSessionSampleRef = useRef(null);

  const freezeTrends = useCallback(() => {
    traceRef.current.mode = 'frozen';
    traceRef.current.end = Math.min(traceRef.current.end, Date.now());
    setTrendMode('frozen');
  }, []);

  // Persistent historical records (only finalized 30s results)
  const [history, setHistory] = useState(() => HistoryService.seedSampleDataIfEmpty());

  // Latest committed measurement result
  const [latestResult, setLatestResult] = useState(() => {
    const initial = HistoryService.getAll();
    return initial.length > 0 ? initial[0] : null;
  });

  const latestSensorsRef = useRef(rawSensors);
  useEffect(() => {
    latestSensorsRef.current = rawSensors;
  }, [rawSensors]);

  const patientNameRef = useRef(patientName);
  useEffect(() => {
    patientNameRef.current = patientName;
  }, [patientName]);

  const measurementPhaseRef = useRef(measurementPhase);
  useEffect(() => {
    measurementPhaseRef.current = measurementPhase;
  }, [measurementPhase]);

  const createEmptySampleBuffer = () => ({ bpm: [], rmssd: [], spo2: [], gsr: [] });
  const sessionSamplesRef = useRef(createEmptySampleBuffer());

  // 1. Initial Synchronize of History from SQLite Database
  useEffect(() => {
    let isMounted = true;
    const syncHistory = async () => {
      try {
        const remoteRecords = await HistoryService.fetchAllRemote();
        if (isMounted && remoteRecords) {
          setHistory(remoteRecords);
          setLatestResult(remoteRecords[0] || null);
        }
      } catch (err) {
        console.debug('History sync error:', err);
      }
    };
    syncHistory();
  }, []);

  // 2. High-Frequency Live Telemetry Poller (Every 250ms - Updates UI cards only, zero DB writes)
  useEffect(() => {
    let isMounted = true;

    const toNullableNum = (val) => {
      if (val === null || val === undefined || val === '') return null;
      const num = Number(val);
      return Number.isFinite(num) ? num : null;
    };

    const pollLiveSensors = async () => {
      try {
        const live = await HistoryService.fetchLiveTelemetry();
        if (!isMounted) return;
        const now = Date.now();
        const trace = traceRef.current;
        if (trace.mode !== 'frozen' && (trace.mode !== 'recording' || now <= trace.end)) {
          const snapshot = live || { timestamp: now, isLive: false };
          setSensorTrends(previous => appendSensorTrend(previous, snapshot, { ...trace, now }));
        }
        if (live) {
          const bpmNum = toNullableNum(live.bpm);
          const spo2Num = toNullableNum(live.spo2);
          const spo2Valid = live.spo2Valid === true && spo2Num !== null;
          const gsrNum = toNullableNum(live.gsr);
          const rmssdNum = toNullableNum(live.rmssd);

          if (measurementPhaseRef.current === 'sampling' && live.isLive &&
              now <= trace.end && live.timestamp >= trace.start && live.timestamp <= trace.end &&
              live.timestamp !== lastSessionSampleRef.current) {
            lastSessionSampleRef.current = live.timestamp;
            if (bpmNum !== null && bpmNum > 0) sessionSamplesRef.current.bpm.push(bpmNum);
            if (rmssdNum !== null && rmssdNum > 0) sessionSamplesRef.current.rmssd.push(rmssdNum);
            if (spo2Valid) sessionSamplesRef.current.spo2.push(spo2Num);
            if (gsrNum !== null && gsrNum > 0) sessionSamplesRef.current.gsr.push(gsrNum);
          }

          setRawSensors({
            bpm: bpmNum,
            spo2: spo2Valid ? spo2Num : null,
            spo2Valid,
            gsr: gsrNum,
            rmssd: rmssdNum,
            predictedHours: toNullableNum(live.predictedHours),
            isLive: Boolean(live.isLive),
            bridgeRunning: Boolean(live.bridgeRunning)
          });
        } else {
          setRawSensors(prev =>
            prev.isLive || prev.bridgeRunning || prev.bpm !== null || prev.gsr !== null || prev.spo2 !== null
              ? {
                  bpm: null,
                  spo2: null,
                  spo2Valid: false,
                  gsr: null,
                  rmssd: null,
                  predictedHours: null,
                  isLive: false,
                  bridgeRunning: false
                }
              : prev
          );
        }
      } catch {
        if (isMounted) {
          setRawSensors(prev =>
            prev.isLive || prev.bridgeRunning || prev.bpm !== null || prev.gsr !== null || prev.spo2 !== null
              ? {
                  bpm: null,
                  spo2: null,
                  spo2Valid: false,
                  gsr: null,
                  rmssd: null,
                  predictedHours: null,
                  isLive: false,
                  bridgeRunning: false
                }
              : prev
          );
        }
      }
    };

    const interval = setInterval(pollLiveSensors, 250);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, []);

  // =========================================================================
  // 4 Direct Hardware Command Actions ('c', 's', 'f', 'r')
  // =========================================================================

  // 1. Calibrate ('c')
  const handleCalibrate = useCallback(async () => {
    await HistoryService.sendDeviceCommand('c');
  }, []);

  // 2. Start ('s') -> Launches 30s Countdown
  const handleStart = useCallback(async () => {
    const accepted = await HistoryService.sendDeviceCommand('s', { patientName: patientNameRef.current.trim() });
    if (!accepted) return;
    sessionSamplesRef.current = createEmptySampleBuffer();
    lastSessionSampleRef.current = null;
    const start = Date.now();
    sessionClockRef.current = performance.now();
    traceRef.current = { mode: 'recording', start, end: start + SENSOR_WINDOW_MS };
    setSensorTrends([]);
    setTrendStart(start);
    setTrendMode('recording');
    measurementPhaseRef.current = 'sampling';
    setMeasurementPhase('sampling');
    setMeasurementProgress(0);
    setSecondsRemaining(CLINICAL_WINDOW_SEC);
  }, []);

  // 3. Flush ('f') -> Immediately forces window calculation
  const handleFlush = useCallback(() => {
    if (measurementPhaseRef.current !== 'sampling') return;
    freezeTrends();
    measurementPhaseRef.current = 'inferring';
    setMeasurementPhase('inferring');
  }, [freezeTrends]);

  // 4. Reset ('r') -> Clears current patient's physiological data, prediction & name (keeps history)
  const handleReset = useCallback(async () => {
    traceRef.current = { mode: 'live', start: null, end: Infinity };
    sessionClockRef.current = null;
    measurementPhaseRef.current = 'idle';
    setMeasurementPhase('idle');
    setSensorTrends([]);
    setTrendStart(null);
    setTrendMode('live');
    sessionSamplesRef.current = createEmptySampleBuffer();
    await HistoryService.sendDeviceCommand('r');
    await HistoryService.resetLiveTelemetry();
    setMeasurementProgress(0);
    setSecondsRemaining(CLINICAL_WINDOW_SEC);
    setLatestResult(null);
    setPatientName('');
    setRawSensors(prev => ({
      ...prev,
      bpm: null,
      spo2: null,
      spo2Valid: false,
      gsr: null,
      rmssd: null,
      predictedHours: null
    }));
  }, []);

  // Handle live sampling countdown (30s)
  useEffect(() => {
    if (measurementPhase !== 'sampling') return;

    const timer = setInterval(() => {
      const { progress, remaining, complete } = getMeasurementTiming(sessionClockRef.current, performance.now());

      setMeasurementProgress(progress);
      setSecondsRemaining(remaining);

      // When 30 seconds complete, transition to finalize & save
      if (complete) {
        clearInterval(timer);
        freezeTrends();
        measurementPhaseRef.current = 'inferring';
        setMeasurementPhase('inferring');
      }
    }, 100);

    return () => clearInterval(timer);
  }, [measurementPhase, freezeTrends]);

  // Handle Finalizing Result & Committing Single Record to SQLite
  useEffect(() => {
    if (measurementPhase !== 'inferring') return;

    // Send flush command 'f' to ESP32 to finalize window
    HistoryService.sendDeviceCommand('f');

    const finalizeTimer = setTimeout(async () => {
      const captured = latestSensorsRef.current;
      const samples = sessionSamplesRef.current;

      const filteredBpm =
        computeFilteredMean(samples.bpm, { min: 40, max: 180, decimals: 1 });
      const filteredRmssd =
        computeFilteredMean(samples.rmssd, { min: 1, max: 300, decimals: 1 }) ??
        estimateRmssdFromBpmSamples(samples.bpm, { min: 40, max: 180, decimals: 1 });
      const filteredSpo2 =
        computeFilteredMean(samples.spo2, { min: 70, max: 100, decimals: 1 });
      const filteredGsr =
        computeFilteredMean(samples.gsr, { min: 0.01, max: 100, decimals: 2 });

      const averagedReading = {
        bpm: filteredBpm,
        gsr: filteredGsr
      };

      // Check if the ML model on ESP32 provided an inferred hours estimate
      const modelHours = captured.predictedHours;
      const finalHours = (modelHours != null && !isNaN(modelHours))
        ? modelHours
        : estimateHoursSinceHydration(averagedReading);

      const finalStatus = classifyHydration(finalHours);

      const newRecord = {
        id: `meas_${Date.now()}`,
        timestamp: Date.now(),
        patientName: patientNameRef.current.trim() || null,
        bpm: filteredBpm,
        rmssd: filteredRmssd,
        spo2: filteredSpo2,
        spo2Valid: filteredSpo2 !== null,
        gsr: filteredGsr,
        hoursSinceHydration: finalHours,
        predictedHoursSinceHydration: finalHours,
        statusKey: finalStatus.key,
        notes: `${((traceRef.current.end - traceRef.current.start) / 1000).toFixed(1)}s Clinical Session (RMSSD: ${filteredRmssd != null ? `${filteredRmssd}ms` : '--'})`
      };

      // Commit ONLY THIS SINGLE RESULT to SQLite Database & History Table
      const updated = HistoryService.save(newRecord);
      sessionSamplesRef.current = createEmptySampleBuffer();
      setHistory(updated);
      setLatestResult(newRecord);
      setMeasurementPhase('idle');
    }, 1200);

    return () => clearTimeout(finalizeTimer);
  }, [measurementPhase]);

  const deleteMeasurement = useCallback(async (id) => {
    const updated = await HistoryService.deleteMeasurement(id);
    setHistory(previous => previous.filter(record => record.id !== id));
    setLatestResult(previous => previous?.id === id ? (updated[0] || null) : previous);
  }, []);

  // Clear history
  const clearHistory = useCallback(() => {
    const cleared = HistoryService.clear();
    setHistory(cleared);
    setLatestResult(null);
  }, []);

  const isMeasuring = measurementPhase === 'sampling' || measurementPhase === 'inferring';
  const isInferring = measurementPhase === 'inferring';

  return {
    rawSensors,
    sensorTrends,
    trendMode,
    trendStart,
    isConnected: Boolean(rawSensors.isLive),
    bridgeRunning: Boolean(rawSensors.bridgeRunning),
    latestResult,
    history,
    measurementPhase,
    isMeasuring,
    isInferring,
    measurementProgress,
    secondsRemaining,
    patientName,
    setPatientName,
    startMeasurement: handleStart,
    handleStart,
    handleCalibrate,
    handleFlush,
    handleReset,
    clearHistory,
    deleteMeasurement
  };
}

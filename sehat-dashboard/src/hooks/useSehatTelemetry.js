import React, { useState, useEffect, useCallback, useRef } from 'react';
import { HistoryService } from '../services/historyService';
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
        if (isMounted && remoteRecords && remoteRecords.length > 0) {
          setHistory(remoteRecords);
          setLatestResult(remoteRecords[0]);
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
        if (live) {
          const bpmNum = toNullableNum(live.bpm);
          const spo2Num = toNullableNum(live.spo2);
          const spo2Valid = live.spo2Valid === true && spo2Num !== null;
          const gsrNum = toNullableNum(live.gsr);
          const rmssdNum = toNullableNum(live.rmssd);

          if (measurementPhaseRef.current === 'sampling' || measurementPhaseRef.current === 'inferring') {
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
    sessionSamplesRef.current = createEmptySampleBuffer();
    await HistoryService.sendDeviceCommand('s', { patientName: patientNameRef.current.trim() });
    setMeasurementPhase('sampling');
    setMeasurementProgress(0);
    setSecondsRemaining(CLINICAL_WINDOW_SEC);
  }, []);

  // 3. Flush ('f') -> Immediately forces window calculation
  const handleFlush = useCallback(async () => {
    await HistoryService.sendDeviceCommand('f', { patientName: patientNameRef.current.trim() });
    setMeasurementPhase('inferring');
  }, []);

  // 4. Reset ('r') -> Clears current patient's physiological data, prediction & name (keeps history)
  const handleReset = useCallback(async () => {
    sessionSamplesRef.current = createEmptySampleBuffer();
    await HistoryService.sendDeviceCommand('r');
    await HistoryService.resetLiveTelemetry();
    setMeasurementPhase('idle');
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

    const intervalTime = 100; // update progress every 100ms
    const totalTicks = (CLINICAL_WINDOW_SEC * 1000) / intervalTime;
    let currentTick = 0;

    const timer = setInterval(() => {
      currentTick += 1;
      const progress = Math.min(100, Math.round((currentTick / totalTicks) * 100));
      const remaining = Math.max(0, Math.ceil((totalTicks - currentTick) * (intervalTime / 1000)));

      setMeasurementProgress(progress);
      setSecondsRemaining(remaining);

      // When 30 seconds complete, transition to finalize & save
      if (currentTick >= totalTicks) {
        clearInterval(timer);
        setMeasurementPhase('inferring');
      }
    }, intervalTime);

    return () => clearInterval(timer);
  }, [measurementPhase]);

  // Handle Finalizing Result & Committing Single Record to SQLite
  useEffect(() => {
    if (measurementPhase !== 'inferring') return;

    // Send flush command 'f' to ESP32 to finalize window
    HistoryService.sendDeviceCommand('f');

    const finalizeTimer = setTimeout(async () => {
      const captured = latestSensorsRef.current;
      const samples = sessionSamplesRef.current;

      const filteredBpm =
        computeFilteredMean(samples.bpm, { min: 40, max: 180, decimals: 1 }) ??
        (captured.bpm != null && captured.bpm >= 40 && captured.bpm <= 180 ? Number(captured.bpm.toFixed(1)) : null);
      const filteredRmssd =
        computeFilteredMean(samples.rmssd, { min: 1, max: 300, decimals: 1 }) ??
        (captured.rmssd != null && captured.rmssd > 0 ? Number(captured.rmssd.toFixed(1)) : null) ??
        estimateRmssdFromBpmSamples(samples.bpm, { min: 40, max: 180, decimals: 1 });
      const filteredSpo2 =
        computeFilteredMean(samples.spo2, { min: 70, max: 100, decimals: 1 }) ??
        (captured.spo2Valid && captured.spo2 != null ? Number(captured.spo2.toFixed(1)) : null);
      const filteredGsr =
        computeFilteredMean(samples.gsr, { min: 0.01, max: 100, decimals: 2 }) ??
        (captured.gsr != null && captured.gsr > 0 ? Number(captured.gsr.toFixed(2)) : null);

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
        notes: `30s Clinical Session (RMSSD: ${filteredRmssd != null ? `${filteredRmssd}ms` : '--'})`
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
    clearHistory
  };
}

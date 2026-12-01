import { useCallback, useEffect, useRef, useState } from 'react';
import { HistoryService } from '../services/historyService';
import { mergeSignalSamples } from '../utils/signalData';

export function useSensorSignals(measurementPhase) {
  const [samples, setSamples] = useState([]);
  const [mode, setMode] = useState('live');
  const [isLive, setIsLive] = useState(false);
  const [samplePeriodMs, setSamplePeriodMs] = useState(20);
  const modeRef = useRef('live');
  const previousPhase = useRef(measurementPhase);

  const changeMode = useCallback(next => {
    modeRef.current = next;
    setMode(next);
  }, []);

  useEffect(() => {
    if (measurementPhase === 'sampling' && previousPhase.current !== 'sampling') {
      setSamples([]);
      changeMode('recording');
    } else if (measurementPhase === 'idle' && previousPhase.current !== 'idle') {
      changeMode('frozen');
    }
    previousPhase.current = measurementPhase;
  }, [measurementPhase, changeMode]);

  useEffect(() => {
    let stopped = false;
    let timer;
    let cursor = 0;
    let epoch = null;
    let resetToken = null;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const data = await HistoryService.fetchSignalSamples(cursor, controller.signal);
        if (stopped) return;
        setIsLive(Boolean(data?.isLive));
        if (data) {
          if (epoch !== null && epoch !== data.epoch) {
            // Reset/reconnect/board restart: clear the previous trace and fetch anew.
            epoch = data.epoch;
            cursor = 0;
            if (modeRef.current !== 'frozen' || resetToken !== data.resetToken) {
              setSamples([]);
              if (modeRef.current === 'frozen') changeMode('live');
            }
            resetToken = data.resetToken;
          } else {
            epoch = data.epoch;
            resetToken = data.resetToken;
            cursor = data.cursor;
            const currentMode = modeRef.current;
            if (currentMode !== 'frozen') setSamplePeriodMs(data.samplePeriodMs === 250 ? 250 : 20);
            setSamples(previous => mergeSignalSamples(previous, data.samples, currentMode));
          }
        }
      } catch {
        if (!stopped) setIsLive(false);
      } finally {
        if (!stopped) timer = setTimeout(poll, 250);
      }
    };
    poll();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [changeMode]);

  const resumeLive = useCallback(() => {
    setSamples([]);
    changeMode('live');
  }, [changeMode]);

  return { samples, mode, isLive, samplePeriodMs, resumeLive };
}

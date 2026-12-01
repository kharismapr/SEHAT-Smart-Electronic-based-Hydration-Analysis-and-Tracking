export const LIVE_SIGNAL_MS = 15000;
export const SESSION_SIGNAL_MS = 30000;

export function mergeSignalSamples(previous, incoming, mode) {
  if (mode === 'frozen') return previous;
  const lastId = previous.at(-1)?.id ?? 0;
  const added = incoming.filter(sample => sample.id > lastId &&
    (mode !== 'recording' || sample.active));
  const combined = previous.concat(added);
  if (!combined.length) return combined;
  if (mode === 'recording') {
    const end = combined[0].time + SESSION_SIGNAL_MS;
    return combined.filter(sample => sample.time <= end).slice(0, 1600);
  }
  const start = combined.at(-1).time - LIVE_SIGNAL_MS;
  return combined.filter(sample => sample.time >= start).slice(-800);
}

export function toSignalChartData(samples, mode, samplePeriodMs = 20) {
  if (!samples.length) return [];
  const origin = mode === 'live' ? samples.at(-1).time : samples[0].time;
  const result = [];
  let previous = null;
  for (const sample of samples) {
    const seconds = (sample.time - origin) / 1000;
    if (previous && (sample.seq !== previous.seq + 1 || sample.time - previous.time > samplePeriodMs * 2)) {
      // An explicit null breaks the line; never draw across lost serial samples.
      result.push({ seconds: (previous.time - origin) / 1000 + 0.001, ir: null, gsr: null });
    }
    result.push({
      seconds,
      // Same finger-contact threshold used by the current sketch's live detector.
      ir: sample.ir !== null && sample.ir >= 30000 ? sample.ir : null,
      gsr: sample.gsr
    });
    previous = sample;
  }
  return result;
}

export const SENSOR_WINDOW_MS = 30_000;
const MAX_GAP_MS = 1_000;

function validNumber(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

// Keep source timestamps: polling the same backend snapshot is not a new sample.
export function appendSensorTrend(previous, live, { start = null, end = Infinity, now = Date.now() } = {}) {
  const timestamp = live?.timestamp;
  if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp > 3500 ||
      (start !== null && timestamp < start) || timestamp > end || timestamp <= (previous.at(-1)?.timestamp ?? -Infinity)) return previous;
  const point = {
    timestamp,
    bpm: live.isLive ? validNumber(live.bpm, 35, 220) : null,
    spo2: live.isLive && live.spo2Valid === true ? validNumber(live.spo2, 1, 100) : null,
    gsr: live.isLive ? validNumber(live.gsr, 0.01, 100) : null
  };
  return [...previous, point].filter(sample => sample.timestamp >= (start ?? timestamp - SENSOR_WINDOW_MS)).slice(-160);
}

export function toSensorTrendData(samples, start = null) {
  if (!samples.length) return [];
  const origin = start ?? Math.max(samples[0].timestamp, samples.at(-1).timestamp - SENSOR_WINDOW_MS);
  let previousTimestamp = null;
  let gsrWindow = [];
  let smoothedGsr = null;
  const data = [];
  for (const sample of samples) {
    if (previousTimestamp !== null && sample.timestamp - previousTimestamp > MAX_GAP_MS) {
      data.push({ seconds: (previousTimestamp - origin) / 1000 + 0.001, bpm: null, spo2: null, gsr: null });
      gsrWindow = [];
      smoothedGsr = null;
    }
    if (sample.gsr === null) {
      gsrWindow = [];
      smoothedGsr = null;
    } else {
      // Causal five-point median rejects spikes; a 1 s EMA smooths the trend.
      // This display filter does not replace the ESP32 model preprocessing.
      gsrWindow = [...gsrWindow, sample.gsr].slice(-5);
      const sorted = [...gsrWindow].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
      const alpha = 1 - Math.exp(-Math.min(sample.timestamp - previousTimestamp, MAX_GAP_MS) / 1000);
      smoothedGsr = smoothedGsr === null ? median : smoothedGsr + alpha * (median - smoothedGsr);
    }
    data.push({ seconds: (sample.timestamp - origin) / 1000, bpm: sample.bpm, spo2: sample.spo2, gsr: smoothedGsr });
    previousTimestamp = sample.timestamp;
  }
  return data;
}

export function getMeasurementTiming(start, now) {
  const elapsed = Math.max(0, now - start);
  return {
    progress: Math.min(100, Math.floor(elapsed / SENSOR_WINDOW_MS * 100)),
    remaining: Math.max(0, Math.ceil((SENSOR_WINDOW_MS - elapsed) / 1000)),
    complete: elapsed >= SENSOR_WINDOW_MS
  };
}

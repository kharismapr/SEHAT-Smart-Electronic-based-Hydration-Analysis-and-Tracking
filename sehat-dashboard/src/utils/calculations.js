/**
 * SEHAT Pure Calculation, Regression & Formatting Utilities
 * Isolated, testable pure functions.
 */
import { HYDRATION_RULES } from '../constants/config';

/**
 * SEHAT Physiological Regression Model (Empirical / Model Simulator)
 * 
 * Maps raw sensor features -> estimated hours since hydration (Regression output):
 * f(PPG, GSR, SpO2) -> Estimated Hours (y_hat)
 *
 * @param {object} params
 * @param {number} params.bpm - Heart rate in beats per minute
 * @param {number} params.gsr - Galvanic skin response / conductance in μS
 * @returns {number} Estimated hours since hydration (Regression result)
 */
export function estimateHoursSinceHydration({ bpm = 72, gsr = 8.0 } = {}) {
  // Biological heuristics:
  // 1. Lower GSR (reduced perspiration/conductance) strongly indicates longer dry interval
  // 2. Elevated resting heart rate (PPG) is a common compensation mechanism for blood volume loss
  const safeBpm = bpm != null && Number.isFinite(Number(bpm)) ? Number(bpm) : 72;
  const safeGsr = gsr != null && Number.isFinite(Number(gsr)) ? Number(gsr) : 8.0;
  const baselineGsr = 14.0; // Well-hydrated baseline conductance
  const gsrDeficit = Math.max(0, (baselineGsr - safeGsr) * 0.95);
  
  const baselineBpm = 68;
  const bpmDeficit = Math.max(0, (safeBpm - baselineBpm) * 0.09);
  
  const rawEstimate = gsrDeficit + bpmDeficit;
  
  // Bound prediction between 0.2 and 24.0 hours
  const boundedEstimate = Math.max(0.2, Math.min(24.0, rawEstimate));
  return parseFloat(boundedEstimate.toFixed(1));
}

/**
 * Classifies hydration status given the regression output (hours since hydration).
 * @param {number} hours - Inferred regression hours
 * @returns {object} The status configuration object
 */
export function classifyHydration(hours) {
  const numHours = parseFloat(hours) || 0;
  if (numHours > HYDRATION_RULES.DEHYDRATION_HOURS_THRESHOLD) {
    return HYDRATION_RULES.STATUS.AT_RISK;
  }
  return HYDRATION_RULES.STATUS.WELL_HYDRATED;
}

/**
 * Computes an outlier-filtered arithmetic mean for a list of sensor samples.
 * Filters out non-finite values, values outside [min, max], and outliers using IQR (1.5x)
 * with a ±2 SD fallback when IQR is zero.
 */
export function computeFilteredMean(samples, { min = -Infinity, max = Infinity, decimals = 1 } = {}) {
  if (!Array.isArray(samples) || samples.length === 0) return null;

  const valid = samples
    .map(Number)
    .filter((v) => Number.isFinite(v) && v >= min && v <= max);

  if (valid.length === 0) return null;

  const round = (val) => Number(val.toFixed(decimals));
  if (valid.length < 4) {
    const avg = valid.reduce((sum, v) => sum + v, 0) / valid.length;
    return round(avg);
  }

  const sorted = [...valid].sort((a, b) => a - b);
  const quantile = (arr, p) => {
    const idx = (arr.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return lo === hi ? arr[lo] : arr[lo] + (arr[hi] - arr[lo]) * (idx - lo);
  };

  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;

  let filtered;
  if (iqr > 0) {
    const lower = q1 - 1.5 * iqr;
    const upper = q3 + 1.5 * iqr;
    filtered = sorted.filter((v) => v >= lower && v <= upper);
  } else {
    const mean = sorted.reduce((sum, v) => sum + v, 0) / sorted.length;
    const sd = Math.sqrt(sorted.reduce((sum, v) => sum + (v - mean) ** 2, 0) / sorted.length);
    filtered = sd > 0 ? sorted.filter((v) => Math.abs(v - mean) <= 2 * sd) : sorted;
  }

  const target = filtered.length > 0 ? filtered : sorted;
  const finalAvg = target.reduce((sum, v) => sum + v, 0) / target.length;
  return round(finalAvg);
}

/**
 * Estimates HRV RMSSD (in ms) from a sequence of live BPM readings when
 * the microcontroller does not emit an on-device RMSSD value.
 * Deduplicates consecutive identical BPM prints (250ms polling) and filters
 * out extreme BPM outliers before computing RMSSD on RR intervals (60000 / BPM).
 */
export function estimateRmssdFromBpmSamples(samples, { min = 40, max = 180, decimals = 1 } = {}) {
  if (!Array.isArray(samples) || samples.length < 3) return null;

  const valid = samples
    .map(Number)
    .filter((v) => Number.isFinite(v) && v >= min && v <= max);

  if (valid.length < 3) return null;

  // Compute IQR bounds to drop extreme BPM spikes
  const sorted = [...valid].sort((a, b) => a - b);
  const q1 = sorted[Math.floor((sorted.length - 1) * 0.25)];
  const q3 = sorted[Math.floor((sorted.length - 1) * 0.75)];
  const iqr = q3 - q1;
  const inliers =
    iqr > 0
      ? valid.filter((v) => v >= q1 - 1.5 * iqr && v <= q3 + 1.5 * iqr)
      : valid;

  // Keep only consecutive distinct beat updates to avoid artificial 0 diffs from 250ms polling
  const distinctBpm = [];
  for (const bpm of inliers) {
    if (distinctBpm.length === 0 || Math.abs(bpm - distinctBpm[distinctBpm.length - 1]) > 0.05) {
      distinctBpm.push(bpm);
    }
  }

  if (distinctBpm.length < 3) return null;

  const rrIntervals = distinctBpm.map((bpm) => 60000 / bpm);
  let sumSqDiff = 0;
  let count = 0;
  for (let i = 1; i < rrIntervals.length; i += 1) {
    const diff = rrIntervals[i] - rrIntervals[i - 1];
    if (Math.abs(diff) <= 300) {
      sumSqDiff += diff * diff;
      count += 1;
    }
  }

  if (count === 0) return null;
  const rmssd = Math.sqrt(sumSqDiff / count);
  if (!Number.isFinite(rmssd) || rmssd <= 0) return null;
  return Number(Math.min(300, rmssd).toFixed(decimals));
}

/**
 * Formats a timestamp into human-readable date & time.
 */
export function formatDateTime(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

/**
 * Formats a timestamp into a short time string for charts.
 */
export function formatTimeOnly(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

/**
 * Converts an array of telemetry records into a downloadable CSV string.
 */
export function exportToCSVString(records) {
  if (!records || records.length === 0) return '';
  
  const headers = [
    'Timestamp',
    'Date & Time',
    'PPG (BPM)',
    'SpO2 (%)',
    'GSR (uS)',
    'Inferred Hours Dry (Regression)',
    'Classification'
  ];
  
  const rows = records.map(r => [
    r.timestamp,
    `"${new Date(r.timestamp).toISOString()}"`,
    r.bpm,
    r.spo2Valid && r.spo2 != null ? r.spo2 : '',
    r.gsr,
    r.hoursSinceHydration,
    `"${r.statusKey === 'AT_RISK' ? 'In Risk of Dehydration' : 'Well Hydrated'}"`
  ]);

  return [headers.join(','), ...rows.map(row => row.join(','))].join('\n');
}

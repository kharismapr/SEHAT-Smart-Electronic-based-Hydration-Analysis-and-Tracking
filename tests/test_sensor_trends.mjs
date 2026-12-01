import assert from 'node:assert/strict';
import { appendSensorTrend, toSensorTrendData, getMeasurementTiming } from '../sehat-dashboard/src/utils/sensorTrends.js';

const start = 100_000;
const snapshot = (offset, values = {}) => ({ timestamp: start + offset, isLive: true, bpm: 72, spo2: 98, spo2Valid: true, gsr: 5, ...values });
const append = (previous, offset, values = {}, options = {}) => appendSensorTrend(previous, snapshot(offset, values), {
  start, end: start + 30_000, now: start + offset, ...options
});
let samples = append([], 0);
assert.equal(append(samples, 0), samples, 'A repeated backend snapshot must not be counted twice');
assert.equal(append(samples, -1), samples, 'Pre-session readings are excluded');
assert.equal(append(samples, 30_001), samples, 'Readings after 30 s are excluded');
assert.equal(appendSensorTrend(samples, snapshot(250), { now: start + 5000 }), samples, 'Stale samples are excluded');
assert.equal(appendSensorTrend(samples, snapshot(250), { now: start }), samples, 'Future samples are excluded');
for (let ms = 250; ms <= 30_000; ms += 250) samples = append(samples, ms);
assert.equal(samples.length, 121);
assert.equal(toSensorTrendData(samples, start).at(-1).seconds, 30);

let rolling = [];
for (let ms = 0; ms <= 60_000; ms += 250) rolling = appendSensorTrend(rolling, snapshot(ms), { now: start + ms });
assert.equal(rolling.length, 121, 'Live traces retain at most 30 seconds');
assert.equal(toSensorTrendData(rolling).at(-1).seconds, 30);
assert.equal(getMeasurementTiming(0, 29_999).complete, false);
assert.deepEqual(getMeasurementTiming(0, 30_000), { progress: 100, remaining: 0, complete: true });
assert.equal(getMeasurementTiming(100, 36_000).complete, true, 'Delayed timers use elapsed time, not tick counts');

const invalid = append([], 0, { bpm: null, spo2Valid: false, gsr: -1 });
assert.deepEqual(toSensorTrendData(invalid, start)[0], { seconds: 0, bpm: null, spo2: null, gsr: null });
const outOfRange = append([], 0, { bpm: 300, spo2: 101, gsr: Infinity });
assert.equal(toSensorTrendData(outOfRange, start)[0].bpm, null);
const disconnected = append([], 0, { isLive: false });
assert.equal(toSensorTrendData(disconnected, start)[0].gsr, null);

let spike = [];
for (let ms = 0; ms <= 2000; ms += 250) spike = append(spike, ms, { gsr: ms === 1500 ? 95 : 5 });
assert.ok(toSensorTrendData(spike, start).every(point => point.gsr === 5), 'Median filter rejects an isolated GSR spike');
const gap = toSensorTrendData([...samples.slice(0, 2), snapshot(2500, { gsr: 7 })], start);
assert.equal(gap[2].gsr, null, 'Connection gaps break all chart lines');
assert.equal(gap[2].bpm, null);
assert.equal(gap[3].gsr, 7, 'Filtering restarts after a gap');
let missing = append(append([], 0), 250, { gsr: null });
missing = append(missing, 500, { gsr: 8 });
assert.equal(toSensorTrendData(missing, start).at(-1).gsr, 8, 'Invalid GSR resets the smoothing state');
console.log('Sensor trend checks passed: actual timestamps, deduplication, 30 s boundary, elapsed timing, invalid values, gaps and GSR filtering.');

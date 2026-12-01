import assert from 'node:assert/strict';
import { Server } from 'node:http';
import { SignalBuffer } from '../server/signalBuffer.js';
import { mergeSignalSamples, toSignalChartData } from '../sehat-dashboard/src/utils/signalData.js';

const point = (seq, extra = {}) => ({ seq, ms: seq * 20, ir: 103456, gsr: 2.345678, active: true, ...extra });
const buffer = new SignalBuffer(4);
assert.deepEqual(buffer.snapshot().samples, []);
buffer.append('board-A', [point(0), point(1), point(2)], 1000);
let snapshot = buffer.snapshot(0, 1100);
assert.equal(snapshot.isLive, true);
assert.equal(snapshot.samples.length, 3);
assert.equal(snapshot.samples[1].time - snapshot.samples[0].time, 20);
assert.equal(snapshot.samples[0].ir, 103456);
assert.equal(snapshot.samples[0].gsr, 2.345678);
buffer.append('board-A', [point(1), point(2)], 1200);
assert.equal(buffer.snapshot().samples.length, 3, 'HTTP retries are deduplicated');
buffer.append('board-A', [point(3, { ir: null, gsr: null }), point(5)], 1300);
snapshot = buffer.snapshot(0, 1400);
assert.equal(snapshot.samples.length, 4, 'Memory is bounded');
assert.equal(snapshot.samples[2].ir, null);
assert.equal(snapshot.samples[2].gsr, null);
assert.equal(buffer.snapshot(snapshot.cursor).samples.length, 0);
assert.equal(buffer.snapshot(0, 4000).isLive, false, 'No fresh samples means offline');
const chart = toSignalChartData(snapshot.samples, 'recording');
assert.equal(chart.length, 5, 'Lost sequence creates a real line break');
assert.equal(chart.at(-2).ir, null);
assert.equal(chart.at(-1).ir, 103456);
assert.equal(toSignalChartData([{ id: 1, time: 0, ...point(1) }, { id: 2, time: 100, ...point(2) }], 'live').length, 3, 'A device timing gap also breaks the line');
const epoch = snapshot.epoch;
buffer.append('board-B', [point(0)], 5000);
assert.notEqual(buffer.snapshot().epoch, epoch);
assert.equal(buffer.snapshot().samples.length, 1, 'Reconnect does not join old traces');
const token = buffer.snapshot().resetToken;
buffer.clear();
assert.equal(buffer.snapshot().resetToken, token, 'Disconnect preserves captured session identity');
buffer.clear('reset');
assert.notEqual(buffer.snapshot().resetToken, token);
buffer.append('bad', [point(1, { gsr: Infinity }), point(2, { ir: 0 }), { bpm: 72 }]);
assert.equal(buffer.snapshot().samples.length, 0, 'Invalid and summary values cannot create a waveform');
const wrap = new SignalBuffer();
wrap.append('board', [point(1, { ms: 0xfffffff0 }), point(2, { ms: 4 })], 1000);
assert.equal(wrap.samples[1].time - wrap.samples[0].time, 20, 'millis rollover preserves elapsed time');
const longSession = Array.from({ length: 1600 }, (_, index) => ({ id: index + 1, time: index * 20, ...point(index) }));
assert.equal(mergeSignalSamples([], longSession, 'recording').length, 1501);
assert.equal(mergeSignalSamples([], longSession, 'live').length, 751);
assert.equal(mergeSignalSamples([], [longSession[0]], 'frozen').length, 0);
assert.equal(mergeSignalSamples([], [longSession[0], { ...longSession[1], active: false }], 'recording').length, 1);
assert.equal(toSignalChartData([{ ...longSession[0], ir: 1000 }], 'live')[0].ir, null, 'No contact is a gap');

const liveBuffer = new SignalBuffer();
liveBuffer.append('serial-live', [point(0, { ms: 1000 }), point(1, { ms: 1257 })], 2000, 250);
const liveSnapshot = liveBuffer.snapshot();
assert.equal(liveSnapshot.samplePeriodMs, 250);
assert.equal(liveSnapshot.samples[1].time - liveSnapshot.samples[0].time, 257, 'Retain observed serial arrival timing');
assert.equal(toSignalChartData(liveSnapshot.samples, 'live', 250).length, 2, 'Slow serial readings remain visible');
liveBuffer.append('serial-live', [point(2, { ms: 2057 })], 2800, 250);
assert.equal(toSignalChartData(liveBuffer.samples, 'live', 250).length, 4, 'A missing live interval creates a gap');

// Exercise the actual Express routes on an OS-assigned port with an in-memory DB.
process.env.SEHAT_DB_PATH = ':memory:';
process.env.PORT = '0';
const originalListen = Server.prototype.listen;
let resolveListening;
const listening = new Promise(resolve => { resolveListening = resolve; });
Server.prototype.listen = function (...args) {
  this.once('listening', () => resolveListening(this));
  return originalListen.apply(this, args);
};
await import('../server/server.js');
const server = await listening;
Server.prototype.listen = originalListen;
const base = `http://127.0.0.1:${server.address().port}/api`;
const post = async (path, payload) => {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal(response.ok, true);
  return response.json();
};
const get = async path => (await (await fetch(`${base}${path}`)).json()).data;
try {
  const before = await get('/measurements');
  assert.deepEqual(before, [], 'Empty history remains empty without automatic demo seeding');
  assert.deepEqual((await get('/telemetry/signals')).samples, []);
  await post('/telemetry/live', { bpm: 72, gsr: 2.3 });
  assert.deepEqual((await get('/telemetry/signals')).samples, [], 'Gauge readings alone cannot generate a trace');
  await post('/telemetry/live', { signalStreamId: 'integration-board', signalSamples: [point(100), point(101)] });
  const data = await get('/telemetry/signals');
  assert.equal(data.samples.length, 2);
  assert.equal(data.samples[0].gsr, 2.345678);
  assert.deepEqual((await get(`/telemetry/signals?after=${data.cursor}`)).samples, []);
  assert.equal((await get('/measurements')).length, before.length, 'Waveforms never write measurement history');
  await post('/device/command', { command: 's' });
  assert.deepEqual((await get('/telemetry/signals')).samples, []);
  await post('/telemetry/live', { signalStreamId: 'new-session', signalSamples: [point(102)] });
  await post('/telemetry/reset', {});
  assert.deepEqual((await get('/telemetry/signals')).samples, []);
  await post('/telemetry/live', {
    signalStreamId: 'live-summary-serial', signalSamplePeriodMs: 250,
    signalSamples: [point(0, { ms: 1000, ir: 31060, gsr: 1.3672 }), point(1, { ms: 1250, ir: null, gsr: 0.2762 })]
  });
  const liveData = await get('/telemetry/signals');
  assert.equal(liveData.samplePeriodMs, 250);
  assert.equal(liveData.samples.length, 2);
  assert.equal(liveData.samples[0].ir, 31060);
  assert.equal(liveData.samples[1].ir, null);
  assert.equal(liveData.samples[1].gsr, 0.2762);
  assert.equal((await get('/measurements')).length, 0);

  await post('/measurements', { id: 'delete-this', bpm: 72, gsr: 2, predictedHoursSinceHydration: 4 });
  await post('/measurements', { id: 'keep-this', bpm: 74, gsr: 3, predictedHoursSinceHydration: 5 });
  assert.equal((await fetch(`${base}/measurements/delete-this`, { method: 'DELETE' })).ok, true);
  assert.deepEqual((await get('/measurements')).map(record => record.id), ['keep-this'], 'Delete only the selected database row');
  await fetch(`${base}/measurements/keep-this`, { method: 'DELETE' });
  assert.deepEqual(await get('/measurements'), [], 'Deleting the last record leaves history empty');
  console.log('Signal buffer, chart data, timing, gaps, session isolation and API checks passed');
} finally {
  await new Promise(resolve => server.close(resolve));
}

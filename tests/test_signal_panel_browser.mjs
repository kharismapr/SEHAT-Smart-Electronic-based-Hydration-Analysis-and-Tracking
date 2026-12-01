// Optional Edge smoke test. Replays an actual archived sensor CSV into an
// intercepted API; it never contacts the user's backend or writes patient data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edgePath = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const recordingDir = path.join(root, 'Data Acquisition/sehat_raw_data');
const recording = process.argv[2] || path.join(recordingDir, fs.readdirSync(recordingDir).filter(name => name.endsWith('_raw.csv')).sort()[0]);
const [header, ...rows] = fs.readFileSync(recording, 'utf8').trim().split(/\r?\n/);
const columns = header.split(',');
const values = rows.slice(0, 1500).map((row, index) => {
  const fields = row.split(',');
  const read = name => Number(fields[columns.indexOf(name)]);
  const ms = Math.round(read('elapsed_sec') * 1000);
  const ir = read('ppg_ir_raw');
  const gsr = read('gsr_conductance_us');
  return { id: index + 1, seq: index, ms, time: 100000 + ms,
    ir: Number.isFinite(ir) && ir > 0 ? ir : null,
    gsr: Number.isFinite(gsr) && gsr > 0 ? gsr : null, active: true };
});
assert.ok(values.length > 500 && values.some(point => point.ir !== null && point.gsr !== null));
const dist = path.join(root, 'sehat-dashboard/dist');
const staticServer = createServer((req, res) => {
  const relative = new URL(req.url, 'http://localhost').pathname;
  const file = path.resolve(dist, `.${relative === '/' ? '/index.html' : relative}`);
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => staticServer.listen(0, '127.0.0.1', resolve));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sehat-chart-browser-'));
const browser = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
let ws;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const deadline = Date.now() + 45000;
async function until(fn, label) {
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await pause(100);
  }
  throw new Error(`Timed out: ${label}`);
}
try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  await until(() => fs.existsSync(portFile), 'Edge DevTools');
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  const pending = new Map();
  const errors = [];
  let nextId = 1;
  let count = 0;
  let revision = 1;
  let live = false;
  let bridgeRunning = false;
  let samplePeriodMs = 20;
  let streamValues = values;
  let failDelete = true;
  let measurements = Array.from({ length: 9 }, (_, index) => ({
    id: `browser-history-${index}`, patientName: `Browser check ${index}`, timestamp: Date.now() - index * 1000,
    bpm: 72, gsr: 2, spo2: null, spo2Valid: false, hoursSinceHydration: 4
  }));
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.addEventListener('message', async event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const task = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) task?.reject(new Error(JSON.stringify(message.error)));
      else task?.resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.text);
    } else if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params;
      const url = new URL(request.url);
      let data = [];
      let responseCode = 200;
      if (url.pathname.endsWith('/telemetry/signals')) {
        const after = Number(url.searchParams.get('after') || 0);
        data = { epoch: `test:${revision}`, resetToken: `test:${revision}`, cursor: count,
          isLive: live, samplePeriodMs, samples: streamValues.slice(0, count).filter(point => point.id > after) };
      } else if (url.pathname.endsWith('/telemetry/live')) {
        data = { isLive: live, bridgeRunning, bpm: null, spo2: null, gsr: null, rmssd: null };
      } else if (url.pathname.endsWith('/bridge/start')) {
        bridgeRunning = true;
      } else if (url.pathname.endsWith('/bridge/stop')) {
        bridgeRunning = false;
      } else if (url.pathname.endsWith('/device/command')) {
        const body = JSON.parse(request.postData || '{}');
        if (body.command === 's') { revision++; count = 500; live = true; }
      } else if (url.pathname.endsWith('/telemetry/reset')) {
        revision++; count = 0; live = false;
      } else if (url.pathname.endsWith('/measurements') && request.method === 'GET') {
        data = measurements;
      } else if (url.pathname.includes('/measurements/') && request.method === 'DELETE') {
        if (failDelete) {
          responseCode = 500;
          failDelete = false;
        } else {
          const id = decodeURIComponent(url.pathname.split('/').at(-1));
          measurements = measurements.filter(record => record.id !== id);
        }
      }
      await send('Fetch.fulfillRequest', { requestId, responseCode,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
          { name: 'Access-Control-Allow-Methods', value: 'GET, POST, DELETE, OPTIONS' },
          { name: 'Access-Control-Allow-Headers', value: 'content-type' }],
        body: Buffer.from(JSON.stringify({ success: true, data })).toString('base64') });
    }
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result?.value;
  };
  const click = text => evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.includes(${JSON.stringify(text)})).click()`);
  const panel = `document.querySelector('[aria-labelledby="sensor-signal-heading"]')`;
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*localhost:5000/api/*' }] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1060, height: 789, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${staticServer.address().port}/` });
  await until(() => evaluate(`Boolean(${panel})`), 'signal panel render');
  await click('Run Bridge');
  await until(() => evaluate(`document.querySelector('header').textContent.includes('Stop Bridge')`), 'bridge starts');
  assert.equal(await evaluate(`Boolean(document.querySelector('#serial-monitor-panel'))`), false, 'Run Bridge must not open Serial Monitor');
  await click('Serial Monitor');
  await until(() => evaluate(`Boolean(document.querySelector('#serial-monitor-panel'))`), 'manual monitor open');
  await click('Serial Monitor');
  await until(() => evaluate(`!document.querySelector('#serial-monitor-panel')`), 'manual monitor close');
  const overview = await evaluate(`(() => {
    const classification = document.querySelector('[aria-label="Measurement overview"]').getBoundingClientRect();
    const section = document.querySelector('[aria-labelledby="physiological-heading"]');
    const cards = Array.from(section.querySelectorAll('.grid > div'));
    const boxes = cards.map(card => card.getBoundingClientRect());
    return {
      stacked: classification.bottom <= section.getBoundingClientRect().top,
      sameRow: boxes.length === 3 && boxes.every(box => Math.abs(box.top - boxes[0].top) < 1),
      labelAboveValue: cards.every(card => card.querySelector('p').getBoundingClientRect().bottom <= card.lastElementChild.getBoundingClientRect().top),
      compact: boxes.every(box => box.height >= 112 && box.height <= 128)
    };
  })()`);
  assert.equal(overview.stacked && overview.sameRow && overview.labelAboveValue && overview.compact, true, 'Three compact cards show labels above values below classification');
  assert.ok(await evaluate(`${panel}.getBoundingClientRect().bottom <= innerHeight`), 'Classification, readings and signals fit without scrolling');
  assert.ok(await evaluate(`${panel}.getBoundingClientRect().height < 260`), 'Monitoring charts stay compact');
  assert.equal(await evaluate(`${panel}.querySelectorAll('.recharts-line-curve').length`), 0, 'Empty API must not generate a waveform');

  // Delete the last row of the last page; failure must preserve it, success clamps pagination.
  await until(() => evaluate(`Boolean(document.querySelector('[aria-label="Next Page"]'))`), 'history loads');
  await evaluate(`document.querySelector('[aria-label="Next Page"]').click()`);
  await until(() => evaluate(`document.body.textContent.includes('Page 2 of 2')`), 'last history page');
  const deleteLast = `document.querySelector('[aria-label="Delete measurement Browser check 8"]').click()`;
  await evaluate(deleteLast);
  await until(() => evaluate(`Boolean(document.querySelector('[role="alert"]'))`), 'delete failure shown');
  assert.equal(measurements.length, 9);
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Delete measurement Browser check 8"]'))`), true);
  await evaluate(deleteLast);
  await until(() => evaluate(`document.querySelectorAll('tbody tr').length === 8`), 'delete returns to remaining history page');
  assert.equal(measurements.length, 8);
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('sehat_measurement_history_v1')).length`), 8);
  assert.equal(await evaluate(`Boolean(document.querySelector('[role="alert"]'))`), false);

  // Replay real archived IR/GSR pairs at the slower live-message cadence.
  streamValues = values.filter((_, index) => index % 12 === 0).slice(0, 30).map((point, index) => ({ ...point, id: index + 1, seq: index }));
  samplePeriodMs = 250;
  revision++;
  count = streamValues.length;
  live = true;
  await until(() => evaluate(`${panel}.querySelectorAll('.recharts-line-curve').length === 2 && ${panel}.textContent.includes('IR trend')`), 'live serial trend renders');
  assert.ok(await evaluate(`${panel}.querySelectorAll('.recharts-line-dot').length > 2`), 'Actual low-rate samples have visible dots');
  assert.ok(await evaluate(`${panel}.textContent.includes('~4 Hz')`), 'Slow trend is labelled clearly');
  streamValues = values;
  samplePeriodMs = 20;
  revision++;
  count = 800;
  live = true;
  await until(() => evaluate(`${panel}.querySelectorAll('.recharts-line-curve').length === 2`), 'archived data renders both traces');
  await evaluate(`document.querySelector('main').parentElement.scrollTop = 0`);
  await pause(200);
  const desktop = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(profile, 'desktop.png'), Buffer.from(desktop.data, 'base64'));
  await click('Start (s)');
  await until(() => evaluate(`${panel}.textContent.includes('Recording session')`), 'session recording');
  await click('Flush (f)');
  await until(() => evaluate(`${panel}.textContent.includes('Session captured')`), 'session freeze');
  const frozenPath = await evaluate(`${panel}.querySelector('.recharts-line-curve')?.getAttribute('d')`);
  count = 1200;
  live = false;
  await pause(600);
  assert.equal(await evaluate(`${panel}.querySelector('.recharts-line-curve')?.getAttribute('d')`), frozenPath);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
  await evaluate(`${panel}.scrollIntoView({ block: 'center' })`);
  await pause(200);
  const width = await evaluate(`${panel}.getBoundingClientRect().width`);
  assert.ok(width <= 390, 'Panel fits the mobile viewport');
  assert.equal(await evaluate(`(() => {
    const cards = Array.from(document.querySelector('[aria-labelledby="physiological-heading"]').querySelectorAll('.grid > div'));
    return cards[1].getBoundingClientRect().top >= cards[0].getBoundingClientRect().bottom;
  })()`), true, 'Physiological cards stack on mobile');
  const mobile = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(profile, 'mobile.png'), Buffer.from(mobile.data, 'base64'));
  await click('Reset (r)');
  await until(() => evaluate(`${panel}.querySelectorAll('.recharts-line-curve').length === 0`), 'reset clears session trace');
  assert.deepEqual(errors, []);
  console.log(`Browser checks passed (live serial trend, per-row delete/failure/pagination, manual monitor, desktop layout, raw CSV, recording, freeze, reset, mobile). Screenshots: ${profile}`);
} finally {
  ws?.close();
  browser.kill();
  await new Promise(resolve => staticServer.close(resolve));
}

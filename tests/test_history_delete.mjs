import assert from 'node:assert/strict';
import { HistoryService } from '../sehat-dashboard/src/services/historyService.js';
import { STORAGE_KEYS } from '../sehat-dashboard/src/constants/config.js';

// In-memory cache and intercepted HTTP: never touch the user's history/database.
const originalFetch = globalThis.fetch;
const originalStorage = globalThis.localStorage;
const cache = new Map();
globalThis.localStorage = {
  getItem: key => cache.get(key) ?? null,
  setItem: (key, value) => cache.set(key, value)
};
const records = [{ id: 'delete / this' }, { id: 'keep-this' }];
const key = STORAGE_KEYS.MEASUREMENT_HISTORY;
try {
  cache.set(key, JSON.stringify(records));
  let confirmDeletion;
  globalThis.fetch = (url, options) => {
    assert.equal(url, 'http://localhost:5000/api/measurements/delete%20%2F%20this');
    assert.equal(options.method, 'DELETE');
    return new Promise(resolve => { confirmDeletion = resolve; });
  };
  const pending = HistoryService.deleteMeasurement(records[0].id);
  assert.deepEqual(HistoryService.getAll(), records, 'Keep the cache until the database confirms success');
  confirmDeletion({ ok: true, json: async () => ({ success: true }) });
  assert.deepEqual(await pending, [records[1]]);
  assert.deepEqual(HistoryService.getAll(), [records[1]]);

  for (const response of [
    { ok: false },
    { ok: true, json: async () => ({ success: false }) }
  ]) {
    cache.set(key, JSON.stringify(records));
    globalThis.fetch = async () => response;
    await assert.rejects(HistoryService.deleteMeasurement(records[0].id));
    assert.deepEqual(HistoryService.getAll(), records, 'A rejected database deletion preserves the row');
  }
  globalThis.fetch = async () => { throw new Error('Offline'); };
  await assert.rejects(HistoryService.deleteMeasurement(records[0].id));
  assert.deepEqual(HistoryService.getAll(), records);
  console.log('Per-record delete, database confirmation, cache sync and failure preservation checks passed');
} finally {
  globalThis.fetch = originalFetch;
  if (originalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalStorage;
}

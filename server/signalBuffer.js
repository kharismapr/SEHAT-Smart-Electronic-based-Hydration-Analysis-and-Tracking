import { randomUUID } from 'node:crypto';

// Waveforms are ephemeral. Never derive them from BPM or saved summary records.
export class SignalBuffer {
  constructor(limit = 1600) {
    this.limit = limit;
    this.instance = randomUUID();
    this.revision = 0;
    this.resetVersion = 0;
    this.nextId = 1;
    this.clear();
  }

  clear(reason = 'stream') {
    if (reason === 'reset') this.resetVersion += 1;
    this.samples = [];
    this.source = null;
    this.samplePeriodMs = 20;
    this.lastSequence = -1;
    this.lastDeviceMs = null;
    this.lastTime = null;
    this.receivedAt = 0;
    this.revision += 1;
  }

  append(source, batch, now = Date.now(), samplePeriodMs = 20) {
    if (typeof source !== 'string' || !source || source.length > 80 || !Array.isArray(batch)) return;
    const valid = batch.slice(0, 256).filter(sample => sample &&
      Number.isInteger(sample.seq) && sample.seq >= 0 && sample.seq <= 0xffffffff &&
      Number.isInteger(sample.ms) && sample.ms >= 0 && sample.ms <= 0xffffffff &&
      (sample.ir === null || (Number.isFinite(sample.ir) && sample.ir > 0 && sample.ir < 0x3ffff)) &&
      (sample.gsr === null || (Number.isFinite(sample.gsr) && sample.gsr > 0)) &&
      typeof sample.active === 'boolean');
    if (!valid.length) return;
    const period = samplePeriodMs === 250 ? 250 : 20;
    if (source !== this.source || period !== this.samplePeriodMs) {
      this.clear();
      this.source = source;
      this.samplePeriodMs = period;
    }
    // Anchor the first batch to reception time, then keep device timing (and gaps).
    const initialTime = now - ((valid.at(-1).ms - valid[0].ms) >>> 0);
    for (const sample of valid) {
      if (sample.seq <= this.lastSequence) continue; // Retries must not duplicate points.
      const delta = this.lastDeviceMs === null ? 0 : ((sample.ms - this.lastDeviceMs) >>> 0);
      // A backwards device clock without a new source ID is malformed.
      if (delta > 60000) continue;
      const time = this.lastTime === null ? initialTime : this.lastTime + delta;
      this.samples.push({ id: this.nextId++, time, ...sample });
      this.lastSequence = sample.seq;
      this.lastDeviceMs = sample.ms;
      this.lastTime = time;
      this.receivedAt = now;
    }
    if (this.samples.length > this.limit) this.samples.splice(0, this.samples.length - this.limit);
  }

  snapshot(after = 0, now = Date.now()) {
    const latestId = this.nextId - 1;
    const cursor = Number.isSafeInteger(after) && after >= 0 && after <= latestId ? after : 0;
    return {
      epoch: `${this.instance}:${this.revision}`,
      resetToken: `${this.instance}:${this.resetVersion}`,
      cursor: latestId,
      isLive: this.receivedAt > 0 && now - this.receivedAt < 2000,
      samplePeriodMs: this.samplePeriodMs,
      samples: this.samples.filter(sample => sample.id > cursor)
    };
  }
}

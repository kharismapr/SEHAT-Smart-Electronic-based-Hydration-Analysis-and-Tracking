import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_PATH = process.env.SEHAT_DB_PATH || path.join(__dirname, 'sehat.db');

export const db = new DatabaseSync(DB_PATH);

// Initialize schema
db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS measurements (
    id TEXT PRIMARY KEY,
    timestamp INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    bpm REAL NOT NULL,
    gsr REAL NOT NULL,
    temperature REAL DEFAULT 0,
    humidity REAL DEFAULT 0,
    predicted_hours_since_hydration REAL NOT NULL,
    status_key TEXT NOT NULL,
    notes TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_measurements_timestamp ON measurements(timestamp DESC);
`);

// Existing installations already have the table; add optional SpO2 & patient_name columns in place.
const measurementColumns = new Set(db.prepare('PRAGMA table_info(measurements)').all().map(column => column.name));
if (!measurementColumns.has('spo2')) db.exec('ALTER TABLE measurements ADD COLUMN spo2 REAL');
if (!measurementColumns.has('spo2_valid')) db.exec('ALTER TABLE measurements ADD COLUMN spo2_valid INTEGER NOT NULL DEFAULT 0');
if (!measurementColumns.has('patient_name')) db.exec('ALTER TABLE measurements ADD COLUMN patient_name TEXT');
if (!measurementColumns.has('rmssd')) db.exec('ALTER TABLE measurements ADD COLUMN rmssd REAL');

/**
 * Predicts hours since hydration based on biological regression heuristic
 * Matches client model: f(PPG, GSR, SpO2) -> Estimated Hours (y_hat)
 */
export function calculateInference(bpm, gsr) {
  const baselineGsr = 14.0;
  const gsrDeficit = Math.max(0, (baselineGsr - gsr) * 0.95);

  const baselineBpm = 68;
  const bpmDeficit = Math.max(0, (bpm - baselineBpm) * 0.09);

  const rawEstimate = gsrDeficit + bpmDeficit;
  const boundedEstimate = Math.max(0.2, Math.min(24.0, rawEstimate));
  const predictedHours = parseFloat(boundedEstimate.toFixed(1));
  const statusKey = predictedHours > 10.0 ? 'AT_RISK' : 'WELL_HYDRATED';

  return { predictedHours, statusKey };
}

export const MeasurementRepository = {
  getAll(limit = 200) {
    const stmt = db.prepare(`
      SELECT 
        id,
        timestamp,
        created_at AS createdAt,
        patient_name AS patientName,
        bpm,
        rmssd,
        spo2,
        spo2_valid AS spo2Valid,
        gsr,
        predicted_hours_since_hydration AS hoursSinceHydration,
        predicted_hours_since_hydration AS predictedHoursSinceHydration,
        status_key AS statusKey,
        notes
      FROM measurements
      ORDER BY timestamp DESC, rowid DESC
      LIMIT ?
    `);
    return stmt.all(limit);
  },

  getLatest() {
    const stmt = db.prepare(`
      SELECT 
        id,
        timestamp,
        created_at AS createdAt,
        patient_name AS patientName,
        bpm,
        rmssd,
        spo2,
        spo2_valid AS spo2Valid,
        gsr,
        predicted_hours_since_hydration AS hoursSinceHydration,
        predicted_hours_since_hydration AS predictedHoursSinceHydration,
        status_key AS statusKey,
        notes
      FROM measurements
      ORDER BY timestamp DESC, rowid DESC
      LIMIT 1
    `);
    return stmt.get();
  },

  insert(record) {
    const id = record.id || `meas_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const timestamp = record.timestamp || Date.now();
    const createdAt = new Date(timestamp).toISOString();
    const patientName = typeof record.patientName === 'string' && record.patientName.trim()
      ? record.patientName.trim()
      : null;
    const bpm = record.bpm != null && Number.isFinite(Number(record.bpm)) ? Number(record.bpm) : 0;
    const rmssd = record.rmssd != null && Number.isFinite(Number(record.rmssd)) ? Number(record.rmssd) : null;
    const spo2Value = record.spo2 == null ? null : Number(record.spo2);
    const spo2Valid = record.spo2Valid === true && spo2Value !== null &&
      Number.isFinite(spo2Value) && spo2Value >= 0 && spo2Value <= 100;
    const spo2 = spo2Valid ? spo2Value : null;
    const gsr = record.gsr != null && Number.isFinite(Number(record.gsr)) ? Number(record.gsr) : 0;
    const temperature = Number(record.temperature ?? 0);
    const humidity = Number(record.humidity ?? 0);

    // If prediction is not provided by the sender, infer it on the server
    let predictedHours = record.predictedHoursSinceHydration ?? record.hoursSinceHydration;
    let statusKey = record.statusKey;

    if (predictedHours === undefined || predictedHours === null || Number.isNaN(Number(predictedHours))) {
      const inference = calculateInference(bpm, gsr);
      predictedHours = inference.predictedHours;
      statusKey = inference.statusKey;
    } else {
      predictedHours = Number(predictedHours);
      if (!statusKey) {
        statusKey = predictedHours > 10.0 ? 'AT_RISK' : 'WELL_HYDRATED';
      }
    }

    const stmt = db.prepare(`
      INSERT INTO measurements (
        id, timestamp, created_at, patient_name, bpm, rmssd, spo2, spo2_valid, gsr, temperature, humidity,
        predicted_hours_since_hydration, status_key, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      id,
      timestamp,
      createdAt,
      patientName,
      bpm,
      rmssd,
      spo2,
      spo2Valid ? 1 : 0,
      gsr,
      temperature,
      humidity,
      predictedHours,
      statusKey,
      record.notes || null
    );

    return {
      id,
      timestamp,
      createdAt,
      patientName,
      bpm,
      rmssd,
      spo2,
      spo2Valid: spo2Valid ? 1 : 0,
      gsr,
      hoursSinceHydration: predictedHours,
      predictedHoursSinceHydration: predictedHours,
      statusKey,
      notes: record.notes || null
    };
  },

  deleteById(id) {
    const stmt = db.prepare(`DELETE FROM measurements WHERE id = ?`);
    stmt.run(id);
    return true;
  },

  clearAll() {
    db.exec(`DELETE FROM measurements;`);
    return true;
  },

  seedDemoDataIfEmpty() {
    const countStmt = db.prepare(`SELECT COUNT(*) as count FROM measurements`);
    const { count } = countStmt.get();
    if (count > 0) return;

    const now = Date.now();
    for (let i = 12; i >= 0; i--) {
      const hoursAgo = i;
      const hoursPredicted = Math.max(0.5, (12 - i) * 1.1).toFixed(1);
      const bpm = Math.round(72 + Math.sin(i) * 6 + (hoursPredicted > 10 ? 12 : 0));
      const gsr = +(5.5 + Math.cos(i) * 1.2 - (hoursPredicted > 10 ? 2.5 : 0)).toFixed(2);

      this.insert({
        id: `sample_${i}`,
        timestamp: now - hoursAgo * 3600 * 1000,
        bpm,
        spo2: 98,
        spo2Valid: true,
        gsr,
        predictedHoursSinceHydration: parseFloat(hoursPredicted),
        statusKey: parseFloat(hoursPredicted) > 10 ? 'AT_RISK' : 'WELL_HYDRATED',
        notes: 'Initial synthetic seed calibration'
      });
    }
  }
};

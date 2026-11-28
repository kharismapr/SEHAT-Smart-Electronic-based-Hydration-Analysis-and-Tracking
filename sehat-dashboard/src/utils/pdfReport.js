import { jsPDF } from 'jspdf';
import { formatDateTime } from './calculations';

/**
 * Generates and downloads a simple clinical PDF report for a single patient measurement.
 */
export function downloadPatientReportPDF(record) {
  if (!record) return;

  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const patientName = (record.patientName && record.patientName.trim()) || '-';
  const isAtRisk = Number(record.hoursSinceHydration) > 10;
  const classification = isAtRisk ? 'In Risk of Dehydration' : 'Well Hydrated';
  const predictedHours =
    record.hoursSinceHydration != null && Number.isFinite(Number(record.hoursSinceHydration))
      ? `${Number(record.hoursSinceHydration).toFixed(1)} hours`
      : '--';

  const bpmNum = record.bpm != null ? Number(record.bpm) : null;
  const bpmText = bpmNum != null && Number.isFinite(bpmNum) && bpmNum > 0 ? `${bpmNum} BPM` : '--';

  let rmssdNum = record.rmssd != null ? Number(record.rmssd) : null;
  if ((rmssdNum == null || !Number.isFinite(rmssdNum) || rmssdNum <= 0) && typeof record.notes === 'string') {
    const match = record.notes.match(/RMSSD:\s*([\d.]+)/i);
    if (match) rmssdNum = Number(match[1]);
  }
  const rmssdText = rmssdNum != null && Number.isFinite(rmssdNum) && rmssdNum > 0 ? `${rmssdNum} ms` : '--';

  const spo2Text = record.spo2Valid && record.spo2 != null ? `${record.spo2} %` : '--';
  const gsrNum = record.gsr != null ? Number(record.gsr) : null;
  const gsrText = gsrNum != null && Number.isFinite(gsrNum) && gsrNum > 0 ? `${gsrNum} uS` : '--';
  const measuredAt = record.timestamp ? formatDateTime(record.timestamp) : '--';

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(5, 72, 103);
  doc.text('SEHAT', 20, 22);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(70, 90, 105);
  doc.text('Hydration Analysis Clinical Report', 20, 29);

  doc.setDrawColor(16, 129, 183);
  doc.setLineWidth(0.6);
  doc.line(20, 34, 190, 34);

  // Patient & Session Info
  let y = 46;
  const drawRow = (label, value) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(80, 95, 110);
    doc.text(label, 20, y);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(20, 30, 40);
    doc.text(String(value), 78, y);
    y += 8;
  };

  drawRow('Patient Name', patientName);
  drawRow('Measurement Time', measuredAt);

  // Physiological Data
  y += 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(5, 72, 103);
  doc.text('Physiological Data', 20, y);
  y += 3;
  doc.setDrawColor(210, 225, 235);
  doc.setLineWidth(0.3);
  doc.line(20, y, 190, y);
  y += 8;

  drawRow('Heart Rate (BPM)', bpmText);
  drawRow('HRV / PPG (RMSSD)', rmssdText);
  drawRow('Oxygen Saturation (SpO2)', spo2Text);
  drawRow('Skin Conductance (GSR)', gsrText);

  // Prediction Result
  y += 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(5, 72, 103);
  doc.text('Prediction Result', 20, y);
  y += 3;
  doc.setDrawColor(210, 225, 235);
  doc.line(20, y, 190, y);
  y += 8;

  drawRow('Predicted Interval Dry', predictedHours);
  drawRow('Classification', classification);

  // Footer
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(130, 145, 155);
  doc.text('SEHAT - Smart Electronic-based Hydration Analysis & Tracking', 20, 280);

  const safeName = patientName
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Patient';
  const dateTag = record.timestamp
    ? new Date(record.timestamp).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  doc.save(`SEHAT_Report_${safeName}_${dateTag}.pdf`);
}

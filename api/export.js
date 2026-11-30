// GET /api/export  → .xlsx download
//
// Builds the clinic's Excel report live from the same view the dashboard
// reads, so the sheet and the screen can never drift apart.
//
// Two sheets:
//   Appointments  — one row per booking, every field the front desk needs
//   Summary       — the counts an owner actually asks for
//
// Accepts the same filter params as /api/bookings, so "export what I'm
// looking at" works by just forwarding the query string.

import ExcelJS from 'exceljs';
import { requireAdmin } from '../lib/supabase.js';
import { fetchReport } from './bookings.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ message: 'Method not allowed.' });
  }

  const auth = await requireAdmin(req);
  if (!auth.ok) return res.status(auth.status).json({ message: auth.message });

  const { rows, error } = await fetchReport(auth.db, { ...req.query, limit: 1000 });
  if (error) {
    console.error('Export query failed', error);
    return res.status(500).json({ message: 'Could not build the export.' });
  }

  const wb = buildWorkbook(rows);

  const stamp = new Date().toISOString().slice(0, 10);
  const buf = await wb.xlsx.writeBuffer();

  res.setHeader('Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition',
    `attachment; filename="northline-appointments-${stamp}.xlsx"`);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(Buffer.from(buf));
}

// Pure and exported so it can be exercised without a database or a session.
export function buildWorkbook(rows) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Northline Health';
  wb.created = new Date();

  // ── Sheet 1: Appointments ──────────────────────────────────────
  const ws = wb.addWorksheet('Appointments', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  ws.columns = [
    { header: 'Reference',        key: 'reference',        width: 16 },
    { header: 'Booked at',        key: 'booked_at',        width: 18 },
    { header: 'Patient',          key: 'patient_name',     width: 22 },
    { header: 'Phone',            key: 'phone',            width: 17 },
    { header: 'Email',            key: 'email',            width: 26 },
    { header: 'Doctor',           key: 'doctor_name',      width: 22 },
    { header: 'Specialty',        key: 'specialty',        width: 16 },
    { header: 'Appt date',        key: 'appointment_date', width: 20 },
    { header: 'Appt time',        key: 'appointment_time', width: 12 },
    { header: 'Fee',              key: 'fee',              width: 9  },
    { header: 'Payment',          key: 'payment_mode',     width: 16 },
    { header: 'Call result',      key: 'call_result',      width: 15 },
    { header: 'Attending?',       key: 'attendance',       width: 17 },
    { header: 'Rescheduling',     key: 'reschedule_requested', width: 13 },
    { header: 'Cancelling',       key: 'cancel_requested', width: 12 },
    { header: 'Clinical Q',       key: 'clinical_question_raised', width: 11 },
    { header: 'URGENT',           key: 'urgent_flag',      width: 9  },
    { header: 'Callback no.',     key: 'callback_number',  width: 17 },
    { header: 'Follow-up note',   key: 'followup_note',    width: 42 },
    { header: 'Sentiment',        key: 'sentiment',        width: 11 },
    { header: 'Call secs',        key: 'duration_seconds', width: 10 },
    { header: 'Cost',             key: 'cost',             width: 9  },
    { header: 'Recording',        key: 'recording_url',    width: 30 },
  ];

  rows.forEach(r => ws.addRow({
    ...r,
    booked_at:            fmtDate(r.booked_at),
    reschedule_requested: yn(r.reschedule_requested),
    cancel_requested:     yn(r.cancel_requested),
    clinical_question_raised: yn(r.clinical_question_raised),
    urgent_flag:          yn(r.urgent_flag),
    duration_seconds:     r.duration_seconds ?? '',
    cost:                 r.cost ?? '',
  }));

  // header
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  head.alignment = { vertical: 'middle' };
  head.height = 22;
  ws.autoFilter = { from: 'A1', to: { row: 1, column: ws.columns.length } };

  // Colour the two columns the clinic scans first.
  const attendCol = ws.getColumn('attendance').number;
  const urgentCol = ws.getColumn('urgent_flag').number;

  ws.eachRow((row, i) => {
    if (i === 1) return;
    row.alignment = { vertical: 'top', wrapText: false };

    tint(row.getCell(attendCol), {
      'Confirmed':        ['FFDCFCE7', 'FF14532D'],
      'Wants reschedule': ['FFFEF3C7', 'FF78350F'],
      'Cancelling':       ['FFFEE2E2', 'FF7F1D1D'],
      'Wrong number':     ['FFFEE2E2', 'FF7F1D1D'],
      'Refused':          ['FFFEE2E2', 'FF7F1D1D'],
      'Unconfirmed':      ['FFF1F5F9', 'FF334155'],
      'Unknown':          ['FFF1F5F9', 'FF334155'],
    }[row.getCell(attendCol).value]);

    if (row.getCell(urgentCol).value === 'YES') {
      tint(row.getCell(urgentCol), ['FFDC2626', 'FFFFFFFF'], true);
    }
  });

  // ── Sheet 2: Summary ───────────────────────────────────────────
  const s = wb.addWorksheet('Summary');
  s.columns = [{ width: 30 }, { width: 14 }];

  const count = f => rows.filter(f).length;
  const lines = [
    ['Northline Health — call report', ''],
    ['Generated', fmtDate(new Date().toISOString())],
    ['', ''],
    ['Total bookings', rows.length],
    ['Confirmed on the call', count(r => r.appointment_confirmed === true)],
    ['Not confirmed', count(r => r.appointment_confirmed !== true)],
    ['', ''],
    ['Call answered', count(r => r.call_result === 'Answered')],
    ['Voicemail', count(r => r.call_result === 'Voicemail')],
    ['No answer', count(r => r.call_result === 'No answer')],
    ['Awaiting result', count(r => r.call_result === 'Awaiting result')],
    ['Never called', count(r => r.call_result === 'Not called')],
    ['', ''],
    ['Wants to reschedule', count(r => r.reschedule_requested === true)],
    ['Wants to cancel', count(r => r.cancel_requested === true)],
    ['Raised a clinical question', count(r => r.clinical_question_raised === true)],
    ['URGENT — flagged for clinician', count(r => r.urgent_flag === true)],
    ['', ''],
    ['Needs front-desk follow-up', count(r => r.needs_followup === true)],
    ['Total call spend (USD)', Number(rows.reduce((t, r) => t + (Number(r.cost) || 0), 0).toFixed(2))],
  ];
  lines.forEach(l => s.addRow(l));

  s.getRow(1).font = { bold: true, size: 14 };
  [4, 8, 14, 19].forEach(i => { s.getRow(i).font = { bold: true }; });
  const urgentRow = s.getRow(17);
  if (count(r => r.urgent_flag === true) > 0) {
    urgentRow.font = { bold: true, color: { argb: 'FFDC2626' } };
  }

  return wb;
}

function yn(v) {
  if (v === true) return 'YES';
  if (v === false) return 'no';
  return '';
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toISOString().slice(0, 16).replace('T', ' ');
}
function tint(cell, pair, bold = false) {
  if (!pair) return;
  const [bg, fg] = pair;
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
  cell.font = { color: { argb: fg }, bold };
}

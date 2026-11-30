// GET /api/feed?token=<FEED_TOKEN>  →  text/csv
//
// A CSV feed of the booking report, for Google Sheets IMPORTDATA:
//
//   =IMPORTDATA("https://your-app.vercel.app/api/feed?token=...")
//
// ── READ THIS BEFORE SHARING THE URL ──────────────────────────────
// Google Sheets cannot authenticate, so this endpoint is guarded only by
// the token in the query string. Anyone holding that URL gets patient
// names, phone numbers and emails — no login, no audit trail. A URL in a
// shared Sheet is one "share with anyone" click away from public.
//
// Mitigations built in:
//   · FEED_TOKEN is separate from WEBHOOK_SECRET, so you can rotate this
//     one without breaking call reporting.
//   · ?mask=1 redacts phone and email, leaving the operational columns
//     intact. Use it for any sheet you don't fully control.
//   · noindex headers so it never lands in a search engine.
//
// For real patient data, prefer /admin — it has actual login.

import { service } from '../lib/supabase.js';

const COLUMNS = [
  ['reference',                'Reference'],
  ['booked_at',                'Booked at'],
  ['patient_name',             'Patient'],
  ['phone',                    'Phone'],
  ['email',                    'Email'],
  ['doctor_name',              'Doctor'],
  ['specialty',                'Specialty'],
  ['appointment_date',         'Appt date'],
  ['appointment_time',         'Appt time'],
  ['fee',                      'Fee'],
  ['payment_mode',             'Payment'],
  ['call_result',              'Call result'],
  ['attendance',               'Attending?'],
  ['outcome',                  'Outcome'],
  ['reschedule_requested',     'Rescheduling'],
  ['cancel_requested',         'Cancelling'],
  ['clinical_question_raised', 'Clinical Q'],
  ['urgent_flag',              'URGENT'],
  ['callback_number',          'Callback no.'],
  ['followup_note',            'Follow-up note'],
  ['sentiment',                'Sentiment'],
  ['summary',                  'Summary'],
  ['duration_seconds',         'Call secs'],
  ['cost',                     'Cost'],
  ['needs_followup',           'Needs follow-up'],
];

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).send('Method not allowed.');
  }

  const secret = process.env.FEED_TOKEN;
  if (!secret) {
    return res.status(503).send('Feed not configured — set FEED_TOKEN.');
  }
  if (!timingSafeEqual(String(req.query?.token || ''), secret)) {
    return res.status(401).send('Unauthorized.');
  }

  const db = service();
  if (!db) return res.status(503).send('Database not configured.');

  let q = db.from('booking_report').select('*').order('booked_at', { ascending: false });

  if (req.query.status === 'followup')  q = q.eq('needs_followup', true);
  if (req.query.status === 'confirmed') q = q.eq('appointment_confirmed', true);
  if (req.query.status === 'urgent')    q = q.eq('urgent_flag', true);
  if (req.query.from) q = q.gte('booked_at', `${req.query.from}T00:00:00Z`);
  if (req.query.to)   q = q.lte('booked_at', `${req.query.to}T23:59:59Z`);

  q = q.limit(Math.min(Math.max(Number(req.query.limit) || 1000, 1), 5000));

  const { data, error } = await q;
  if (error) {
    console.error('Feed query failed', error.message);
    return res.status(500).send('Could not build the feed.');
  }

  const mask = req.query.mask === '1' || req.query.mask === 'true';

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  // Google's fetcher lives on a different origin than the Sheet.
  res.setHeader('Access-Control-Allow-Origin', '*');
  return res.status(200).send(toCsv(data || [], mask));
}

// Pure and exported so the escaping and masking can be tested without a
// database or a live request.
export function toCsv(rows, mask = false) {
  const lines = [COLUMNS.map(c => csv(c[1])).join(',')];
  for (const row of rows) {
    lines.push(COLUMNS.map(([key]) => csv(format(row, key, mask))).join(','));
  }
  return lines.join('\r\n');
}

// ── helpers ────────────────────────────────────────────────────────

function format(row, key, mask) {
  const v = row[key];

  if (mask && key === 'phone') return maskPhone(v);
  if (mask && key === 'email') return maskEmail(v);

  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'YES' : 'no';

  if (key === 'booked_at') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16).replace('T', ' ');
  }

  // Newlines inside a CSV field are legal but make a Sheet unreadable.
  return String(v).replace(/\s*<br\s*\/?>\s*/gi, ' ').replace(/[\r\n]+/g, ' ').trim();
}

function maskPhone(v) {
  if (!v) return '';
  const s = String(v);
  return s.length > 7 ? `${s.slice(0, 5)}•••${s.slice(-3)}` : '•••';
}

function maskEmail(v) {
  if (!v) return '';
  const [user, domain] = String(v).split('@');
  if (!domain) return '•••';
  return `${user.slice(0, 2)}•••@${domain}`;
}

// RFC 4180: quote everything, double any internal quotes. Quoting
// unconditionally avoids a whole class of bugs with commas in names,
// leading zeros on phone numbers, and values Sheets would coerce.
function csv(v) {
  return `"${String(v ?? '').replace(/"/g, '""')}"`;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

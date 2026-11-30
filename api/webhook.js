// POST /api/webhook?token=<WEBHOOK_SECRET>
//
// Receives OmniDimension's post-call report and writes the outcome next to
// the booking it belongs to.
//
// Set this URL on the agent's post-call config (webhook_url). Because the
// URL is public, the shared secret in ?token= is what stops anyone from
// POSTing fake outcomes into the clinic's records.
//
// Matching strategy, in order:
//   1. call_request_id  — deterministic, set by /api/book at dispatch
//   2. phone + recency  — most recent dispatched booking for that number
//                         in the last 6h that has no outcome yet
//   3. orphan row       — stored with booking_id null rather than dropped
//
// The full payload always lands in call_outcomes.raw, so nothing is lost
// even if OmniDimension changes its shape.

import { service } from '../lib/supabase.js';
import { findRequestId } from './book.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, message: 'Method not allowed.' });
  }

  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) {
    console.error('WEBHOOK_SECRET is not set — refusing to accept webhooks');
    return res.status(503).json({ ok: false, message: 'Webhook not configured.' });
  }

  const supplied = req.query?.token || req.headers['x-webhook-token'] || '';
  if (!timingSafeEqual(String(supplied), secret)) {
    console.warn('Rejected webhook with bad token');
    return res.status(401).json({ ok: false, message: 'Unauthorized.' });
  }

  const db = service();
  if (!db) return res.status(503).json({ ok: false, message: 'Database not configured.' });

  const body = typeof req.body === 'string' ? safeParse(req.body) : (req.body || {});
  const { requestId, phone, ...fields } = mapPayload(body);

  // ── find the booking ─────────────────────────────────────────────
  let bookingId = null;

  if (requestId) {
    const { data } = await db
      .from('bookings').select('id').eq('call_request_id', requestId).maybeSingle();
    if (data) bookingId = data.id;
  }

  if (!bookingId && phone) {
    const sixHoursAgo = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
    const { data } = await db
      .from('bookings')
      .select('id, call_outcomes(id)')
      .eq('phone', phone)
      .eq('call_dispatched', true)
      .gte('created_at', sixHoursAgo)
      .order('created_at', { ascending: false })
      .limit(5);
    const hit = (data || []).find(r => !r.call_outcomes?.length);
    if (hit) {
      bookingId = hit.id;
      console.log('Matched webhook by phone fallback', { phone, bookingId });
    }
  }

  if (!bookingId) {
    console.warn('Webhook could not be matched to a booking', { requestId, phone });
  }

  // ── write it ─────────────────────────────────────────────────────
  const row = { ...fields, booking_id: bookingId, call_request_id: requestId, raw: body };

  // A retry for the same booking updates rather than duplicating.
  const { error } = bookingId
    ? await db.from('call_outcomes').upsert(row, { onConflict: 'booking_id' })
    : await db.from('call_outcomes').insert(row);

  if (error) {
    console.error('Outcome write failed', error.message);
    return res.status(500).json({ ok: false, message: 'Could not record outcome.' });
  }

  console.log('Recorded outcome', {
    bookingId, requestId, outcome: fields.outcome, answered: fields.answered,
  });
  return res.status(200).json({
    ok: true, matched: Boolean(bookingId), outcome: fields.outcome,
  });
}

// ── payload mapping ────────────────────────────────────────────────
//
// Exported so it can be tested against real captured payloads without a
// database. OmniDimension's post-call shape isn't contractually fixed, so
// this reads tolerantly and the caller stores the raw body regardless.

export function mapPayload(body) {
  const ex        = deepFind(body, 'extracted_variables') || {};
  const requestId = findRequestId(body);
  const status    = String(pick(body, 'call_status', 'status') || '').toLowerCase();
  const outcome   = up(ex.outcome);
  const phone     = String(pick(body, 'to_number', 'customer_phone_number', 'phone') || '')
                      .replace(/[^\d+]/g, '');

  const isVoicemail = bool(pick(body, 'is_voicemail')) === true || outcome === 'VOICEMAIL';
  const answered    = isVoicemail
    ? false
    : status
      ? status === 'completed'
      : !['NO_ANSWER', 'VOICEMAIL'].includes(outcome || '');

  return {
    requestId,
    phone,
    call_log_id:              num(pick(body, 'call_log_id', 'call_recording_id', 'recording_id')),
    answered,
    is_voicemail:             isVoicemail,
    appointment_confirmed:    bool(ex.appointment_confirmed),
    outcome,
    clinical_question_raised: bool(ex.clinical_question_raised),
    urgent_flag:              bool(ex.urgent_flag),
    callback_number:          txt(ex.callback_number),
    followup_note:            txt(ex.followup_note),
    call_status:              status || null,
    sentiment:                txt(pick(body, 'sentiment_score', 'sentiment')),
    summary:                  txt(pick(body, 'summary', 'sentiment_analysis_details')),
    transcript:               txt(pick(body, 'call_conversation', 'full_conversation', 'transcript'), 20000),
    duration_seconds:         num(pick(body, 'call_duration_in_seconds', 'duration')),
    cost:                     num(pick(body, 'call_cost', 'aggregated_estimated_cost')),
    recording_url:            txt(pick(body, 'internal_recording_url', 'recording_url')),
  };
}

// ── helpers ────────────────────────────────────────────────────────

// "Not provided" / "null" / "" from an LLM extractor all mean nothing.
const EMPTY = new Set(['', 'null', 'none', 'n/a', 'na', 'not provided', 'unknown', 'undefined']);

function txt(v, max = 2000) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (EMPTY.has(s.toLowerCase())) return null;
  return s.slice(0, max);
}
function up(v) {
  const s = txt(v);
  return s ? s.toUpperCase().replace(/[\s-]+/g, '_') : null;
}
function bool(v) {
  if (typeof v === 'boolean') return v;
  const s = txt(v);
  if (s === null) return null;
  return ['true', 'yes', '1', 'y'].includes(s.toLowerCase());
}
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Look for a key at the top level, then one level down (payloads are often
// wrapped in { data: ... } or { call: ... }).
function pick(obj, ...keys) {
  for (const k of keys) {
    if (obj?.[k] !== undefined && obj[k] !== null) return obj[k];
  }
  for (const v of Object.values(obj || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const k of keys) {
        if (v[k] !== undefined && v[k] !== null) return v[k];
      }
    }
  }
  return undefined;
}

function deepFind(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  if (obj[key] && typeof obj[key] === 'object') return obj[key];
  for (const v of Object.values(obj)) {
    const hit = deepFind(v, key, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function safeParse(t) {
  try { return JSON.parse(t); } catch { return {}; }
}

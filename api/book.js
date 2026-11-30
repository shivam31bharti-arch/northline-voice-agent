// POST /api/book
//
// 1. Persists the booking to Supabase immediately (before any call), so a
//    booking is never lost because the phone leg failed.
// 2. Dispatches the OmniDimension confirmation call.
// 3. Records the returned call_request_id on the booking — this is the join
//    key the post-call webhook uses to find its way back to this row.
//
// Why not the agent's extracted booking_id? Because it comes back empty.
// Riley never reads the reference aloud (the prompt forbids it on voicemail),
// so there is nothing for the extractor to extract. Verified on call 6815256.
//
// Required env:
//   OMNIDIM_API_KEY, OMNIDIM_AGENT_ID
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
// Optional:
//   OMNIDIM_FROM_NUMBER_ID, DEMO_ALLOWED_NUMBERS

import { service } from '../lib/supabase.js';

const DISPATCH_URL = 'https://backend.omnidim.io/api/v1/calls/dispatch';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ called: false, message: 'Method not allowed.' });
  }

  const apiKey  = process.env.OMNIDIM_API_KEY;
  const agentId = process.env.OMNIDIM_AGENT_ID;
  const db      = service();

  const b = typeof req.body === 'string' ? safeParse(req.body) : (req.body || {});

  const phone = String(b.phone || '').replace(/[^\d+]/g, '');
  if (!/^\+\d{8,15}$/.test(phone)) {
    return res.status(400).json({ called: false, message: 'Invalid phone number.' });
  }

  const booking = {
    reference:        str(b.booking_id, `NH-${Date.now().toString(36).toUpperCase()}`),
    patient_name:     str(b.patient_name, 'Unknown'),
    email:            str(b.email, null),
    phone,
    doctor_name:      str(b.doctor_name, null),
    specialty:        str(b.specialty, null),
    appointment_date: str(b.appointment_date, null),
    appointment_time: str(b.appointment_time, null),
    fee:              str(b.fee, null),
    payment_mode:     str(b.payment_mode, null),
  };

  // ── 1. Save the booking first ────────────────────────────────────
  // A failure here must not block the call — the patient already
  // clicked Confirm and the appointment is real either way.
  let rowId = null;
  if (db) {
    const { data, error } = await db
      .from('bookings')
      .insert(booking)
      .select('id')
      .single();
    if (error) console.error('Booking insert failed', error.message);
    else rowId = data.id;
  } else {
    console.warn('Supabase not configured — booking not persisted');
  }

  // ── 2. Guardrails before spending money ──────────────────────────
  if (!apiKey || !agentId) {
    await markDispatch(db, rowId, false, 'OMNIDIM_API_KEY or OMNIDIM_AGENT_ID is not set.');
    return res.status(200).json({
      called: false,
      booking_id: booking.reference,
      message: 'OMNIDIM_API_KEY or OMNIDIM_AGENT_ID is not set.',
    });
  }

  const allow = (process.env.DEMO_ALLOWED_NUMBERS || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  if (allow.length && !allow.includes(phone)) {
    await markDispatch(db, rowId, false, 'Number not on the demo allowlist.');
    return res.status(200).json({
      called: false,
      booking_id: booking.reference,
      message: 'That number is not on the demo allowlist, so no call was placed.',
    });
  }

  // ── 3. Dispatch the call ─────────────────────────────────────────
  // These keys must match the {{variables}} in the agent prompt.
  const payload = {
    agent_id: Number(agentId),
    to_number: phone,
    call_context: {
      booking_id:       booking.reference,
      patient_name:     booking.patient_name     || 'there',
      doctor_name:      booking.doctor_name      || 'your doctor',
      specialty:        booking.specialty        || 'the clinic',
      appointment_date: booking.appointment_date || 'your scheduled date',
      appointment_time: booking.appointment_time || 'your scheduled time',
      fee:              booking.fee              || 'the standard visit fee',
      payment_mode:     booking.payment_mode     || 'the method you selected',
    },
  };
  if (process.env.OMNIDIM_FROM_NUMBER_ID) {
    payload.from_number_id = Number(process.env.OMNIDIM_FROM_NUMBER_ID);
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);

    const r = await fetch(DISPATCH_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    clearTimeout(timer);

    const text = await r.text();
    const data = safeParse(text);

    if (!r.ok) {
      console.error('OmniDimension dispatch failed', r.status, text);
      await markDispatch(db, rowId, false, `Call service returned ${r.status}.`, data);
      return res.status(200).json({
        called: false,
        booking_id: booking.reference,
        message: `Call service returned ${r.status}.`,
      });
    }

    const requestId = findRequestId(data);
    if (!requestId) {
      // Not fatal — the webhook falls back to phone+time matching.
      console.warn('No call_request_id found in dispatch response:', text.slice(0, 500));
    }

    if (db && rowId) {
      await db.from('bookings').update({
        call_dispatched: true,
        call_request_id: requestId,
        dispatch_raw: data,
        dispatch_error: null,
      }).eq('id', rowId);
    }

    console.log('Dispatched call', { booking: booking.reference, requestId, to: phone });
    return res.status(200).json({
      called: true,
      booking_id: booking.reference,
      data,
    });

  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    const message = aborted ? 'Call service timed out.' : 'Could not reach the call service.';
    console.error('Dispatch error', err);
    await markDispatch(db, rowId, false, message);
    return res.status(200).json({
      called: false,
      booking_id: booking.reference,
      message,
    });
  }
}

// ── helpers ────────────────────────────────────────────────────────

async function markDispatch(db, rowId, dispatched, error, raw) {
  if (!db || !rowId) return;
  const patch = { call_dispatched: dispatched, dispatch_error: error || null };
  if (raw !== undefined) patch.dispatch_raw = raw;
  const { error: e } = await db.from('bookings').update(patch).eq('id', rowId);
  if (e) console.error('markDispatch failed', e.message);
}

// The dispatch response shape isn't contractually documented, and the id
// has been seen nested under different keys. Rather than guess one path,
// walk the object for the first plausible request id. The raw response is
// stored on the booking either way, so a miss is diagnosable, not silent.
const ID_KEYS = new Set([
  'call_request_id', 'callRequestId',
  'request_id', 'requestId',
  'call_id', 'callId',
  'id',
]);

export function findRequestId(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;

  for (const [k, v] of Object.entries(obj)) {
    if (ID_KEYS.has(k)) {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && /^\d{4,}$/.test(v)) return Number(v);
      // e.g. call_request_id: { id: 6399157 }
      if (v && typeof v === 'object' && typeof v.id === 'number') return v.id;
    }
  }
  for (const v of Object.values(obj)) {
    const hit = findRequestId(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function str(v, fallback) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s.slice(0, 200) : fallback;
}
function safeParse(t) {
  try { return JSON.parse(t); } catch { return {}; }
}

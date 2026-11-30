// GET /api/bookings
//
// Feeds the /admin dashboard. Requires a signed-in user who is on the
// admin_users allowlist — enforced twice over: once here, and again by
// row-level security on the query itself.
//
// Query params (all optional):
//   from=YYYY-MM-DD      bookings created on or after
//   to=YYYY-MM-DD        bookings created on or before
//   status=followup      only rows needing front-desk action
//   status=confirmed     only confirmed appointments
//   status=uncalled      dispatched but no result yet
//   q=<text>             match name, phone, email or reference
//   limit=<n>            default 200, max 1000

import { requireAdmin } from '../lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ message: 'Method not allowed.' });
  }

  const auth = await requireAdmin(req);
  if (!auth.ok) return res.status(auth.status).json({ message: auth.message });

  const { rows, error } = await fetchReport(auth.db, req.query || {});
  if (error) {
    console.error('Report query failed', error);
    return res.status(500).json({ message: 'Could not load bookings.' });
  }

  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ rows, count: rows.length, stats: summarise(rows) });
}

// Shared by /api/export so the spreadsheet and the screen can never disagree.
export async function fetchReport(db, q) {
  let query = db.from('booking_report').select('*').order('booked_at', { ascending: false });

  if (q.from) query = query.gte('booked_at', `${q.from}T00:00:00Z`);
  if (q.to)   query = query.lte('booked_at', `${q.to}T23:59:59Z`);

  if (q.status === 'followup')  query = query.eq('needs_followup', true);
  if (q.status === 'confirmed') query = query.eq('appointment_confirmed', true);
  if (q.status === 'uncalled')  query = query.eq('call_result', 'Awaiting result');
  if (q.status === 'urgent')    query = query.eq('urgent_flag', true);

  if (q.q) {
    const term = String(q.q).replace(/[%,()]/g, '').slice(0, 80);
    query = query.or(
      `patient_name.ilike.%${term}%,phone.ilike.%${term}%,` +
      `email.ilike.%${term}%,reference.ilike.%${term}%`
    );
  }

  const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 1000);
  query = query.limit(limit);

  const { data, error } = await query;
  return { rows: data || [], error };
}

function summarise(rows) {
  const n = k => rows.filter(k).length;
  return {
    total:        rows.length,
    confirmed:    n(r => r.appointment_confirmed === true),
    unconfirmed:  n(r => r.appointment_confirmed !== true),
    answered:     n(r => r.call_result === 'Answered'),
    no_answer:    n(r => r.call_result === 'No answer' || r.call_result === 'Voicemail'),
    reschedule:   n(r => r.reschedule_requested === true),
    cancelled:    n(r => r.cancel_requested === true),
    urgent:       n(r => r.urgent_flag === true),
    needs_action: n(r => r.needs_followup === true),
    call_spend:   Number(rows.reduce((s, r) => s + (Number(r.cost) || 0), 0).toFixed(4)),
  };
}

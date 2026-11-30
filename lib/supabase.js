// Shared Supabase clients.
//
// Two very different keys, two very different trust levels:
//
//   service()  → SUPABASE_SERVICE_ROLE_KEY. Bypasses row-level security.
//                Server-side only. If this ever reaches the browser,
//                every patient record is public. Never import this from
//                anything that gets bundled into a page.
//
//   asUser()   → the caller's own access token from the browser session.
//                RLS applies, so an authenticated non-admin sees nothing.

import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL;

export function service() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!URL || !key) return null;
  return createClient(URL, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function asUser(accessToken) {
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!URL || !anon || !accessToken) return null;
  return createClient(URL, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

// Pull the bearer token off an incoming request.
export function bearer(req) {
  const h = req.headers?.authorization || req.headers?.Authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

// Verify the caller is signed in AND on the admin allowlist.
// Returns { ok: true, email } or { ok: false, status, message }.
export async function requireAdmin(req) {
  const token = bearer(req);
  if (!token) {
    return { ok: false, status: 401, message: 'Not signed in.' };
  }

  const db = asUser(token);
  if (!db) {
    return { ok: false, status: 500, message: 'Supabase is not configured.' };
  }

  const { data: { user }, error } = await db.auth.getUser();
  if (error || !user) {
    return { ok: false, status: 401, message: 'Session expired. Sign in again.' };
  }

  // RLS on admin_users means a non-admin's own query returns zero rows,
  // so this doubles as the allowlist check.
  const { data, error: qErr } = await db
    .from('admin_users')
    .select('email')
    .ilike('email', user.email)
    .maybeSingle();

  if (qErr || !data) {
    return {
      ok: false,
      status: 403,
      message: `${user.email} is not on the admin allowlist for this clinic.`,
    };
  }

  return { ok: true, email: user.email, token, db };
}

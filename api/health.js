// GET /api/health
//
// Tells you whether the deployment is wired up correctly WITHOUT
// placing a call and WITHOUT ever revealing the API key.
//
// Visit https://your-app.vercel.app/api/health after deploying.
// Everything should read "ready". If not, the message says what's missing.

export default function handler(req, res) {
  const key   = process.env.OMNIDIM_API_KEY || '';
  const agent = process.env.OMNIDIM_AGENT_ID || '';
  const allow = (process.env.DEMO_ALLOWED_NUMBERS || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  const from  = process.env.OMNIDIM_FROM_NUMBER_ID || '';

  const checks = {
    api_key: key
      ? { ok: true,  detail: `set — ${key.length} chars, ends "${key.slice(-4)}"` }
      : { ok: false, detail: 'MISSING — set OMNIDIM_API_KEY in Vercel, then redeploy' },

    agent_id: agent === '242049'
      ? { ok: true,  detail: 'set — 242049 (Northline Health Appointment Confirmation)' }
      : agent
        ? { ok: true,  detail: `set — ${agent} (note: expected 242049)` }
        : { ok: false, detail: 'MISSING — set OMNIDIM_AGENT_ID=242049, then redeploy' },

    allowlist: allow.length
      ? {
          ok: allow.every(n => /^\+\d{8,15}$/.test(n)),
          detail: `${allow.length} number(s): ${allow.map(mask).join(', ')}`,
          warning: allow.every(n => /^\+\d{8,15}$/.test(n))
            ? undefined
            : 'One or more entries are not valid E.164 (must start with + and be 8-15 digits)',
        }
      : {
          ok: false,
          detail: 'EMPTY — every number is dialable',
          warning: 'Anyone with this URL can make your account call any number, on your credits. Set DEMO_ALLOWED_NUMBERS before sharing the link.',
        },

    caller_id: from
      ? { ok: true, detail: `using owned number id ${from}` }
      : { ok: true, detail: 'using platform default number — caller ID will not read "Northline Health"' },

    database: (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)
      ? { ok: true,  detail: 'Supabase configured — bookings and call outcomes are being stored' }
      : { ok: false, detail: 'MISSING — set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, then redeploy' },

    webhook: process.env.WEBHOOK_SECRET
      ? { ok: true,  detail: '/api/webhook is armed — call results can be written' }
      : { ok: false, detail: 'MISSING — set WEBHOOK_SECRET, then redeploy. Call outcomes will not be recorded.' },

    sheets_feed: process.env.FEED_TOKEN
      ? { ok: true,  detail: '/api/feed is live — Google Sheets IMPORTDATA will work' }
      : {
          ok: true,
          detail: 'FEED_TOKEN not set — /api/feed returns 503 and Sheets shows #N/A',
          warning: 'Optional. Only needed if you want the live Google Sheet.',
        },
  };

  const blocking = ['api_key', 'agent_id', 'database', 'webhook'].filter(k => !checks[k].ok);
  const status = blocking.length
    ? 'not_ready'
    : checks.allowlist.ok ? 'ready' : 'ready_but_unprotected';

  res.setHeader('Cache-Control', 'no-store');
  return res.status(blocking.length ? 503 : 200).json({
    status,
    summary:
      status === 'ready'               ? 'Wired up. Book on the site with an allowlisted number and your phone should ring.'
      : status === 'ready_but_unprotected' ? 'Calls will work, but the allowlist is empty. Set DEMO_ALLOWED_NUMBERS before sharing the URL.'
      : `Not ready — missing: ${blocking.join(', ')}. Set them in Vercel and redeploy.`,
    checks,
    checked_at: new Date().toISOString(),
  });
}

// +14155550123 → +1415•••0123
function mask(n) {
  return n.length > 7 ? `${n.slice(0, 5)}•••${n.slice(-4)}` : n;
}

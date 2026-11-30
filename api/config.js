// GET /api/config
//
// Hands the browser the two values it needs to start a Supabase Auth
// session. Both are safe to expose — the anon key is designed to sit in
// client code, and row-level security is what actually protects the data.
//
// The service-role key is never sent here. Not ever.

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).json({
    supabaseUrl:  process.env.SUPABASE_URL  || null,
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || null,
    configured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY),
  });
}

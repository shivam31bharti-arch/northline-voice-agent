# Northline Health Voice Agent

A booking site for a fictional clinic, **Northline Health**, where an AI voice agent calls every new patient within 60 seconds to confirm the appointment.

**Live demo:** https://doctorvoiceagent.vercel.app

> Demo project. Northline Health is not a real hospital. When `DEMO_ALLOWED_NUMBERS` is set, calls only go to those numbers.

## How it works

1. A patient books an appointment on the site.
2. `api/book.js` saves the booking in Supabase and dispatches an outbound call through OmniDimension, passing eight booking details to the agent.
3. The voice agent (GPT-4.1-mini, Deepgram speech-to-text) reads the appointment back, confirms it, and captures reschedule or cancel requests. It is instructed never to give medical advice and to flag clinical or urgent questions for the clinic.
4. When the call ends, OmniDimension posts to `api/webhook.js` (checked against `WEBHOOK_SECRET`), which stores the transcript, recording link and outcome.
5. The front desk follows everything live:
   - `api/feed.js` serves a token-protected CSV that a Google Sheet pulls with `IMPORTDATA`, with an option to mask phone and email.
   - `admin.html` is a login-protected dashboard (Supabase Auth), and `api/export.js` exports bookings and a summary sheet to Excel.

## Stack

Static HTML, CSS and JavaScript front end · Vercel serverless functions (Node 18+) · Supabase (Postgres + Auth) · OmniDimension voice agent · Google Sheets · ExcelJS

## Layout

```
index.html        booking site
admin.html        front-desk dashboard
api/book.js       create booking + dispatch the call
api/webhook.js    post-call report from OmniDimension
api/feed.js       CSV feed for Google Sheets
api/export.js     Excel export
api/bookings.js   bookings for the dashboard
api/config.js     public Supabase URL + anon key for the browser
api/health.js     health check
lib/supabase.js   Supabase client helpers
```

## Configuration

Set these in Vercel (never commit them):

| Variable | Purpose |
|---|---|
| `OMNIDIM_API_KEY`, `OMNIDIM_AGENT_ID` | Voice agent that places the call |
| `OMNIDIM_FROM_NUMBER_ID` | Optional caller number |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Database and auth |
| `WEBHOOK_SECRET` | Verifies post-call reports |
| `FEED_TOKEN` | Protects the Google Sheets feed |
| `DEMO_ALLOWED_NUMBERS` | Comma-separated numbers the demo may call |

Built with AI coding agents.

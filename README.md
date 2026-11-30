# Northline Health Voice Agent

A booking site for a fictional clinic where an AI voice agent phones every new patient within a minute of booking to confirm the appointment. Every call is transcribed, recorded and reported back, so the front desk always knows who is coming.

**Live demo:** https://doctorvoiceagent.vercel.app

![Northline Health booking page](docs/booking-site.png)

> Demo project. Northline Health is not a real hospital: the doctors, statistics and reviews on the site are placeholders. When `DEMO_ALLOWED_NUMBERS` is set, the agent only calls those numbers.

## What happens when someone books

```mermaid
sequenceDiagram
    participant P as Patient
    participant S as Booking site
    participant B as api/book.js
    participant DB as Supabase
    participant V as OmniDimension agent
    participant W as api/webhook.js
    participant F as Front desk
    P->>S: Name, phone, specialty, slot
    S->>B: POST booking
    B->>DB: Save booking
    B->>V: Dispatch outbound call with 8 booking details
    V->>P: Calls, reads the appointment back, asks to confirm
    V->>W: Post-call report
    W->>DB: Store transcript, recording link and outcome
    DB-->>F: Live Google Sheet and admin console
```

## The call

- The agent runs on OmniDimension with GPT-4.1-mini for the conversation, Deepgram for speech-to-text and a Cartesia voice. Its prompt and voice are configured in OmniDimension, not in this repository.
- `api/book.js` passes eight details into the call: booking ID, patient name, doctor, specialty, date, time, fee and payment mode.
- The agent reads the appointment back and asks the patient to confirm. If the patient wants to reschedule or cancel, it records the request for the front desk instead of changing the booking itself.
- It never gives medical advice. Clinical or urgent questions are flagged for the clinic to follow up.
- Calls are capped at 180 seconds.

## What is stored for each call

`api/webhook.js` accepts the post-call report only with the right `WEBHOOK_SECRET` (a `token` query parameter or `x-webhook-token` header, compared in constant time). It maps the report onto the booking:

| Field | Meaning |
|---|---|
| `answered`, `is_voicemail` | Whether a person picked up |
| `appointment_confirmed` | The patient confirmed attendance |
| `outcome` | Result of the call, e.g. confirmed, reschedule or cancel requested, no answer, voicemail |
| `clinical_question_raised`, `urgent_flag` | The patient asked something medical, or it sounded urgent |
| `callback_number`, `followup_note` | What the front desk needs to follow up |
| `summary`, `sentiment` | Short summary of the call |
| `transcript`, `recording_url` | Full conversation and recording link |
| `duration_seconds`, `cost` | Call length and cost |

The provider's report format isn't fixed, so the mapping reads it tolerantly and the raw body is kept as well.

## For the front desk

- **Live Google Sheet.** `api/feed.js` serves the booking report as CSV for Sheets' `IMPORTDATA`:
  `=IMPORTDATA("https://<your-app>.vercel.app/api/feed?token=<FEED_TOKEN>")`
  Add `&mask=1` to hide phone numbers and emails in any sheet you share.
- **Admin console** at `/admin`. It uses Supabase Auth (password or emailed one-time link), lists bookings with their call results, and exports an Excel file with an Appointments sheet and a Summary sheet (`api/export.js`).

<img src="docs/admin-login.png" alt="Admin console sign-in" width="480">

## Stack

Static HTML, CSS and JavaScript · Vercel serverless functions (Node 18+) · Supabase (Postgres and Auth) · OmniDimension · Google Sheets · ExcelJS

## Layout

```
index.html        Booking site
admin.html        Front-desk console
api/book.js       Save the booking and dispatch the call
api/webhook.js    Receive and store the post-call report
api/feed.js       CSV feed for Google Sheets
api/export.js     Excel export
api/bookings.js   Bookings for the console
api/config.js     Public Supabase URL and anon key for the browser
api/health.js     Deployment check that never places a call or reveals keys
lib/supabase.js   Supabase clients
docs/             Screenshots
```

Supabase tables used: `bookings`, `call_outcomes`, `booking_report`, `admin_users`.

## Deploying your own

1. Create a Supabase project with the four tables above. The table definitions are not in this repository yet.
2. Create an outbound agent in OmniDimension whose prompt uses the eight booking variables.
3. Deploy to Vercel and set the environment variables below.
4. Point the agent's post-call webhook at `https://<your-app>.vercel.app/api/webhook?token=<WEBHOOK_SECRET>`.
5. Open `/api/health`. Every item should read "ready".

| Variable | Purpose |
|---|---|
| `OMNIDIM_API_KEY`, `OMNIDIM_AGENT_ID` | Voice agent that places the call |
| `OMNIDIM_FROM_NUMBER_ID` | Optional caller number |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Database and auth |
| `WEBHOOK_SECRET` | Protects the post-call webhook |
| `FEED_TOKEN` | Protects the Google Sheets feed |
| `DEMO_ALLOWED_NUMBERS` | Comma-separated numbers the demo may call |

## Limitations

- The agent's prompt and voice live in OmniDimension and are not versioned here.
- No SQL migrations are included for the Supabase tables.
- Google Sheets cannot authenticate, so the feed is protected only by the token in its URL. Use `mask=1` for shared sheets and the admin console for real patient data.

Built with AI coding agents.

---

Shivam Kumar Bharti · [Portfolio](https://shivam-bharti-portfolio.vercel.app) · [LinkedIn](https://www.linkedin.com/in/shivam-bharti-430806307/)

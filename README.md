# expense-tracker

A multi-device expense tracker for Gmail bank / UPI alerts.

Sign in with Google once. The page reads your alert emails, parses them, and saves every
transaction to a Supabase table. Open it on the phone and the laptop — same rows, same
edits, because both read the same database.

Live: https://sampreethd.github.io/expense-tracker/ · Version 4.0.0

## How it is put together

```
browser ──(Google sign-in, gmail.readonly)──► Google Identity Services
   │                                              │ returns the token to THIS page
   ├──► Gmail API          (read the alert emails)
   └──► Edge Function "tx" (store / edit)  ──► Postgres public.tx
             │ validates the Google token with Google
             └ holds the service key server-side
```

Two deliberate choices:

- **Google Identity Services, not Supabase Auth.** The token comes straight back to the page,
  so there is no Site URL or redirect allow-list to configure — and no `localhost:3000` bounce
  after sign-in.
- **No database key in the browser.** The Edge Function validates the Google token and talks to
  Postgres with the service role. The anon key is not used and not shipped.

## What is already set up

- Supabase project `pyzujvowasfujywidlqm`: table `public.tx`, primary key `(user_id, msg_id)`,
  index on `(user_id, date)`, row-level security on, realtime publication.
- Edge Function `tx` deployed, `verify_jwt` off (it does its own Google-token authentication).
- `config.js` holds the function URL.

## What you do, once per browser

Open the site → **OAuth client ID** → paste your Google client ID → **Sign in with Google**.

That client must have:

- the **Gmail API** enabled;
- `https://sampreethd.github.io` under **Authorised JavaScript origins**;
- `https://www.googleapis.com/auth/gmail.readonly` on its OAuth consent screen, with your
  address under **Audience → Test users** (Testing mode is fine for a personal app).

Then **Sync Gmail** for the month you want. Other devices: open the site, sign in, the rows
are already there.

## Files

| File | What it is |
|---|---|
| `index.html` | sign-in gate + dashboard shell |
| `config.js` | the Edge Function URL |
| `app.js` | sign-in, Gmail fetch, function calls, rendering, editing |
| `parsers.js` | email parsers, tested against real HDFC / SBI / YES alert formats |
| `styles.css` | styling, light + dark |
| `supabase.sql` | the schema, for reference — already applied |

## API of the function

| Method | Purpose |
|---|---|
| `GET /functions/v1/tx` | all your rows (or `?month=YYYY-MM`) |
| `GET /functions/v1/tx?health=1` | check the token and return your derived id |
| `POST /functions/v1/tx` | `{"rows":[...]}` — upsert, never overwriting rows you edited |
| `PATCH /functions/v1/tx` | `{"id":"...","amount":150000}` / `{"id":"...","ignored":true}` |

## Notes

- Your rows are keyed by a UUID derived from your Google subject, so no one else's token can
  reach them; the table also keeps row-level security on.
- Account numbers are masked in the UI.
- The Google token lasts about an hour — sign in again when a sync reports it expired.
- FD bookings arrive with no amount (HDFC puts the value only in the password-protected PDF
  advice) and wait as *amount pending* until you fill them in.

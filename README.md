# expense-tracker

A multi-device expense tracker for Gmail bank / UPI alerts.

Sign in once with Google. The page reads your alert emails, parses them, and saves every
transaction to **your own Supabase Postgres table**. Open it on the phone, the laptop or
anything else — same rows, same edits, because they all read the same database.

Static site: no server, no build step, no data in this repo.

Version 2.0.0

## What it does

- **Google SSO** through Supabase Auth. One tap, and the same Google token is reused to read Gmail.
- **Gmail → rows**: HDFC UPI, HDFC account, HDFC card, SBI, YES Bank and HDFC FD advice mails are parsed in the browser.
- **Saved to Postgres**: `public.tx`, one row per message, protected by row-level security so only you can read or write your rows.
- **Editable everywhere**: amount, merchant and category are editable in the table; **hide** removes a row from the totals. Edits are marked `manual`, so a later sync never overwrites them.
- **Live**: a Postgres realtime subscription refreshes other open devices when something changes.
- FD bookings arrive with no amount (HDFC puts the value only inside the password-protected PDF advice) and sit as *amount pending* until you fill them in.

## Setup

### Already done for you
- The Supabase project (`pyzujvowasfujywidlqm`) has the `tx` table, the index, row-level security and the realtime publication.
- `config.js` carries the project URL and the public anon key, so the page needs no paste-in step.
- GitHub Pages serves the site at https://sampreethd.github.io/expense-tracker/

### What is still needed: Google sign-in inside Supabase
Supabase has to know your Google OAuth client before it can sign anyone in. Four fields, once:

1. Supabase dashboard → **Authentication → Providers → Google** → enable.
2. Paste your Google **Client ID** and **Client Secret** (the OAuth client you already created).
3. Copy the callback URL Supabase shows (`https://pyzujvowasfujywidlqm.supabase.co/auth/v1/callback`) into that Google client under **Authorised redirect URIs**.
4. Supabase → **Authentication → URL Configuration**: Site URL `https://sampreethd.github.io/expense-tracker/`, and the same under **Redirect URLs**.

Then, in Google Cloud: enable the **Gmail API**, and on the OAuth consent screen make sure
`https://www.googleapis.com/auth/gmail.readonly` is listed under Data Access and your own address is
under **Audience → Test users**. This is what lets the app read Gmail after login.

### Using it
Open the site → **Continue with Google** → **Sync Gmail** for the month you want. Sign in on any other
device and the same rows are already there.

#

| File | What it is |
|---|---|
| `index.html` | login gate + dashboard shell |
| `app.js` | auth, Gmail fetch, Supabase reads/writes, rendering, editing |
| `parsers.js` | email parsers, shared with the Python tracker and tested against real alert formats |
| `styles.css` | styling, light + dark |
| `supabase.sql` | table, RLS policy, realtime publication — run once |

## Notes

- The anon key is public by design; row-level security (`auth.uid() = user_id`) is what keeps rows private.
- Account numbers are masked in the UI; Gmail message IDs never leave the browser except as the primary key of your own rows.
- The Google access token lives in the browser session and expires hourly — click **Reconnect** when a sync reports an expired token.
- `localStorage` holds only the Supabase URL/key and your last selected month. All transactions live in Postgres.
- Clearing site data does not lose anything; signing in again reloads the rows.
#

| File | What it is |
|---|---|
| `index.html` | login gate + dashboard shell |
| `app.js` | auth, Gmail fetch, Supabase reads/writes, rendering, editing |
| `parsers.js` | email parsers, shared with the Python tracker and tested against real alert formats |
| `styles.css` | styling, light + dark |
| `supabase.sql` | table, RLS policy, realtime publication — run once |

## Notes

- The anon key is public by design; row-level security (`auth.uid() = user_id`) is what keeps rows private.
- Account numbers are masked in the UI; Gmail message IDs never leave the browser except as the primary key of your own rows.
- The Google access token lives in the browser session and expires hourly — click **Reconnect** when a sync reports an expired token.
- `localStorage` holds only the Supabase URL/key and your last selected month. All transactions live in Postgres.
- Clearing site data does not lose anything; signing in again reloads the rows.
 

| File | What it is |
|---|---|
| `index.html` | login gate + dashboard shell |
| `app.js` | auth, Gmail fetch, Supabase reads/writes, rendering, editing |
| `parsers.js` | email parsers, shared with the Python tracker and tested against real alert formats |
| `styles.css` | styling, light + dark |
| `supabase.sql` | table, RLS policy, realtime publication — run once |

## Notes

- The anon key is public by design; row-level security (`auth.uid() = user_id`) is what keeps rows private.
- Account numbers are masked in the UI; Gmail message IDs never leave the browser except as the primary key of your own rows.
- The Google access token lives in the browser session and expires hourly — click **Reconnect** when a sync reports an expired token.
- `localStorage` holds only the Supabase URL/key and your last selected month. All transactions live in Postgres.
- Clearing site data does not lose anything; signing in again reloads the rows.
F

| File | What it is |
|---|---|
| `index.html` | login gate + dashboard shell |
| `app.js` | auth, Gmail fetch, Supabase reads/writes, rendering, editing |
| `parsers.js` | email parsers, shared with the Python tracker and tested against real alert formats |
| `styles.css` | styling, light + dark |
| `supabase.sql` | table, RLS policy, realtime publication — run once |

## Notes

- The anon key is public by design; row-level security (`auth.uid() = user_id`) is what keeps rows private.
- Account numbers are masked in the UI; Gmail message IDs never leave the browser except as the primary key of your own rows.
- The Google access token lives in the browser session and expires hourly — click **Reconnect** when a sync reports an expired token.
- `localStorage` holds only the Supabase URL/key and your last selected month. All transactions live in Postgres.
- Clearing site data does not lose anything; signing in again reloads the rows.
i

| File | What it is |
|---|---|
| `index.html` | login gate + dashboard shell |
| `app.js` | auth, Gmail fetch, Supabase reads/writes, rendering, editing |
| `parsers.js` | email parsers, shared with the Python tracker and tested against real alert formats |
| `styles.css` | styling, light + dark |
| `supabase.sql` | table, RLS policy, realtime publication — run once |

## Notes

- The anon key is public by design; row-level security (`auth.uid() = user_id`) is what keeps rows private.
- Account numbers are masked in the UI; Gmail message IDs never leave the browser except as the primary key of your own rows.
- The Google access token lives in the browser session and expires hourly — click **Reconnect** when a sync reports an expired token.
- `localStorage` holds only the Supabase URL/key and your last selected month. All transactions live in Postgres.
- Clearing site data does not lose anything; signing in again reloads the rows.
l

| File | What it is |
|---|---|
| `index.html` | login gate + dashboard shell |
| `app.js` | auth, Gmail fetch, Supabase reads/writes, rendering, editing |
| `parsers.js` | email parsers, shared with the Python tracker and tested against real alert formats |
| `styles.css` | styling, light + dark |
| `supabase.sql` | table, RLS policy, realtime publication — run once |

## Notes

- The anon key is public by design; row-level security (`auth.uid() = user_id`) is what keeps rows private.
- Account numbers are masked in the UI; Gmail message IDs never leave the browser except as the primary key of your own rows.
- The Google access token lives in the browser session and expires hourly — click **Reconnect** when a sync reports an expired token.
- `localStorage` holds only the Supabase URL/key and your last selected month. All transactions live in Postgres.
- Clearing site data does not lose anything; signing in again reloads the rows.
e

| File | What it is |
|---|---|
| `index.html` | login gate + dashboard shell |
| `app.js` | auth, Gmail fetch, Supabase reads/writes, rendering, editing |
| `parsers.js` | email parsers, shared with the Python tracker and tested against real alert formats |
| `styles.css` | styling, light + dark |
| `supabase.sql` | table, RLS policy, realtime publication — run once |

## Notes

- The anon key is public by design; row-level security (`auth.uid() = user_id`) is what keeps rows private.
- Account numbers are masked in the UI; Gmail message IDs never leave the browser except as the primary key of your own rows.
- The Google access token lives in the browser session and expires hourly — click **Reconnect** when a sync reports an expired token.
- `localStorage` holds only the Supabase URL/key and your last selected month. All transactions live in Postgres.
- Clearing site data does not lose anything; signing in again reloads the rows.
s
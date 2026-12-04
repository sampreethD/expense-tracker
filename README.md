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

### 1. Supabase project
1. `supabase.com` → new project (free tier is enough).
2. **SQL Editor → New query**, paste all of `supabase.sql`, **Run**. That creates the table, the index, row-level security and the realtime publication.

### 2. Google sign-in through Supabase
1. Supabase → **Authentication → Providers → Google** → enable.
2. Paste your Google **Client ID** and **Client Secret** (the same OAuth client you already made for this app).
3. Copy the callback URL Supabase shows — `https://<project-ref>.supabase.co/auth/v1/callback` — and add it to that Google client under **Authorised redirect URIs**.
4. In Google Cloud → **Data Access**, make sure `https://www.googleapis.com/auth/gmail.readonly` is listed for the consent screen, and that your Gmail address is under **Audience → Test users**. This is what lets the app read Gmail after login.
5. Supabase → **Authentication → URL Configuration**: Site URL `https://sampreethd.github.io/expense-tracker/`, and add the same under **Redirect URLs**.

### 3. The page
1. Open the site → **Database setup** → paste the **Project URL** and **anon public key** from Supabase → **Project Settings → API** → Save.
2. **Continue with Google**, approve read-only Gmail, then **Sync Gmail** for the month you want.
3. Repeat the sign-in on any other device — the rows are already there.

## Files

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

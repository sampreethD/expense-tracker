# expense

A browser-only expense tracker for Gmail bank / UPI alerts.

No server, no build step, no data in this repo. The page asks Google for read-only
Gmail access with **your** login, pulls the alerts straight from the Gmail API,
parses them, and renders the dashboard. Everything you edit — amounts, categories,
merchant names, hidden rows — is stored in your browser's `localStorage`.

Live: https://sampreethd.github.io/expense/

## Setup (once)

1. `console.cloud.google.com` → new project → **APIs & Services → Library** → enable **Gmail API**.
2. **OAuth consent screen** → External → add your own Gmail address under **Test users**.
3. **Credentials → Create credentials → OAuth client ID → Web application**.
4. **Authorised JavaScript origins**: `https://sampreethd.github.io`
   (add `http://127.0.0.1:8087` too if you want to run it locally).
5. Open the site, click **Setup**, paste the client ID (ends in `.apps.googleusercontent.com`), Save.
6. Click **Sync Gmail** — approve the read-only Gmail prompt.

## Using it

- Pick a month chip, then **Sync Gmail** to fetch that month. Each sync caches the rows locally, so the page opens instantly next time.
- **Amount**, **merchant** and **category** are editable in the table; press Enter or click away to save.
- FD booking mails arrive with no amount (HDFC puts the value only in the encrypted PDF advice), so they show as *amount pending* until you type it in.
- **hide** removes a row from the table and the totals, and keeps it out on future syncs.

## Files

| File | What it is |
|---|---|
| `index.html` | page shell |
| `styles.css` | styling, light + dark |
| `parsers.js` | the email parsers (shared with the Python tracker, tested against real alert formats) |
| `app.js` | Gmail API calls, local storage, dashboard rendering, editing |

## Notes

- Scope requested: `https://www.googleapis.com/auth/gmail.readonly`. Read-only; the token lives in memory and is never sent anywhere but Google.
- Account numbers are never shown — the account column is masked.
- Your transactions never enter this repository; the page fetches them at runtime.
- Clearing site data in your browser clears the cache and your edits (Gmail still has the source data).

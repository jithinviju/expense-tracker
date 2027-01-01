# Expense Tracker

An automated personal expense and income tracker:

1. **Phone (MacroDroid):** bank and UPI SMS alerts trigger a macro.
2. **Apps Script backend:** parses the SMS (amount, debit/credit, merchant). It auto-files fuel and travel as *Conveyance*, ignores tolls and OTPs, asks for a reason otherwise, and writes rows to a Google Sheet.
3. **Dashboard (this site):** an installable web app showing monthly income, expenses, net balance, spending by reason, a six-month trend and transactions.

**Live dashboard:** https://jithinviju.github.io/expense-tracker/ (needs your key; no data is stored in this repository)

## Repository layout

| Path | What it is |
|---|---|
| `index.html` | The dashboard app (plain HTML, CSS and JS, no build step) |
| `manifest.webmanifest`, `sw.js`, `icons/` | Makes it installable and quick to open |
| `apps-script/Code.gs` | The Google Apps Script backend (paste into the sheet's Apps Script editor) |
| `SETUP.md` | Full setup guide: sheet, deployment, MacroDroid, dashboard |

## Security

- Every request to the backend must carry a secret key, which is kept in Apps Script's Script Properties, never in this repository.
- The dashboard asks for the key and can remember it on your device only.

Picking this up again later? See [HANDOFF.md](HANDOFF.md).

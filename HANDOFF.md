# Project handoff

Everything a new Claude chat needs to continue this project. For full setup steps, see [SETUP.md](SETUP.md).

**To start a fresh chat,** open the project folder in Claude Code and say:

> Read HANDOFF.md and local-only/PRIVATE-NOTES.md, follow my preferences in them, then help me with: …

Without the laptop, paste this file (or its GitHub link) into any Claude chat.

> **This repository is public.** Never put these in it: keys, the words in `PRIVATE_REASONS`, real transactions, personal amounts, names or email addresses. Keys live in Apps Script → Project Settings → Script Properties. Budget amounts live in the sheet's **Budget** tab. Private notes live in `local-only/` on the owner's laptop, which git ignores.

## Owner's preferences

Rules the owner has given:

1. **Push only after they confirm.** Make and test the change locally, show what changed, ask, then push.
2. **Every push also updates this file**, so it always matches what is live.
3. **Decide by yourself when to delegate.** Large, easy-to-describe parts can go to cheaper models (Sonnet, Haiku) while the main model plans, does the hard parts and reviews. Do small tasks directly.
4. **Stay anonymous on GitHub.** Commit only with the GitHub noreply address already set in git config. Check it before committing.
5. **Give the whole backend file to copy and paste**, never fragments to merge by hand.

How to work with them (what has worked well):

- Plain words, no jargon. Lead with the result or the answer.
- Numbered, click-by-click steps for anything they must do themselves, naming the exact app, tab and button. Say clearly when there is nothing for them to do.
- Say whether a change is **live**, **pushed but not live**, or **only on the laptop**, and whether Apps Script needs a new deployment.
- After a push, wait until GitHub Pages really serves the new version before calling it live. Remind them to close the app fully and reopen it.
- Be honest about what was tested with made-up data and what was not checked on the real tracker.
- Smallest complete change. Don't add extra features; offer them in one line.
- If a request is ambiguous, take the sensible reading and say which one. Ask only when the answer changes the work.
- Use they/them for people whose pronouns haven't been given.
- Screenshots and pasted SMS or code are often the whole message. Work out what is wrong and say what to do next.

## What it is

Bank SMS on an Android phone are sent by **MacroDroid** to a **Google Apps Script** web app bound to a Google Sheet ("Expense Tracker"). It logs each transaction to the **Transactions** tab and asks for a reason when needed. A dashboard app on **GitHub Pages** reads the data back.

- Dashboard: https://jithinviju.github.io/expense-tracker/
- Backend: [`apps-script/Code.gs`](apps-script/Code.gs). Pasted into the sheet's Apps Script project.
- Dashboard app: [`index.html`](index.html), plus `manifest.webmanifest`, `sw.js` and `icons/` (installable PWA, no build step). The backend URL is `API_URL` in `index.html`.

## Current state (2 January 2027)

- **Site:** app cache `expense-tracker-v35`. The page's script is now locked by a hash (see Security), and an update no longer deletes other apps' offline copies.
- **Backend, waiting for the owner to deploy:** a safer `saveBudget()`. It no longer clears the Budget tab before writing, and it refuses an incomplete budget. The site works with the old and the new backend. All tests pass.
- **Real data starts in January 2027.**
- **Not yet confirmed on the real tracker:** `PRIVATE_REASONS` hiding (no payment has used a private word yet), **Restore**, and what the family key receives (needs that key; don't ask for it). All three pass tests on a fake sheet.

Keep this section to the present: replace it at each push, don't add a history.

## How it is built

| Part | Built with | Where it runs |
|---|---|---|
| Phone | One MacroDroid macro (trigger, web request, pop-up, web request) | The owner's Android phone |
| Backend | Google Apps Script, one file: `apps-script/Code.gs` | Google, free, as a web app run as the owner and open to "Anyone" (the key protects it) |
| Data | Google Sheets | The owner's Google Drive |
| Dashboard | Plain HTML, CSS and JavaScript in one file: `index.html` | GitHub Pages, free |
| Installable app | `manifest.webmanifest` and `sw.js` | The phone's browser |

- **No build step:** no frameworks, packages, bundler or Jekyll theme. What is in the repository is what runs. Charts are hand-written SVG.
- **Publishing:** Pages deploys from the `main` branch, root folder, on every push. The backend is pasted and deployed by hand.
- **Requests:** everything is a POST with JSON sent as `text/plain`, which avoids a browser check that Apps Script can't answer. Dashboard actions: `dashboard`, `saveBudget`, `setFamilyLabel`, `addTransaction`, `setReason`, `deleteTransaction`, `restoreTransaction`. The phone sends `key`, `step`, `sms` and `reason`.
- **Inside `index.html`:** styles first, then the page and its pop-ups, then the script. `load()` fetches, `render()` draws the Overview, `computeBudget()` does all budget maths, `renderBudget()` draws the Budget tab, and `flowTree()` with `drawSankey()` make the money-flow chart.
- **Offline:** `sw.js` keeps the page and icons, trying the network first. Transaction data is never stored on the device; only the key is, if "Remember" is ticked.

## Sheet tabs

- **Transactions:** Date, Type (Debit/Credit), Amount, Merchant / Note, Reason, Raw SMS, Family label (column G). Split rows leave Raw SMS blank. Rows added in the app have "Added manually in the dashboard" there.
- **Monthly Summary:** formulas for income, expenses, net and totals by reason. Built by running `setup()` once.
- **Budget:** one row per item (Setting, Set aside, Goal, Contribution, Paid, Reserved, Skipped, Changed, Not paid). On a Set aside (bill) row, Date is the first due date and Note is how often it repeats; with no date it is due every month. Edit it from the app, not by hand.
- **Deleted:** the same columns plus "Deleted at". Created on the first delete. Leave it alone.

## Phone flow

1. One MacroDroid SMS trigger posts `step: "check"` with the SMS text. Its regex:
   `(?is).*(debited|credited|spent|deducted|withdrawn|withdrawal|wdl|sent rs|received rs|paid rs).*`
2. The server replies with one of:
   - `ignored`: an OTP, a toll/FASTag debit, a credit card bill payment, an advance notice ("will be debited"), a duplicate, or no amount in the SMS.
   - `logged`: logged without asking. Fuel and travel debits become **Conveyance**; ATM and cardless withdrawals become **Cash withdrawal**.
   - `ask_reason`: the payment is saved at once as **Needs reason**, then MacroDroid asks for a reason and posts it, which fills that row in. A missed pop-up is completed in the dashboard (`setReason`).
3. Split shorthand: `Groceries 320, Snacks 120, Soap`. Each item gets its amount, the last item gets the rest, and any leftover goes to "Miscellaneous".

MacroDroid notes: on the owner's version, magic text is `{sms_message}` and `{lv=variable}`, and typed input is **Set Variable → User prompt**. Its **System Log** shows each step, and is the first thing to check when a payment goes missing.

## Switching to iPhone (planned)

The owner plans to move to an iPhone. Only the phone part changes: Apple's **Shortcuts** app replaces MacroDroid. The sheet, backend and dashboard stay the same, and the dashboard installs from Safari (**Share → Add to Home Screen**). Steps are in [SETUP.md](SETUP.md), section 5. **Nothing here has been tested on an iPhone.**

- **Recommended setup: save silently.** Each automation only posts `step: "check"`, and the owner adds reasons later in the app. An instant prompt is possible, but may need the phone unlocked or a notification tapped.
- **One Message automation per word,** because Shortcuts has no regex trigger: debited, credited, spent, deducted, withdrawn, withdrawal, wdl, sent rs, received rs, paid rs. Leave the sender blank (banks usually can't be picked as a contact) and choose **Run Immediately**.
- An SMS that matches two words is sent twice. The server ignores the second copy, as long as the text is the same.
- **Check first on the real phone:**
  1. It runs for bank texts that iOS files under unknown senders or transactions.
  2. It runs while the phone is locked, without asking to confirm. Some people reported being asked.
  3. Whether capital letters matter in "Message Contains" ("Sent Rs" and "sent rs").
  4. Two matching words really give one row in the sheet.
- **Run both phones side by side for about a week** before relying on the iPhone. If both get the same SMS, it is logged once.
- **Fallback:** if the bank SIM isn't the one carried every day, leave it in the old Android at home, on charge and Wi-Fi, with MacroDroid running.
- Shortcuts has little logging, so compare with the bank statement when a payment seems missing.
- Automations don't sync between Apple devices. The secret key is stored inside the shortcut, so never share that shortcut.

## Design decisions

- **Save first, ask second,** so a missed pop-up never loses a payment.
- Cash counts as spent when withdrawn, so cash purchases are not added by hand.
- Credit card bill payments are ignored, because each card purchase is already logged from its own SMS.
- Advance notices are ignored, including ones that add "Ignore if already paid"; the later "debited" SMS is the one that counts.
- **Change it once, see it everywhere.** Repeated information has one source. Renaming a bill or goal also renames past payments with exactly that reason (ignoring capitals and punctuation), so they stay linked.
- Bill and goal names are matched to reasons ignoring case and punctuation. Duplicate names give a warning.
- Each month starts fresh: unpaid bills never carry over, and a bill can be skipped for one month.
- A bill that isn't monthly counts in full in the month it's due, and isn't spread over the months before.
- Changing a bill's amount applies to this month and later ones by default, and earlier months keep theirs. It can also be for one month only.
- The budget starts from **income received this month** with an optional ± adjustment, or a fixed amount.
- **Balances take off bills and goals up front**, at the planned amount, even if the money hasn't been moved yet. This is the owner's choice; don't switch to counting only money actually set aside.
- **The family view shows only amount, reason and day.** Never the merchant, time, totals or charts. This is done on the server, so nothing else reaches the family's device.
- Delete asks for confirmation, then keeps the row for 24 hours. Expired rows are cleared when the app is opened or an SMS arrives, which avoids the extra permission a timer needs.
- The sheet locale is United Kingdom (the India locale showed Hindi month names), the timezone is IST, and the script uses `@OnlyCurrentDoc`.
- Stay with Apps Script and plain JavaScript. Another language would add upkeep without making it faster.

## Design principles

How the dashboard should look and feel. **The owner chose this look on 2 Jan 2027 from a picture of a dark glass dashboard ("futuristic yet simple"), so keep it:** new features should look as if they were always there. Don't restyle or redesign unless asked.

- **Logo:** a line graph going up, the owner's choice. A blue line with an orange end point on near-black, above a thin white base line. The source is `icons/icon.svg`; the two PNGs are made from it. Keep the drawing inside the middle 80%, because phones crop it to a circle.

- **Answer first.** The biggest number on a screen is the one the owner needs ("what can I spend?"). The sum behind it goes in small grey text below, such as "₹X minus ₹Y bills and ₹Z goals".
- **Never make money look free when it isn't.** Take off bills and goals before showing what's left, and use the same figure on both tabs.
- **Phone first.** One column on phones, checked at about 390px. From 1000px wide, cards sit side by side in a 12-column grid, at most 1240px wide, with no large empty cards. Nothing overflows the page; a wide chart scrolls inside its own card.
- **Glass cards.** Each card has a soft top-to-bottom gradient (`--glass`), a thin border (`--ring`) and a light top edge (`--edge`). The page is deep blue-black (pale blue-grey in light mode) with one faint glow at the top. Corners are 20px, buttons are pills, and the selected one is muted silver (dark in light mode).
- **Easy on the eyes.** The owner found the first version too bright. Text is soft grey-white, never pure white, buttons are muted silver and colours are toned down. Keep text contrast at 4.5:1 or more.
- **Comfortable on a phone.** Buttons are about 40px tall, and text boxes use 16px text so an iPhone doesn't zoom in.
- **The style for every project.** The owner wants the dashboard and personal AI to use this look too. Copy the colour variables and the "Glass look" styles from `index.html`.
- **Futuristic but simple.** Large, medium-weight numbers, and progress bars cut into thin ticks like a gauge. That is the only special effect: no neon, moving backgrounds, libraries or web fonts. System font throughout.
- **Light and dark** both follow the phone's setting. Use the colour variables at the top of `index.html`, never fixed colours in new code.
- **A colour always means the same thing:**

  | Colour | Variable | Meaning |
  |---|---|---|
  | Blue | `--income` | Income |
  | Orange | `--expense` | Everyday spending |
  | Teal | `--setaside` | Bills |
  | Purple | `--goal` | Goals, savings, family labels |
  | Green → yellow → orange → red | `--good`, `--warn`, `--expense`, `--bad` | How much of a limit is used |

- **Never colour alone.** Every bar, band and status also has a number or words.
- **Plain words.** "Left after bills and goals", "Needs reason", "3 days left this week". Short sentences, no finance or technical terms.
- **Rupees the Indian way** (₹1,00,000). Show paise only when there are any.
- **Explain odd numbers on the spot,** such as a note for a short week.
- **Few taps, easy to undo.** Tap a row to act on it. Confirm before deleting, and offer a way back.
- **Hide what isn't useful:** empty cards, buttons that don't apply, and the weekly amount in the last days of a month.
- **Private by default.** The page holds no data. The server sends each key only what that person may see; hiding something on the page alone is not enough.
- **Accessible.** Real buttons and labels, readable contrast, and a text list alongside each chart.

## Dashboard features

- **Overview:** income, expenses, **left after bills and goals**, a money-flow (Sankey) chart (spending that isn't a bill or goal is called "Everyday"; the owner can rename it in **Edit budget → Other spending**, and the Budget tab uses the same name), where money went and came from, a 6-month chart, and transactions.
  - For the current month the balance equals the Budget tab's "Left to spend" when the budget starts from income with no adjustment. For past months, unpaid bills are not taken off, and only goal money actually added is.
  - **+ Add** for payments without an SMS. Tap a transaction to add a missing reason, set a family label, or delete it. **Recently deleted** has Restore.
- **Budget** (owner only):
  - Left to spend, per day, and per week (hidden when fewer than 7 days remain).
  - Bars for today, this week and this month, with the percentage used: green below 35%, yellow from 35%, orange from 85%, red from 100%.
  - The month bar is spending out of what's left after bills and goals, like the other two. **Show year** switches it to everything spent this year, bills included, out of income received.
  - The week runs **Sunday to Saturday**, cut off at month edges, with a note giving the days left and explaining short weeks.
  - Bills: **+ Add bill** and **Edit** (amount, repeat from monthly to yearly or once, due date, **Change future bills too**, **Remove bill**), Paid / Due / Not due, **Mark paid** (add a new transaction, pick an existing one, or Other for no transaction), **Undo paid** (works on every paid bill; an automatic match then counts as spending), **Set aside…**, **Skip month**. A bill is ticked automatically when a payment's reason matches its name.
  - A money-flow table, and savings goals with deadlines and **Add money**.
- **Family view:** the same link, signed in with the family key. **Preview family view** shows what the family sees.
  - Reasons containing a word from `PRIVATE_REASONS` show as "Personal". A label picked by hand wins.

## Script Properties (values never committed)

| Property | Used for |
|---|---|
| `SECRET_KEY` | The phone. Also the owner's dashboard login, but only while `DASHBOARD_KEY` is not set |
| `DASHBOARD_KEY` | Recommended: a separate owner login. Once set, the phone's key can only add payments, not read or delete |
| `FAMILY_KEY` | Family dashboard login (transactions only) |
| `READ_KEY` | Optional: lets the owner's dashboard server see everything the owner sees except recently deleted (the owner's wish), but never change anything. Signing in to the tracker with it shows the full app, marked "view only", without edit buttons. Delete it to switch that access off. Must differ from the other keys |
| `PRIVATE_REASONS` | Optional, comma-separated words. Matching reasons show as "Personal" in the family view |

## Security

- The backend address is public, so **the keys are the only lock**. Use long random ones (20+ characters), all different. Changing a Script Property works at once, with no deployment.
- Each key gets only what it needs: the phone adds, the family view reads amount, reason and day, `READ_KEY` reads everything except recently deleted and changes nothing, and the owner does everything.
- Text from an SMS is untrusted. Use `esc()` for anything put into the page, and `safeText_()` for anything written to the sheet (it stops formulas).
- The Content-Security-Policy at the top of `index.html` lets the page contact only itself and Google Apps Script. A new outside service must be added there, or it is blocked.
- **The page's script only runs if it matches the SHA-256 hash in that policy**, so text that slips past `esc()` still can't run code. After any change to the script, run `csp_test.js` and paste the hash it prints, or **the whole page stops working**. Inline `onclick="…"` attributes don't work either: use `addEventListener`.
- **`saveBudget()` must never clear the Budget tab first.** It replaces everything in one write, so a failure leaves the old budget or the new one.
- **Accepted limits:** anyone can text the phone a fake "debited" SMS and it is logged (delete it in the app). Someone could flood the public address and slow the backend down. A device that remembers the key opens without asking.

## Making changes

1. Edit `apps-script/Code.gs` and/or `index.html`.
2. If the dashboard changed, raise the cache number in `sw.js`, so installed apps pick up the update, and run `csp_test.js` to check the script's hash.
3. If the backend changed, copy `Code.gs` over `Code - PASTE INTO APPS SCRIPT.txt` (git ignores it) and open it for the owner.
4. Test (below).
5. Update this file, including **Current state**.
6. **Ask the owner, then push.** Pages usually updates in a minute or two. If a build stays queued, leave it: pushing again or cancelling restarts the wait.
7. For backend changes, the owner pastes the code, saves, then **Deploy → Manage deployments → Edit (pencil) → New version → Deploy**. "New deployment" would change the URL and break the phone and the dashboard.

Keep the dashboard working with the previous backend too, because the site updates before the owner deploys. If it can't be (new fields the old backend would drop when saving), have the owner deploy the backend first, check it is live, then push.

## Testing

- Tests run `Code.gs` in Node against a fake in-memory sheet. They are in `local-only/tests/` on the owner's laptop: `node <name>_test.js "<path to Code.gs>"` should end in `ALL PASS` or `ALL OK` (`up_test.js` prints one line per sample instead, each starting with `ok`).
- `local-only/tests/dashboard_check.js <index.html> <output folder>` checks the balance and chart maths, and writes sample pages to open or screenshot in headless Edge. `index.html` uses `window.MOCK_API` instead of the real server when it is set.
- Some tests write made-up sample files (`own*.json`) to the system temp folder, never to this one. Check `git status` for strays before staging.
- `local-only/tests/safe_test.js <Code.gs>` stops a budget save at every step and checks that nothing is lost. `local-only/tests/csp_test.js` checks the script's hash and the cache clean-up.
- `local-only/tests/attack_page.js <folder>` writes two pages with hostile text in every field. Open both in headless Edge: "code that ran" must be 0 in both. "Planted probes that ran" must be 0 in `attack.html` (the real policy) and 2 in `attack_open.html` (which shows the check works).
- Check both light and dark mode, and phone width (about 390px).
- **Testing the live backend:** a `check` with an ordinary payment SMS **writes a row**, so don't use one. Safe calls: `dashboard` (it only clears expired Deleted rows), a `check` with an advance notice, and any action with a wrong key. A new action replies "Wrong key" when deployed and "Unauthorized" when it isn't. An SMS text with no amount in it is never saved, so it can safely test the ignore rules.

## Linking from another dashboard

The owner is building a dashboard (`Documents\Dashboard`) and an AI called Justin (`Documents\Justin`). **`READ_KEY` is only for the dashboard's server.** Justin has a separate key, created by the dashboard, and gets expenses from the dashboard, never from this tracker. Switches in the dashboard turn Justin's access off. Never give either one the owner's key.

**The dashboard reuses this page's sums.** It reads these functions by name from the live `index.html`: `sum`, `norm`, `sameThing`, `monthsBetween`, `daysInclusive`, `emptyBudget`, `isDue`, `dueDate`, `weekOf`, `computeBudget`. Renaming or re-indenting one, or making one call a new function, breaks its Money card until the dashboard is updated too. **The dashboard is also going to pin these ten functions by hash, so any change to one, even a comment, needs a matching dashboard update.**

- **Simplest:** link to https://jithinviju.github.io/expense-tracker/, which opens signed in on a device that remembers the key.
- **To show figures:** POST `{"action":"dashboard","key":"…","month":"yyyy-MM"}` as `text/plain` to `API_URL` (in `index.html`). The reply has `income`, `expenses`, `net`, `year`, `transactions` and `budget`. "Left to spend" is not in the reply: `computeBudget()` in `index.html` works it out, so reuse that function instead of writing the sum again.
- **Never put a key in that repository.** Keep `READ_KEY` in the dashboard's Script Properties only, never in a web page or in Justin. The reply has `role: "reader"`, and every action that changes data answers "Wrong key". It includes real reasons, even ones the family view hides.
- All sites under `jithinviju.github.io` share browser storage. Any page there can read the tracker's saved key (`expenseTrackerKey`), which can change data, so other projects must not use it. Don't load outside scripts on any of them.

## Ideas not done yet

- SBI may not send an SMS for every payment; its email alerts could fill the gap. This needs a sample email first.
- Show the sender for credits where the name comes out blank. This needs a sample SMS.
- Set a family label per private word automatically, instead of always "Personal".
- The iPhone phone flow: see "Switching to iPhone".
- Change `SECRET_KEY`, then update MacroDroid and sign in to the app again.

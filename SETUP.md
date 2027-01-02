# SMS Expense & Income Tracker: Setup Guide

## 1. Create the sheet and script

1. Create a Google Sheet named **Expense Tracker**.
2. Go to **File > Settings** and set the time zone to **(GMT+05:30) India Standard Time**. Monthly totals depend on it.
3. Go to **Extensions > Apps Script**. Delete the starter code in `Code.gs` and paste in the whole of `Code.gs` from this folder. Click **Save**.
4. Set your secret key:
   **Project Settings (gear icon) > Script Properties > Add script property**
   - Property: `SECRET_KEY`
   - Value: a long random string, for example 30 or more mixed characters.
   (You can also edit `CONFIG.SECRET_KEY` in the code instead, but a Script Property keeps the key out of the source.)
5. In the function dropdown, choose **`setup`** and click **Run**. Approve the permission prompt: choose your account, then **Advanced > Go to project (unsafe) > Allow**. Google shows this warning for every personal script.
   This creates the **Transactions** tab, with headers `Date | Type | Amount | Merchant / Note | Reason | Raw SMS`, and the **Monthly Summary** tab with all the formulas.
6. Optional: run **`runSelfTest`** and open **Execution log** to see how the sample SMS are parsed.

## 2. Deploy as a Web App

1. Click **Deploy > New deployment**, then the gear icon next to "Select type", then **Web app**.
2. Description: `v1`
3. **Execute as: Me**
4. **Who has access: Anyone**. This is required because MacroDroid and Shortcuts cannot sign in to Google. The secret key is what protects the endpoint.
5. Click **Deploy** and copy the **Web app URL** (`https://script.google.com/macros/s/AKfy.../exec`).
6. Paste the URL into a browser. You should see: **Expense Tracker Webhook is live!**

### Updating the code without changing the URL

Do **not** use "New deployment" again, because that creates a new URL. Instead:

**Deploy > Manage deployments >** select your deployment **> pencil (Edit) > Version: "New version" > Deploy.**

The `/exec` URL stays the same and starts serving the new code. Saving the code alone does **not** update the live web app.

## 3. How the phone and server decide (two steps)

Each bank SMS goes through these steps:

1. **Check:** the phone sends the SMS to the server with `"step":"check"`. The server replies with one of:
   - `"action":"ignored"`: a toll or FASTag SMS, an OTP, or an SMS with no amount (for example a promotion). Nothing is logged and you see no pop-up.
   - `"action":"logged"`: a **fuel or travel debit**. It is logged straight away with Reason = **Conveyance**, and you see no pop-up.
   - `"action":"ask_reason"`: anything else. The payment is saved straight away as **Needs reason**, and the phone shows the pop-up.
2. **Log:** only after `ask_reason`. The phone sends the SMS again with the reason you typed, which replaces **Needs reason**. If you miss the pop-up, tap the payment in the dashboard to add the reason (or delete it).

The keyword lists are at the top of `Code.gs` (`IGNORE_KEYWORDS`, `CONVEYANCE_KEYWORDS`). Edit them and publish a new version. You don't need to change anything on the phone.

- Only **debits** are auto-classified. A credit from Uber (a refund) still asks.
- A conveyance payment is never split automatically. If a pump payment also covered snacks, edit the row in the sheet.
- All FASTag and toll SMS are ignored, including FASTag **recharges** and toll **refunds**.

## 4. Android: MacroDroid

**Trigger:** one SMS Received trigger, Any Contact, Message content *matches* (turn on **Enable regular expression matching**):

```
(?is).*(debited|credited|spent|deducted|withdrawn|withdrawal|wdl|sent rs|received rs|paid rs).*
```

(Older setups used several "contains" triggers instead. Either works, but add `withdrawn`, `withdrawal` and `wdl` so ATM withdrawals are caught.)

**OTP filter (keeps OTPs on the phone):** many real transaction SMS end with "Never share your OTP", so a plain "does not contain OTP" rule would drop real expenses. Instead, make the first action an **If** clause: `[sms_message]` contains `OTP` (or `verification code`) **AND** does not contain `debited`, `credited`, `spent` or `deducted` → **Cancel macro actions**, then **End If**. OTP messages announce a code and never report a completed transaction.

**Local variables (String):** `expense_reason`, `server_reply`

**Action 1: HTTP Request (check)**
- Method **POST**, URL: your `/exec` URL, Content type `application/json`
- **Follow redirects: ON**. Also turn on **Block next actions until complete** if your version has it.
- Body (put `sms` **last**):
  ```json
  {"key":"YOUR_SECRET_KEY","step":"check","sms":"[sms_message]"}
  ```
- Save the response body to `server_reply`.

**Action 2: If** `server_reply` *contains* `ask_reason` **OR** `server_reply` *does not contain* `"ok":true`
*(The second condition means "if the check failed, ask anyway", so an expense is never lost silently.)*

- **Action 3: Text Input Dialog**: Title `Expense / Income Reason`, Message `[sms_message]`, save to `expense_reason`
- **Action 4: HTTP Request (log)**: same settings as Action 1, with this body (`reason` **last**):
  ```json
  {"key":"YOUR_SECRET_KEY","sms":"[sms_message]","reason":"[lv=expense_reason]"}
  ```

**End If**

*Optional:* after End If, add a notification that shows `[lv=server_reply]`, to see "Conveyance" auto-logs while you test.

These option names are from memory. If your MacroDroid version shows them a little differently, look for the HTTP Request settings that save the response to a variable and that wait for the request to finish.

## 5. iPhone: Shortcuts (future)

Not tested on an iPhone yet. See "Switching to iPhone" in [HANDOFF.md](HANDOFF.md) for what to check first.

Create an automation with the sender left blank: **Message > Message Contains** `debited` (one automation per keyword) **> Run Immediately**:
1. **Get Contents of URL**: POST, JSON body `key` = secret, `step` = `check`, `sms` = Shortcut Input.
2. **If** Contents of URL contains `ask_reason`:
   **Ask for Input** (Prompt: Shortcut Input), then **Get Contents of URL**: POST, JSON `key`, `sms` = Shortcut Input, `reason` = Provided Input.

Rules only live on the server, so tolls and Conveyance work the same on iPhone. The payment is saved as **Needs reason** before the prompt, so step 2 is optional: if you skip it, add the reason in the app. Never send an empty reason, because that logs the payment as **Uncategorized**.

## 6. Reason shorthand

| You type | SMS amount | Rows written |
|---|---|---|
| `Lunch` | 250 | Lunch 250 |
| *(empty)* | 250 | Uncategorized 250 (or Conveyance if it is a fuel or travel debit) |
| `Groceries 320, Snacks 120, Soap` | 500 | Groceries 320 · Snacks 120 · Soap 60 |
| `Groceries 320, Snacks 120` | 500 | Groceries 320 · Snacks 120 · Miscellaneous 60 |
| `Salary 8000, Bonus 2000` | 10,000 | Salary 8000 · Bonus 2000 |
| `Reimbursement 500, Gift` | 2,000 | Reimbursement 500 · Gift 1500 |
| `Rent 1,500` | 2,000 | Rent 1500 · Miscellaneous 500 *(a comma followed by a digit belongs to the amount)* |
| `Food, Travel` | 300 | Food 150 · Travel 150 *(items without amounts share the remainder)* |

- A number at the **end** of an item is read as its amount. So `Bus 21` means ₹21 for "Bus". Write `Bus route21` if 21 is not an amount.
- Split rows are standalone: there is no "(split)" suffix and Raw SMS is blank. Set `KEEP_RAW_SMS_ON_FIRST_SPLIT_ROW: true` in the code to keep the SMS on the first row.

## 7. Monthly Summary formulas (written by `setup`)

To add them by hand instead, use these. The data tab is `Transactions`.

| Cell | Label | Formula |
|---|---|---|
| B1 | Month (type **any date** in the month) | `=EOMONTH(TODAY(),-1)+1` (format `mmmm yyyy`) |
| B2 | Start | `=EOMONTH($B$1,-1)+1` |
| B3 | End (exclusive) | `=EOMONTH($B$1,0)+1` |
| B5 | Total Income | `=SUMIFS('Transactions'!$C:$C,'Transactions'!$B:$B,"Credit",'Transactions'!$A:$A,">="&$B$2,'Transactions'!$A:$A,"<"&$B$3)` |
| B6 | Total Expenses | `=SUMIFS('Transactions'!$C:$C,'Transactions'!$B:$B,"Debit",'Transactions'!$A:$A,">="&$B$2,'Transactions'!$A:$A,"<"&$B$3)` |
| B7 | Net Balance | `=B5-B6` |

**A10: Expenses by Reason**
```
=IFERROR(QUERY('Transactions'!A:F,"select E, sum(C) where B = 'Debit' and A >= datetime '"&TEXT($B$2,"yyyy-mm-dd")&" 00:00:00' and A < datetime '"&TEXT($B$3,"yyyy-mm-dd")&" 00:00:00' group by E order by sum(C) desc label E 'Reason', sum(C) 'Spent'",1),"No expenses this month")
```

**D10: Income by Reason / Source**
```
=IFERROR(QUERY('Transactions'!A:F,"select E, sum(C) where B = 'Credit' and A >= datetime '"&TEXT($B$2,"yyyy-mm-dd")&" 00:00:00' and A < datetime '"&TEXT($B$3,"yyyy-mm-dd")&" 00:00:00' group by E order by sum(C) desc label E 'Source', sum(C) 'Received'",1),"No income this month")
```

**G10: All months overview (Credit and Debit columns for each month)**
```
=IFERROR(QUERY('Transactions'!A:C,"select year(A), month(A)+1, sum(C) where A is not null and C is not null group by year(A), month(A)+1 pivot B label year(A) 'Year', month(A)+1 'Month'",1),"No data yet")
```

Charts: select the A10:B range, then **Insert > Chart > Pie**. Do the same for D10:E. Charts update as rows arrive.

## 8. Troubleshooting

| Symptom | Fix |
|---|---|
| `Unauthorized` | The key in the phone body does not match `SECRET_KEY`. |
| `Server not configured` | Set the `SECRET_KEY` Script Property (step 1.4). |
| Code changes don't take effect | Publish a **new version** of the existing deployment (section 2). |
| MacroDroid shows an error but the row was written | Turn on **Follow redirects**. |
| Pop-up shows for every SMS, even fuel | `server_reply` is empty: turn on saving the response body and blocking until complete on Action 1. |
| A pump or cab app is not auto-classified | Add its name or UPI handle to `CONVEYANCE_KEYWORDS` and publish a new version. |
| Something is wrongly marked Conveyance | Remove the matching word from `CONVEYANCE_KEYWORDS`. Run `runSelfTest` to see each decision. |
| Totals are 0 although there are rows | Column A must hold real dates, not text. Check the sheet's time zone too. |
| Wrong Type or Merchant | Copy the SMS into `runSelfTest` and check the log. The parsing rules are in `detectType_` and `extractMerchant_`. |

## 9. Dashboard app (GitHub Pages)

The dashboard is a separate web app hosted free on GitHub Pages: `https://jithinviju.github.io/expense-tracker/`. It asks Apps Script for your data, so the sheet stays the only place your data lives. It shows:
- Income, Expenses and Net balance
- Spending and income ranked by reason
- A six-month chart
- A transactions list you can filter

**Apps Script side (one time)**
1. Paste `Code - PASTE INTO APPS SCRIPT.txt` into `Code.gs` and save. (The repository copy is `apps-script/Code.gs`.)
2. **Deploy → Manage deployments → Edit → New version → Deploy.** The URL stays the same, so MacroDroid keeps working.
3. If you made a `Dashboard` HTML file in Apps Script earlier, delete it. It's no longer used.
4. Optional: add a `DASHBOARD_KEY` script property, so the dashboard uses a different password from MacroDroid's `SECRET_KEY`.

**On your phone**
1. Open `https://jithinviju.github.io/expense-tracker/` in Chrome.
2. Enter your key (DASHBOARD_KEY if you set one, otherwise SECRET_KEY). Keep "Remember on this device" ticked.
3. **⋮ → Add to Home screen / Install app.** It then opens full screen with its own icon.

**Updating the design later:** edit `index.html` and push to GitHub. No Apps Script change is needed.

**Privacy**
- The repository is public, but it holds no data and no key.
- The page contains your web app URL, which is useless without the key: every request is checked.
- Data is only fetched after the key is checked.
- "Forget key on this device" (at the bottom of the page) logs you out.

### Cash withdrawals
ATM and cardless cash withdrawals are logged automatically as **Cash withdrawal** (no pop-up) and count as spending when you withdraw. So don't also add things you buy with that cash.

### Adding transactions by hand
For cash or any payment without an SMS, tap **+ Add** on the Transactions card. Choose Expense or Income, then enter the amount, reason (the split shorthand works), who it was paid to or from (optional), and the date and time. The row goes into the Transactions sheet with "Added manually in the dashboard" in the Raw SMS column, and shows "✎ Added by you" in the app. 

### Deleting a transaction
Tap any transaction, then **Delete**, and confirm. It moves to the sheet's **Deleted** tab and shows under **Recently deleted** in the app, where you can **Restore** it for 24 hours. After that it is removed for good the next time the app is opened or an SMS arrives. (Google Sheets' own version history can still show older versions of the sheet.)

### Upcoming payments
Advance notices ("Your account **will be** debited with Rs 1,999 ... for the UPI Mandate") are **ignored**. The payment is logged when the bank sends the actual "debited" SMS.

### Credit card bills
Paying off a credit card bill is **ignored** (no pop-up, nothing logged). Each purchase on the card is already logged from its own "spent" SMS, so logging the bill as well would count the same money twice. Card purchases and refunds are still logged as normal.

### Budget tab (only you see it)
- **Starting amount:** by default, the income received this month (Credit rows), with an optional ± adjustment. You can switch to a fixed amount in **Edit budget**.
- **Bills:** tap **+ Add bill** for a name, an amount and how often it repeats: every month, every 2, 3 or 6 months, every year, or just once. A bill that isn't monthly is taken off your balance in full in the month it's due, and shows as **Not due** in other months. A payment whose reason matches an item (for example "Claude", or "Hotstar" for "Hotstar (Airtel)") is ticked ✓ Paid and **not** counted as spending. If the amount paid differs from the plan, the actual amount is used.
- **Edit** on a bill changes its name, amount, repeat or due date. **Change future bills too** is ticked by default, and earlier months keep their amount. Untick it to change the amount for that month only. **Remove bill** deletes it for good, from every month.
- **Bills this month:** each set-aside item shows ✓ Paid or Due. Tap **Mark paid** to tick a bill yourself: **Add a new transaction** (for a payment with no SMS), pick one already in your list (logged under a different reason), or **Other** to mark it paid without a transaction. **Undo paid** puts any bill back to Due. If it was ticked from a payment, that payment stays in your list and counts as ordinary spending (delete it if you added it by mistake). Manual marks are saved as Paid rows in the Budget tab.
- **Set aside…** on an unpaid bill records how much you have actually put aside this month: all of it, only part (for example ₹800 of ₹1,300), or nothing yet. The card shows how much is still to set aside. Your budget still counts the full planned amount. Saved as Reserved rows in the Budget tab.
- **Skip month** on a bill leaves it out of that month only (a paused subscription, one you have not started yet). **Undo skip** brings it back. Each month starts fresh: unpaid bills never carry over to the next month.
- **Savings goals:** a target, a deadline and anything already saved. Each month the app reserves what's needed to finish on time: (target − saved before this month) ÷ months left. Tap **Add money** when you move money into the goal. If that transfer also triggers a bank SMS, use the goal's name as its reason so it isn't counted as spending.
- **Left to spend** = starting amount − set aside − this month's goal money − everything else you spent. **Per day** = left to spend ÷ days left in the month, including today.
- Everything is stored in the sheet's **Budget** tab. You can read it there, but edit it from the app.

### Read-only key (for your other apps)
Add a Script Property `READ_KEY` with a new, long password, different from all your other keys. An app using it can see everything you see, except recently deleted, but can't change anything. Delete the property to switch it off.

### Family view
1. In **Apps Script → Project Settings → Script Properties**, add `FAMILY_KEY` with a password for your family. It must be different from your key.
2. They open the same link, `https://jithinviju.github.io/expense-tracker/`, enter **that** key, and install it the same way.
3. They see the transactions list only: the amount, reason and day of each. No merchant, time, totals, charts or Budget tab, and they can't change anything.
4. **Family labels:** in your dashboard, tap any transaction and choose what the family view shows as its reason (for example "Food"), with the real amount and day. The label is saved in column G (**Family label**) of Transactions. The real reason stays in your view, tagged "🔒 Family sees: …".
5. **Preview family view** (at the bottom of your dashboard) shows exactly what they see.
6. **Automatic labels (optional):** add a Script Property `PRIVATE_REASONS` with words separated by commas. Any reason containing one of them shows as "Personal". A label you pick by hand still wins.
7. The server swaps in the labels before sending anything.

/**
 * @OnlyCurrentDoc
 * Limits this script to the one spreadsheet it is attached to, not all your Sheets.
 */

/**
 * Automated SMS Expense & Income Tracker: Google Apps Script backend
 * ==================================================================
 * Bind this script to the "Expense Tracker" Google Sheet
 * (open the sheet, then Extensions > Apps Script) and paste this whole file into Code.gs.
 *
 * Endpoints
 *   GET  -> "Expense Tracker Webhook is live!"   (health check in a browser)
 *   POST -> JSON { "key": "...", "sms": "...", "reason": "..." }       (phone)
 *   POST -> JSON { "action": "dashboard", "key": "...", "month": "yyyy-MM" } (dashboard)
 *   POST -> JSON { "action": "setReason", "key": "...", "row", "t", "amount", "reason" }  (dashboard, missed pop-up)
 *   POST -> JSON { "action": "addTransaction", "key": "...", "tx": {...} }        (dashboard, manual entry)
 *
 * Reason shorthand
 *   "Lunch"                              -> 1 row, full SMS amount
 *   "Groceries 320, Snacks 120, Soap"    -> 320 + 120 + (rest goes to Soap)
 *   "Groceries 320, Snacks 120"          -> 320 + 120 + leftover as "Miscellaneous"
 *   "Salary 8000, Bonus 2000"            -> works the same way for Credits
 *
 * First-time setup: choose "setup" in the function dropdown and click Run once.
 * It creates the Transactions and Monthly Summary tabs.
 */

// ============================== CONFIG ==============================
const CONFIG = {
  // Better: set this in Project Settings > Script Properties as SECRET_KEY.
  // A value set there takes precedence over the one below.
  SECRET_KEY: 'CHANGE_ME_TO_A_LONG_RANDOM_STRING',
  DATA_SHEET: 'Transactions',
  SUMMARY_SHEET: 'Monthly Summary',
  DEFAULT_REASON: 'Uncategorized',   // used when the reason is left empty
  LEFTOVER_LABEL: 'Miscellaneous',   // unallocated remainder of a split
  // Spec: split rows leave Raw SMS blank. Set this to true to keep the SMS on the
  // first split row for an audit trail. Totals are unaffected either way.
  KEEP_RAW_SMS_ON_FIRST_SPLIT_ROW: false,

  // SMS containing any of these words are never logged and never prompt.
  IGNORE_KEYWORDS: ['fastag', 'toll', 'netc'],

  // Debits containing any of these words are logged under CONVEYANCE_LABEL with no prompt.
  // Matched as whole words, case-insensitive. A space or hyphen in a keyword also matches
  // "indianoil" and "indian-oil". Add your local pumps or cab apps here.
  // ATM / cardless cash withdrawals are logged under this label with no prompt. Cash counts as
  // spent when you withdraw it, so cash purchases should not also be added by hand.
  CASH_LABEL: 'Cash withdrawal',

  CONVEYANCE_LABEL: 'Conveyance',
  CONVEYANCE_KEYWORDS: [
    // fuel
    'petrol', 'diesel', 'fuel', 'fuels', 'cng', 'filling station', 'petroleum',
    'indian oil', 'iocl', 'hpcl', 'hindustan petroleum', 'bpcl', 'bharat petroleum',
    'nayara', 'shell', 'jio bp', 'reliance bp',
    // travel
    'uber', 'ola', 'ola cabs', 'olacabs', 'olamoney', 'rapido', 'namma yatri', 'blusmart', 'yulu',
    'bmtc', 'ksrtc', 'bmrcl', 'namma metro', 'metro rail', 'irctc', 'redbus', 'abhibus',
  ],
};

const HEADERS = ['Date', 'Type', 'Amount', 'Merchant / Note', 'Reason', 'Raw SMS'];

// ============================ ENDPOINTS =============================
function doGet() {
  return ContentService.createTextOutput('Expense Tracker Webhook is live!');
}

function doPost(e) {
  try {
    const data = readPayload_(e);
    if (!data) return json_({ ok: false, error: 'Bad request: could not read the payload' });

    // The dashboard (hosted on GitHub Pages) asks for its data here. It has its own key check.
    if (data.action === 'dashboard') return json_(getDashboardData(data.key, data.month));
    if (data.action === 'saveBudget') return json_(saveBudget(data.key, data.budget));
    if (data.action === 'setFamilyLabel') return json_(setFamilyLabel(data.key, data.row, data.t, data.amount, data.label));
    if (data.action === 'addTransaction') return json_(addTransaction(data.key, data.tx));
    if (data.action === 'setReason') return json_(setReason(data.key, data.row, data.t, data.amount, data.reason));
    if (data.action === 'deleteTransaction') return json_(deleteTransaction(data.key, data.row, data.t, data.amount));
    if (data.action === 'restoreTransaction') return json_(restoreTransaction(data.key, data.row, data.t, data.amount));

    const secret = getSecret_();
    if (!secret || secret === 'CHANGE_ME_TO_A_LONG_RANDOM_STRING') {
      return json_({ ok: false, error: 'Server not configured: set SECRET_KEY first' });
    }
    if (!safeEquals_(String(data.key || ''), secret)) {
      return json_({ ok: false, error: 'Unauthorized' });
    }

    const sms = String(data.sms || '').trim();
    let reason = String(data.reason || '').trim();
    const isCheck = String(data.step || '').toLowerCase() === 'check';
    if (!sms) return json_({ ok: false, error: 'Missing sms' });

    // "ignored" replies tell the phone not to show the pop-up.
    // Server-side safety net for OTPs; the phone should already filter these out.
    if (looksLikeOtp_(sms)) return ignored_('looks like an OTP or verification message');
    if (isIgnored_(sms)) return ignored_('toll / FASTag transaction');
    if (isCardBillPayment_(sms)) return ignored_('credit card bill payment (the card purchases are already logged)');
    if (isUpcoming_(sms)) return ignored_('advance notice (logged when the money actually moves)');

    const parsed = parseSms_(sms);
    const auto = autoReason_(sms, parsed);

    if (isCheck) {
      // Step 1 of 2: decide whether the phone needs to ask for a reason.
      if (parsed.amount == null) return ignored_('no amount found (not a transaction SMS)');
      if (!auto) {
        // Saved before asking, so a missed pop-up never loses the payment.
        const waiting = buildRows_(new Date(), parsed, [{ reason: NEEDS_REASON, paise: Math.round(parsed.amount * 100) }], sms);
        if (!appendRows_(waiting, sms, true)) return ignored_('duplicate: this SMS was already logged');
        return json_({ ok: true, action: 'ask_reason', type: parsed.type, amount: parsed.amount, merchant: parsed.merchant });
      }
      reason = auto; // confident: log it now, no pop-up
    } else if (!reason && auto) {
      reason = auto; // empty reason (e.g. iPhone locked) but the category is obvious
    }

    const split = splitReason_(reason, parsed.amount);

    const hasAnyAmount = split.items.some(function (i) { return i.paise != null; });
    if (!hasAnyAmount) {
      return json_({ ok: false, error: 'No amount found in SMS or reason; nothing logged' });
    }

    const rows = buildRows_(new Date(), parsed, split.items, sms);
    if (!appendRows_(rows, sms)) return ignored_('duplicate: this SMS was already logged');

    return json_({
      ok: true,
      action: 'logged',
      type: parsed.type,
      amount: parsed.amount,
      merchant: parsed.merchant,
      rowsWritten: rows.length,
      items: split.items.map(function (i) {
        return { reason: i.reason, amount: i.paise == null ? null : i.paise / 100 };
      }),
      warnings: split.warnings,
    });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

// ============================ DASHBOARD =============================
/**
 * Called by the dashboard web app (POST {action:'dashboard', key, month}). The page holds no data:
 * everything comes from here, and only with the right key.
 *  - Your key (DASHBOARD_KEY, or SECRET_KEY if that isn't set): everything, plus the budget.
 *  - The read-only key (READ_KEY), for other apps: the same, without recently deleted. It can't change anything.
 *  - The family key (FAMILY_KEY): only the amount, reason and day of each transaction. A family
 *    label replaces the real reason. This happens here, on the server, so nothing else
 *    (merchant, time, totals) ever reaches the family's phone.
 * @param {string} key   the key typed into the dashboard
 * @param {string} month 'yyyy-MM', or empty for the current month
 */
function getDashboardData(key, month) {
  const role = roleForKey_(key);
  if (!role) return { ok: false, error: 'Wrong key' };
  const family = role === 'family';
  const privateWords = privateWords_();

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tz = ss.getSpreadsheetTimeZone();
  const monthOf = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM'); };
  const now = new Date();
  const current = monthOf(now);
  const selected = /^\d{4}-\d{2}$/.test(String(month || '')) ? month : current;

  const sheet = ss.getSheetByName(CONFIG.DATA_SHEET);
  const values = sheet && sheet.getLastRow() > 1
    ? sheet.getRange(2, 1, sheet.getLastRow() - 1, Math.min(FAMILY_LABEL_COL, sheet.getMaxColumns())).getValues()
    : [];

  const totals = {};   // 'yyyy-MM' -> {income, expenses}
  const byReason = { Debit: {}, Credit: {} };
  const recent = [];

  values.forEach(function (r, idx) {
    const when = r[0];
    const type = r[1];
    const amount = Number(r[2]);
    if (Object.prototype.toString.call(when) !== '[object Date]' || isNaN(when.getTime()) || (type !== 'Debit' && type !== 'Credit') || !isFinite(amount) || r[2] === '') return;
    const m = monthOf(when);
    totals[m] = totals[m] || { income: 0, expenses: 0 };
    if (type === 'Credit') totals[m].income += amount; else totals[m].expenses += amount;
    if (m !== selected) return;

    const hidden = isPrivate_(r[4], privateWords);
    const label = String(r[FAMILY_LABEL_COL - 1] || '').trim() || (hidden ? 'Personal' : '');
    const reason = family && label ? label : String(r[4] || CONFIG.DEFAULT_REASON);
    const bucket = byReason[type];
    bucket[reason] = bucket[reason] || { reason: reason, amount: 0, count: 0 };
    bucket[reason].amount += amount;
    bucket[reason].count += 1;
    if (family) {
      recent.push({ t: when.getTime(), date: Utilities.formatDate(when, tz, 'd MMM'), type: type, amount: amount, reason: reason });
      return;
    }
    const tx = {
      t: when.getTime(),
      date: Utilities.formatDate(when, tz, 'd MMM, h:mm a'),
      day: Utilities.formatDate(when, tz, 'yyyy-MM-dd'),
      type: type,
      amount: amount,
      merchant: String(r[3] || ''),
      reason: reason,
      row: idx + 2,        // lets you set a family label from the dashboard
      familyLabel: label,
      autoHidden: hidden,
      needsReason: reason === NEEDS_REASON,
      manual: String(r[5]) === MANUAL_NOTE, // added in the dashboard
    };
    recent.push(tx);
  });

  const round = function (n) { return Math.round(n * 100) / 100; };
  const ranked = function (obj) {
    return Object.keys(obj).map(function (k) {
      return { reason: obj[k].reason, amount: round(obj[k].amount), count: obj[k].count };
    }).sort(function (a, b) { return b.amount - a.amount; });
  };

  // The six months ending with the selected one, for the trend chart.
  const trend = [];
  const sy = Number(selected.slice(0, 4));
  const sm = Number(selected.slice(5, 7));
  for (let i = 5; i >= 0; i--) {
    const d = new Date(sy, sm - 1 - i, 1);
    const key6 = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
    const t = totals[key6] || { income: 0, expenses: 0 };
    trend.push({ month: key6, income: round(t.income), expenses: round(t.expenses) });
  }

  const months = Object.keys(totals);
  if (months.indexOf(current) < 0) months.push(current);
  if (months.indexOf(selected) < 0) months.push(selected);
  months.sort().reverse();

  const sel = totals[selected] || { income: 0, expenses: 0 };
  const prev = trend[4];
  recent.sort(function (a, b) { return b.t - a.t; });
  if (family) {
    recent.forEach(function (x) { delete x.t; }); // it holds the exact time
    return { ok: true, role: role, month: selected, months: months, count: recent.length, transactions: recent.slice(0, 1000) };
  }

  const year = { income: 0, expenses: 0 }; // January to December of the selected month's year
  Object.keys(totals).forEach(function (m) {
    if (m.slice(0, 4) !== selected.slice(0, 4)) return;
    year.income += totals[m].income;
    year.expenses += totals[m].expenses;
  });

  return {
    ok: true,
    year: { income: round(year.income), expenses: round(year.expenses) },
    month: selected,
    months: months,
    income: round(sel.income),
    expenses: round(sel.expenses),
    net: round(sel.income - sel.expenses),
    prev: { month: prev.month, income: prev.income, expenses: prev.expenses },
    expenseByReason: ranked(byReason.Debit),
    incomeByReason: ranked(byReason.Credit),
    trend: trend,
    transactions: recent.slice(0, 1000),
    count: recent.length,
    today: Utilities.formatDate(now, tz, 'yyyy-MM-dd'),
    daysInMonth: new Date(sy, sm, 0).getDate(),
    role: role,
    budget: readBudget_(),
    deleted: role === 'owner' ? recentlyDeleted_(ss, tz) : [], // reading this also clears expired rows
  };
}

/**
 * Words from the Script Property PRIVATE_REASONS (comma separated). A reason containing one of
 * them as a whole word shows as "Personal" in the family view. Kept out of this public code.
 */
function privateWords_() {
  return String(PropertiesService.getScriptProperties().getProperty('PRIVATE_REASONS') || '')
    .split(',').map(plainWords_).filter(function (w) { return w.trim(); });
}
function isPrivate_(reason, words) {
  const text = plainWords_(reason);
  return words.some(function (w) { return text.indexOf(w) >= 0; });
}
function plainWords_(s) {
  return ' ' + String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim() + ' ';
}

/** 'owner' for your key, 'family' for FAMILY_KEY, 'reader' for READ_KEY, otherwise null. Only 'owner' may change anything. */
function roleForKey_(key) {
  const props = PropertiesService.getScriptProperties();
  const k = String(key || '');
  const owner = props.getProperty('DASHBOARD_KEY') || getSecret_();
  if (owner && owner !== 'CHANGE_ME_TO_A_LONG_RANDOM_STRING' && safeEquals_(k, owner)) return 'owner';
  const fam = props.getProperty('FAMILY_KEY');
  if (fam && safeEquals_(k, fam)) return 'family';
  const reader = props.getProperty('READ_KEY');
  if (reader && safeEquals_(k, reader) && !safeEquals_(k, getSecret_())) return 'reader'; // the phone's key can add payments, so it can't be read-only
  Utilities.sleep(800); // slows down guessing
  return null;
}

// =========================== FAMILY LABELS ==========================
const FAMILY_LABEL_COL = 7; // column G of Transactions: "Family label"

/**
 * Sets (or clears, with an empty label) what the family view shows as the reason for one
 * transaction. Owner only. The row is checked against the timestamp and amount the
 * dashboard saw, so a row that moved in the sheet is never changed by mistake.
 */
function setFamilyLabel(key, row, t, amount, label) {
  if (roleForKey_(key) !== 'owner') return { ok: false, error: 'Wrong key' };
  const sheet = getDataSheet_();
  row = Number(row);
  const found = checkRow_(sheet, row, t, amount, 3);
  if (found.error) return { ok: false, error: found.error };
  if (sheet.getMaxColumns() < FAMILY_LABEL_COL) sheet.insertColumnsAfter(sheet.getMaxColumns(), FAMILY_LABEL_COL - sheet.getMaxColumns());
  const head = sheet.getRange(1, FAMILY_LABEL_COL);
  if (head.getValue() !== 'Family label') head.setValue('Family label').setFontWeight('bold');
  const clean = String(label == null ? '' : label).replace(/\s+/g, ' ').trim().slice(0, 40);
  sheet.getRange(row, FAMILY_LABEL_COL).setValue(clean ? safeText_(clean) : '');
  return { ok: true, label: clean };
}

// ======================= MANUAL TRANSACTIONS ========================
const MANUAL_NOTE = 'Added manually in the dashboard'; // written in the Raw SMS column

/**
 * Adds a transaction typed into the dashboard (cash, a payment with no SMS...). Owner only.
 * tx = { type: 'Debit' | 'Credit', amount, reason, merchant, date: 'yyyy-MM-dd', time: 'HH:mm' }
 * The reason accepts the same split shorthand as the phone ("Groceries 320, Snacks").
 */
function addTransaction(key, tx) {
  if (roleForKey_(key) !== 'owner') return { ok: false, error: 'Wrong key' };
  if (!tx || typeof tx !== 'object') return { ok: false, error: 'Nothing to add' };
  const type = tx.type === 'Credit' ? 'Credit' : tx.type === 'Debit' ? 'Debit' : '';
  if (!type) return { ok: false, error: 'Choose expense or income.' };
  const amount = Math.round(Number(tx.amount) * 100) / 100;
  if (!(amount > 0 && amount < 1e8)) return { ok: false, error: 'Enter an amount above zero.' };
  const date = String(tx.date || '');
  const time = /^\d{2}:\d{2}$/.test(String(tx.time || '')) ? String(tx.time) : '12:00';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'Choose a date.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const when = Utilities.parseDate(date + ' ' + time, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm');
  if (isNaN(when.getTime())) return { ok: false, error: 'That date is not valid.' };
  if (when.getTime() > Date.now() + 10 * 60 * 1000) return { ok: false, error: 'The date and time can\'t be in the future.' };

  const reason = String(tx.reason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const merchant = String(tx.merchant || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const split = splitReason_(reason, amount);
  const rows = buildRows_(when, { type: type, merchant: merchant }, split.items, '').map(function (r) {
    r[5] = MANUAL_NOTE;
    return r;
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getDataSheet_();
    const start = sheet.getLastRow() + 1;
    sheet.getRange(start, 1, rows.length, HEADERS.length).setValues(rows);
    sheet.getRange(start, 1, rows.length, 1).setNumberFormat('dd-mmm-yyyy hh:mm');
    sheet.getRange(start, 3, rows.length, 1).setNumberFormat(MONEY_FORMAT);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, rowsWritten: rows.length, warnings: split.warnings };
}

/** The row's values, if it is still the transaction the dashboard saw; otherwise an error for the user. */
function checkRow_(sheet, row, t, amount, width) {
  if (!(row >= 2 && row <= sheet.getLastRow())) return { error: 'Transaction not found. Refresh and try again.' };
  const v = sheet.getRange(row, 1, 1, width).getValues()[0];
  const isDate = Object.prototype.toString.call(v[0]) === '[object Date]';
  if (!isDate || v[0].getTime() !== Number(t) || Math.abs(Number(v[2]) - Number(amount)) > 0.001) {
    return { error: 'This transaction moved in the sheet. Refresh and try again.' };
  }
  return { v: v };
}

// ========================= DELETE / RESTORE =========================
// Deleted transactions wait in the "Deleted" tab for 24 hours, then are removed for good.
// shortcut: cleared when the app is opened or an SMS arrives, not by a timer; add a time trigger if exact timing matters (it needs an extra permission).
const DELETED_SHEET = 'Deleted';
const DELETED_HEADERS = HEADERS.concat(['Family label', 'Deleted at']);
const KEEP_DELETED_MS = 24 * 60 * 60 * 1000;

function isExpired_(r) {
  return !(Object.prototype.toString.call(r[7]) === '[object Date]' && Date.now() - r[7].getTime() < KEEP_DELETED_MS);
}
function deletedRows_(sheet) {
  return sheet && sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, DELETED_HEADERS.length).getValues() : [];
}
function textSafeRow_(r) {
  return r.map(function (x, i) { return i >= 3 && i <= 6 ? safeText_(x) : x; });
}

/** Keeps only the rows that pass the test. Call with the script lock held. */
function keepDeleted_(sheet, test) {
  const all = deletedRows_(sheet);
  const keep = all.filter(test);
  if (keep.length === all.length) return;
  if (keep.length) sheet.getRange(2, 1, keep.length, DELETED_HEADERS.length).setValues(keep.map(textSafeRow_));
  sheet.getRange(2 + keep.length, 1, all.length - keep.length, DELETED_HEADERS.length).clearContent();
}
function purgeDeleted_(sheet) {
  if (sheet) keepDeleted_(sheet, function (r) { return !isExpired_(r); });
}

/** What the owner can still restore, newest first. Clears out expired rows on the way. */
function recentlyDeleted_(ss, tz) {
  const sheet = ss.getSheetByName(DELETED_SHEET);
  if (deletedRows_(sheet).some(isExpired_)) {
    const lock = LockService.getScriptLock();
    if (lock.tryLock(5000)) {
      try { purgeDeleted_(sheet); SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
    }
  }
  return deletedRows_(sheet).map(function (r, i) {
    return isExpired_(r) ? null : {
      row: i + 2, t: r[0].getTime(), date: Utilities.formatDate(r[0], tz, 'd MMM, h:mm a'), type: r[1], amount: Number(r[2]),
      merchant: String(r[3] || ''), reason: String(r[4] || CONFIG.DEFAULT_REASON),
      hoursLeft: Math.ceil((KEEP_DELETED_MS - (Date.now() - r[7].getTime())) / 36e5),
    };
  }).filter(Boolean).reverse();
}

/** Moves a transaction to the "Deleted" tab. Owner only. */
function deleteTransaction(key, row, t, amount) {
  if (roleForKey_(key) !== 'owner') return { ok: false, error: 'Wrong key' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getDataSheet_();
    row = Number(row);
    const found = checkRow_(sheet, row, t, amount, Math.min(FAMILY_LABEL_COL, sheet.getMaxColumns()));
    if (found.error) return { ok: false, error: found.error };
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let bin = ss.getSheetByName(DELETED_SHEET);
    if (!bin) {
      bin = ss.insertSheet(DELETED_SHEET);
      bin.getRange(1, 1, 1, DELETED_HEADERS.length).setValues([DELETED_HEADERS]).setFontWeight('bold');
      bin.setFrozenRows(1);
    }
    purgeDeleted_(bin);
    const old = found.v.length < FAMILY_LABEL_COL ? found.v.concat('') : found.v;
    // Copied before it is removed, so a failure in between cannot lose it.
    bin.getRange(bin.getLastRow() + 1, 1, 1, DELETED_HEADERS.length).setValues([textSafeRow_(old.concat(new Date()))]);
    SpreadsheetApp.flush();
    sheet.deleteRow(row);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

/** Puts a deleted transaction back, with its original date, reason and family label. Owner only. */
function restoreTransaction(key, row, t, amount) {
  if (roleForKey_(key) !== 'owner') return { ok: false, error: 'Wrong key' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const bin = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(DELETED_SHEET);
    row = Number(row);
    const found = bin ? checkRow_(bin, row, t, amount, DELETED_HEADERS.length) : { error: 'Transaction not found. Refresh and try again.' };
    if (found.error) return { ok: false, error: found.error };
    if (isExpired_(found.v)) return { ok: false, error: 'This was deleted more than 24 hours ago and can\'t be restored.' };
    const sheet = getDataSheet_();
    const label = String(found.v[FAMILY_LABEL_COL - 1] || '');
    const width = label ? FAMILY_LABEL_COL : HEADERS.length; // the label column may not exist yet
    const at = sheet.getLastRow() + 1;
    sheet.getRange(at, 1, 1, width).setValues([textSafeRow_(found.v.slice(0, width))]);
    sheet.getRange(at, 1).setNumberFormat('dd-mmm-yyyy hh:mm');
    sheet.getRange(at, 3).setNumberFormat(MONEY_FORMAT);
    SpreadsheetApp.flush();
    let i = 1;
    keepDeleted_(bin, function () { i++; return i !== row; });
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

/**
 * Gives a reason to a payment whose pop-up was missed. Owner only, and only while it still
 * needs one. Accepts the split shorthand. The row is checked like in setFamilyLabel.
 */
function setReason(key, row, t, amount, reason) {
  if (roleForKey_(key) !== 'owner') return { ok: false, error: 'Wrong key' };
  const clean = String(reason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!clean) return { ok: false, error: 'Type a reason.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getDataSheet_();
    row = Number(row);
    const found = checkRow_(sheet, row, t, amount, HEADERS.length);
    if (found.error) return { ok: false, error: found.error };
    const v = found.v;
    if (v[4] !== NEEDS_REASON) return { ok: false, error: 'This transaction already has a reason. Refresh to see it.' };
    const split = splitReason_(clean, Number(v[2]));
    fillWaiting_(sheet, row, v[0], buildRows_(v[0], { type: v[1], merchant: v[3] }, split.items, v[5]));
    return { ok: true, warnings: split.warnings };
  } finally {
    lock.releaseLock();
  }
}

// ============================== BUDGET ==============================
/*
 * The budget lives in a "Budget" tab, one row per item, so you can also read or
 * edit it in the sheet:
 *   Setting       | Starting amount | 10000 |       |            |            | income / fixed
 *   Setting       | Income adjustment | 500 |      |            |            |
 *   Setting       | Other spending name |   |       |            |            | Everyday   (what the chart calls spending that isn't a bill)
 *   Set aside     | Claude          | 2399  |       |            |            | every month
 *   Set aside     | Domain name     | 900   |       |            | 2027-03-05 | every 12 months   (Date = first due date)
 *   Goal          | New phone       | 30000 | 5000  | 2027-06-30 |            |
 *   Contribution  | New phone       | 2000  |       |            | 2026-12-29 |
 *   Paid          | Netflix         | 200   |       |            | 2026-12-05 | <transaction id, optional>
 *   Reserved      | Claude          | 1500  |       |            | 2026-12-29 |   (money actually put aside this month)
 *   Skipped       | Netflix         |       |       |            | 2027-01-01 |   (not needed that month)
 *   Changed       | Internet        | 1500  |       |            | 2027-01-01 |   (a different amount for that month only)
 *   Not paid      | Claude          |       |       |            | 2027-01-01 | <transaction id>   (this payment is not the bill, whatever its reason says)
 * Dates are stored as plain text (yyyy-MM-dd) so they never shift between time zones.
 */
const BUDGET_SHEET = 'Budget';
const BUDGET_HEADERS = ['Type', 'Name', 'Amount', 'Saved so far', 'Deadline', 'Date', 'Note'];

/** How often a bill repeats, in months (0 = just once). Reads the sheet's text or the dashboard's number. */
function repeatMonths_(v) {
  const n = /once/i.test(v) ? 0 : parseInt(String(v).replace(/\D/g, ''), 10);
  return [0, 1, 2, 3, 6, 12].indexOf(n) >= 0 ? n : 1;
}

function readBudget_() {
  const budget = { startAmount: 0, startMode: 'income', startAdjust: 0, setAside: [], goals: [], contributions: [], paid: [], reserved: [], skipped: [], changed: [], notPaid: [], otherName: '' };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(BUDGET_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return budget;
  const num = function (v) { const n = Number(v); return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; };
  const day = function (v) {
    if (Object.prototype.toString.call(v) === '[object Date]') {
      return Utilities.formatDate(v, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd');
    }
    const s = String(v || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  };
  sheet.getRange(2, 1, sheet.getLastRow() - 1, BUDGET_HEADERS.length).getValues().forEach(function (r) {
    const type = String(r[0]).trim();
    const name = String(r[1]).trim();
    if (!name) return;
    if (type === 'Setting' && name === 'Starting amount') {
      budget.startAmount = num(r[2]);
      budget.startMode = String(r[6]).trim() === 'fixed' ? 'fixed' : 'income';
    } else if (type === 'Setting' && name === 'Income adjustment') {
      const adj = Number(r[2]);
      budget.startAdjust = isFinite(adj) ? Math.round(adj * 100) / 100 : 0;
    } else if (type === 'Setting' && name === 'Other spending name') {
      budget.otherName = String(r[6] || '').replace(/^'/, '').trim().slice(0, 16);
    } else if (type === 'Set aside') {
      const start = day(r[5]);
      budget.setAside.push({ name: name, amount: num(r[2]), start: start, every: start ? repeatMonths_(r[6]) : 1 });
    } else if (type === 'Goal') {
      budget.goals.push({ name: name, target: num(r[2]), saved: num(r[3]), deadline: day(r[4]) });
    } else if (type === 'Contribution') {
      const d = day(r[5]);
      if (d && num(r[2])) budget.contributions.push({ goal: name, amount: num(r[2]), date: d });
    } else if (type === 'Paid') {
      // A bill you marked as paid by hand. Note = the transaction it was, if you picked one.
      const d = day(r[5]);
      if (d) budget.paid.push({ name: name, amount: num(r[2]), date: d, tx: String(r[6] || '').trim() });
    } else if (type === 'Reserved') {
      // How much of a bill's planned amount you have actually put aside that month.
      const d = day(r[5]);
      if (d) budget.reserved.push({ name: name, amount: num(r[2]), date: d });
    } else if (type === 'Skipped') {
      // A bill you don't need that month (e.g. a paused subscription).
      const d = day(r[5]);
      if (d) budget.skipped.push({ name: name, date: d });
    } else if (type === 'Changed') {
      const d = day(r[5]);
      if (d) budget.changed.push({ name: name, amount: num(r[2]), date: d });
    } else if (type === 'Not paid') {
      const d = day(r[5]);
      if (d) budget.notPaid.push({ name: name, date: d, tx: String(r[6] || '').trim() });
    }
  });
  return budget;
}

/** A bill or goal got a new name: give payments whose reason is exactly the old name (ignoring capitals and punctuation) the new one. */
function renameReasons_(renames, notPaid) {
  const plain = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };
  const to = {};
  renames.forEach(function (r) { if (r && plain(r.from) && String(r.to || '').trim()) to['$' + plain(r.from)] = String(r.to).replace(/\s+/g, ' ').trim().slice(0, 60); });
  const sheet = getDataSheet_();
  if (!Object.keys(to).length || sheet.getLastRow() < 2) return;
  sheet.getRange(2, 1, sheet.getLastRow() - 1, HEADERS.length).getValues().forEach(function (r, i) {
    const next = to['$' + plain(r[4])];
    if (r[1] !== 'Debit' || !next || next === r[4]) return;
    const t = Object.prototype.toString.call(r[0]) === '[object Date]' ? String(r[0].getTime()) : '';
    if (notPaid.some(function (p) { return p && p.tx === t && p.name === next; })) return; // you said it isn't this bill
    sheet.getRange(i + 2, 5).setValue(safeText_(next));
  });
}

/** Replaces the whole budget with what the dashboard sends. */
function saveBudget(key, b) {
  if (roleForKey_(key) !== 'owner') return { ok: false, error: 'Wrong key' };
  if (!b || typeof b !== 'object') return { ok: false, error: 'No budget sent' };
  // A damaged request must not wipe the budget. Empty lists are fine: that is a real empty budget.
  const broken = ['setAside', 'goals', 'contributions', 'paid', 'reserved', 'skipped', 'changed', 'notPaid'].some(function (k, i) {
    return !Array.isArray(b[k]) && (i < 2 || b[k] != null);
  });
  if (broken) return { ok: false, error: 'The budget sent was incomplete, so nothing was changed. Reload the app and try again.' };

  const num = function (v) { const n = Number(v); return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; };
  const name = function (v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 60); };
  const day = function (v) { const s = String(v || ''); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; };
  const list = function (v, max) { return Array.isArray(v) ? v.slice(0, max) : []; };

  const adjust = Number(b.startAdjust);
  const rows = [
    ['Setting', 'Starting amount', num(b.startAmount), '', '', '', b.startMode === 'fixed' ? 'fixed' : 'income'],
    ['Setting', 'Income adjustment', isFinite(adjust) ? Math.round(adjust * 100) / 100 : 0, '', '', '', 'added to income received'],
    ['Setting', 'Other spending name', '', '', '', '', safeText_(name(b.otherName).slice(0, 16))],
  ];
  list(b.setAside, 60).forEach(function (s) {
    if (!name(s && s.name)) return;
    const start = day(s.start), every = start ? repeatMonths_(s.every) : 1;
    rows.push(['Set aside', safeText_(name(s.name)), num(s.amount), '', '', start, every === 0 ? 'once' : every === 1 ? 'every month' : 'every ' + every + ' months']);
  });
  const goalNames = {};
  list(b.goals, 30).forEach(function (g) {
    const n = name(g && g.name);
    if (!n || goalNames[n.toLowerCase()]) return;
    goalNames[n.toLowerCase()] = true;
    rows.push(['Goal', safeText_(n), num(g.target), num(g.saved), day(g.deadline), '', '']);
  });
  const billNames = {};
  rows.forEach(function (r) { if (r[0] === 'Set aside') billNames[String(r[1]).replace(/^'/, '').toLowerCase()] = true; });
  list(b.paid, 3000).forEach(function (p) {
    const n = name(p && p.name);
    const tx = /^\d{6,15}$/.test(String(p && p.tx || '')) ? String(p.tx) : '';
    if (billNames[n.toLowerCase()] && day(p.date)) rows.push(['Paid', safeText_(n), num(p.amount), '', '', day(p.date), tx]);
  });
  list(b.reserved, 3000).forEach(function (p) {
    const n = name(p && p.name);
    if (billNames[n.toLowerCase()] && day(p.date)) rows.push(['Reserved', safeText_(n), num(p.amount), '', '', day(p.date), '']);
  });
  list(b.skipped, 3000).forEach(function (p) {
    const n = name(p && p.name);
    if (billNames[n.toLowerCase()] && day(p.date)) rows.push(['Skipped', safeText_(n), '', '', '', day(p.date), '']);
  });
  list(b.changed, 3000).forEach(function (p) {
    const n = name(p && p.name);
    if (billNames[n.toLowerCase()] && day(p.date)) rows.push(['Changed', safeText_(n), num(p.amount), '', '', day(p.date), '']);
  });
  list(b.notPaid, 3000).forEach(function (p) {
    const n = name(p && p.name);
    const tx = String(p && p.tx || '');
    if (billNames[n.toLowerCase()] && day(p.date) && /^\d{6,15}$/.test(tx)) rows.push(['Not paid', safeText_(n), '', '', '', day(p.date), tx]);
  });
  list(b.contributions, 3000).forEach(function (c) {
    const n = name(c && c.goal);
    if (goalNames[n.toLowerCase()] && num(c.amount) && day(c.date)) rows.push(['Contribution', safeText_(n), num(c.amount), '', '', day(c.date), '']);
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName(BUDGET_SHEET);
    if (!sheet) sheet = ss.insertSheet(BUDGET_SHEET);
    // Never clear first: if the script stopped there, the budget would be gone. One write replaces
    // the old rows and blanks the leftover ones, so the sheet always holds the old or the new budget.
    const grid = [BUDGET_HEADERS].concat(rows);
    while (grid.length < sheet.getLastRow()) grid.push(BUDGET_HEADERS.map(function () { return ''; }));
    if (sheet.getMaxRows() < grid.length) sheet.insertRowsAfter(sheet.getMaxRows(), grid.length - sheet.getMaxRows());
    sheet.getRange(1, 1, 1, BUDGET_HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.getRange(2, 5, grid.length - 1, 3).setNumberFormat('@'); // dates and ids as plain text
    sheet.getRange(2, 3, grid.length - 1, 2).setNumberFormat(MONEY_FORMAT);
    sheet.getRange(1, 1, grid.length, BUDGET_HEADERS.length).setValues(grid);
    SpreadsheetApp.flush();
    renameReasons_(list(b.renames, 100), list(b.notPaid, 3000));
  } finally {
    lock.releaseLock();
  }
  return { ok: true, budget: readBudget_() };
}

// ========================== AUTO-CATEGORY ===========================
/** Returns the automatic reason for this SMS, or '' if unsure (then the phone asks). */
function autoReason_(sms, parsed) {
  if (parsed.type === 'Debit' && isCashWithdrawal_(sms)) return CONFIG.CASH_LABEL;
  if (parsed.type === 'Debit' && matchesAny_(sms, CONFIG.CONVEYANCE_KEYWORDS)) return CONFIG.CONVEYANCE_LABEL;
  return '';
}

/** ATM or cardless cash withdrawal. Needs a withdrawal word: "ATM" alone also appears in footers ("never share your ATM PIN"). */
function isCashWithdrawal_(sms) {
  return /\b(withdrawn|withdrawal|wdl|cash\s*wdl|cardless\s*cash)\b/i.test(String(sms));
}

/** Toll/FASTag check. "toll free" / "toll-free" (helpline wording in bank footers) does not count. */
function isIgnored_(sms) {
  return matchesAny_(String(sms).replace(/\btoll[\s-]*free\b/gi, ' '), CONFIG.IGNORE_KEYWORDS);
}

/**
 * Paying off a credit card bill. Ignored, because each purchase on the card is already
 * logged from its own "spent" SMS: logging the bill too would count that money twice
 * (and "payment received" wording would otherwise look like income).
 * Purchases on the card ("Rs 500 spent on your credit card") are not matched.
 */
function isCardBillPayment_(sms) {
  // Dots inside amounts ("Rs.12,500.00") and abbreviations ("Rs.", "No.") would end a phrase early, so drop them.
  const t = String(sms).replace(/\s+/g, ' ').replace(/\.(?=\d)/g, '').replace(/\b(rs|no|inr|a\/c)\./gi, '$1');
  return [
    /\b(credit\s*card|cc|card)\s*(bill|due|outstanding|statement)?\s*(payment|repayment)\b/i,             // "credit card bill payment", "CC payment"
    /\b(payment|repayment)\b[^.]{0,80}\b(received|credited|successful|processed)\b[^.]{0,60}\bcard\b/i, // "payment of Rs 5000 has been received on your credit card"
    /\b(payment|repayment)\b[^.]{0,80}\b(received|credited)\b[^.]{0,30}\b(towards|for|on|against)\b[^.]{0,40}\bcard\b/i,
    /\b(payment|paid)\b[^.]{0,60}\btowards\b[^.]{0,40}\b(credit\s*)?card\b/i,                               // "paid towards your card XX1234"
    /\b(credit\s*card|card)\b[^.]{0,60}\b(bill|dues?)\b[^.]{0,30}\b(paid|payment)\b/i,                         // "credit card bill of Rs 5000 paid"
    /\bcred\.?club\b/i,                                                                                    // paid through the CRED app
  ].some(function (re) { return re.test(t); });
}

/**
 * Advance notice such as "Your account will be debited with Rs 1,999 ... for the UPI Mandate".
 * The bank sends another SMS when the money moves, so logging this one would count it twice.
 * An SMS that also reports a completed transaction ("Rs 500 debited ... will be credited") is kept.
 */
function isUpcoming_(sms) {
  const future = /\b(will|shall|would|to)\s+(not\s+)?(be|get)\s+(automatically\s+)?(auto[\s-]*)?(debited|credited|deducted|withdrawn|paid|charged)\b/gi;
  const rest = String(sms).replace(future, ' ');
  const ifPaid = /\b(if|in case)\s+(you\s+have\s+|you've\s+|it\s+is\s+|it's\s+)?(already\s+)?(been\s+)?paid\b/gi; // "Ignore if already paid"
  return rest !== String(sms) && !/\b(debited|credited|spent|sent|received|deducted|withdrawn|paid|refunded)\b/i.test(rest.replace(ifPaid, ' '));
}

/** Whole-word, case-insensitive match against a list of keywords. */
function matchesAny_(text, keywords) {
  const alts = keywords.map(function (k) {
    return k.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]*');
  });
  return new RegExp('\\b(?:' + alts.join('|') + ')\\b', 'i').test(String(text).replace(/\s+/g, ' '));
}

function ignored_(why) {
  return json_({ ok: true, action: 'ignored', why: why });
}

// ========================= PAYLOAD HANDLING =========================
/**
 * Accepts, in order:
 *  1. Valid JSON.
 *  2. JSON with raw line breaks or tabs inside strings. Bank SMS often have line
 *     breaks, and MacroDroid inserts [sms_message] unescaped.
 *  3. A loose parse for unescaped quotes. "key" (and "step") must come before
 *     "sms", and "reason", if present, must be the last field.
 *  4. Form-encoded fields (key=...&sms=...&reason=...).
 */
function readPayload_(e) {
  const raw = (e && e.postData && e.postData.contents) || '';
  if (raw) {
    try { return JSON.parse(raw); } catch (_) {}
    const flat = raw.replace(/[\r\n\t]+/g, ' ');
    try { return JSON.parse(flat); } catch (_) {}
    const loose = lenientParse_(flat);
    if (loose) return loose;
  }
  if (e && e.parameter && e.parameter.key) return e.parameter;
  return null;
}

function lenientParse_(flat) {
  const smsAt = flat.search(/"sms"\s*:\s*"/);
  if (smsAt < 0) return null;
  const head = flat.slice(0, smsAt);
  const key = head.match(/"key"\s*:\s*"([^"]*)"/);
  if (!key) return null;
  const step = head.match(/"step"\s*:\s*"([^"]*)"/);
  const rest = flat.slice(smsAt).replace(/^"sms"\s*:\s*"/, '');
  let sms;
  let reason = '';
  const withReason = rest.match(/^([\s\S]*)"\s*,\s*"reason"\s*:\s*"([\s\S]*)"\s*\}\s*$/);
  if (withReason) {
    sms = withReason[1];
    reason = withReason[2];
  } else {
    const smsOnly = rest.match(/^([\s\S]*)"\s*\}\s*$/);
    if (!smsOnly) return null;
    sms = smsOnly[1];
  }
  const unescape = function (s) { return s.replace(/\\"/g, '"'); };
  return { key: key[1], step: step ? step[1] : '', sms: unescape(sms), reason: unescape(reason) };
}

function getSecret_() {
  const prop = PropertiesService.getScriptProperties().getProperty('SECRET_KEY');
  return prop || CONFIG.SECRET_KEY;
}

/** Constant-time comparison, so the key cannot be guessed from response timing. */
function safeEquals_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * An OTP SMS mentions an OTP/code but reports no completed transaction.
 * Real transaction SMS often end with "Never share your OTP", so an OTP word
 * alone is not enough; "debited", "credited" etc. mean it is a real transaction.
 */
function looksLikeOtp_(sms) {
  const otpWords = /\b(OTP|one[\s-]?time[\s-]?pass(word|code)?|verification code|security code)\b/i;
  const doneWords = /\b(debited|credited|spent|sent|received|deducted|withdrawn|paid|refunded)\b/i;
  return otpWords.test(sms) && !doneWords.test(sms);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ============================ SMS PARSING ===========================
const RUPEE = '(?:Rs\\.?|INR|\\u20B9)';
const NUM = '([0-9][0-9,]*(?:\\.[0-9]{1,2})?)';

function parseSms_(sms) {
  const text = String(sms).replace(/\s+/g, ' ').trim();
  const type = detectType_(text);
  return { type: type, amount: extractAmount_(text), merchant: extractMerchant_(text, type) };
}

function extractAmount_(t) {
  // Primary rule: a number after Rs. / INR / the rupee sign.
  let m = t.match(new RegExp(RUPEE + '\\s*' + NUM, 'i'));
  // Fallback for SBI-style SMS without a currency word: "debited by 50.0".
  if (!m) m = t.match(new RegExp('\\b(?:debited|credited)\\s+(?:by|with|for)\\s+' + RUPEE + '?\\s*' + NUM, 'i'));
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ''));
  return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * Credit when the SMS mentions credited/received/refund. When it mentions both a
 * debit and a credit word, the earlier one wins. "Rs 500 debited from A/c ... and
 * credited to VPA x" is a Debit; "Rs 500 credited ... (debit card refund)" is a Credit.
 */
function detectType_(t) {
  const c = t.search(/\b(credited|received|refund(ed)?|deposited)\b/i);
  const d = t.search(/\b(debited|spent|paid|sent|withdrawn|deducted)\b/i);
  if (c === -1) return 'Debit';
  if (d === -1) return 'Credit';
  return c < d ? 'Credit' : 'Debit';
}

const STOP_WORDS = [
  'on', 'ref', 'refno', 'ref\\.?\\s?no', 'via', 'using', 'for', 'upi', 'avl', 'avbl', 'bal', 'balance',
  'dated', 'date', 'info', 'thru', 'not', 'if', 'call', 'with', 'txn', 'transaction', 'is', 'has', 'was',
].join('|');

function extractMerchant_(t, type) {
  let found = '';
  if (type === 'Credit') {
    found = captureAfter_(t, ['from']) || captureAfter_(t, ['by']);
  } else {
    found = captureAfter_(t, ['to', 'at', 'towards']);
    // ICICI style: "...debited for Rs 250 on 29-Dec-26; SWIGGY credited."
    if (!found) {
      const m = t.match(/;\s*([^;.]+?)\s+credited\b/i);
      if (m && isNameLike_(m[1])) found = clean_(m[1]);
    }
  }
  if (!found) {
    const vpa = t.match(/\b[a-z0-9][a-z0-9._-]*@[a-z]{2,}\b/i);
    if (vpa) found = vpa[0];
  }
  return found;
}

function captureAfter_(t, keywords) {
  const re = new RegExp(
    '\\b(?:' + keywords.join('|') + ')\\s+(?:VPA\\s*[:\\-]?\\s*)?(.+?)' +
      '(?=\\s+(?:' + STOP_WORDS + ')\\b|\\.\\s|[,;()]|\\s-\\s|$)',
    'gi'
  );
  let m;
  while ((m = re.exec(t)) !== null) {
    const cand = clean_(m[1]);
    if (isNameLike_(cand)) return cand;
  }
  return '';
}

/** Rejects account or card references and amounts captured by mistake. */
function isNameLike_(s) {
  if (!s) return false;
  return !/^(your\b|a\/?c\b|ac\b|acct|account|card|bank a\/?c|xx|\*|x?\d{3,}|rs\b|rs\.|inr\b|₹|\d)/i.test(s.trim());
}

function clean_(s) {
  return String(s).replace(/[\s.,;:\-]+$/, '').trim().slice(0, 60);
}

// ============================ SPLIT LOGIC ===========================
/**
 * Turns the reason shorthand into [{reason, paise}]. The work is done in paise
 * (whole numbers) to avoid floating-point rounding errors.
 *  - Items are comma-separated. A comma followed by a digit belongs to an amount
 *    ("Rent 1,500"), so it does not split.
 *  - A trailing number on an item is its amount ("Snacks 120", "Snacks Rs 120").
 *  - Items without an amount share what is left of the SMS total. When only the
 *    final item has no amount, it simply gets the remainder.
 *  - If every item has an amount and some of the total is left over, the leftover
 *    becomes a "Miscellaneous" row.
 */
function splitReason_(reason, total) {
  const warnings = [];
  const totalP = total == null ? null : Math.round(total * 100);

  const parts = String(reason || '')
    .split(/,(?!\d)/)
    .map(function (s) { return s.trim(); })
    .filter(Boolean);
  if (!parts.length) parts.push(CONFIG.DEFAULT_REASON);

  const itemRe = new RegExp('^(.*?)\\s*[:=\\-]?\\s*' + RUPEE + '?\\s*(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s*(?:\\/-)?$', 'i');
  const items = parts.map(function (p) {
    const m = p.match(itemRe);
    if (m) {
      const label = m[1].replace(/[\s:=\-]+$/, '').trim();
      const paise = Math.round(parseFloat(m[2].replace(/,/g, '')) * 100);
      return { reason: label || CONFIG.DEFAULT_REASON, paise: paise };
    }
    return { reason: p, paise: null };
  });

  const allocated = items.reduce(function (s, i) { return s + (i.paise || 0); }, 0);
  const missing = items.filter(function (i) { return i.paise == null; });

  if (totalP == null) {
    if (missing.length) warnings.push('No amount found in SMS; items without an amount have a blank amount.');
    return { items: items, warnings: warnings };
  }

  const remaining = totalP - allocated;
  if (remaining < 0) {
    warnings.push('Split amounts (' + allocated / 100 + ') exceed the SMS total (' + totalP / 100 + ').');
  }

  if (missing.length) {
    const share = Math.max(remaining, 0);
    const base = Math.floor(share / missing.length);
    let extra = share - base * missing.length;
    missing.forEach(function (i) {
      i.paise = base + (extra > 0 ? 1 : 0);
      if (extra > 0) extra--;
    });
    if (share === 0) warnings.push('Nothing left to assign to: ' + missing.map(function (i) { return i.reason; }).join(', '));
  } else if (remaining > 0) {
    items.push({ reason: CONFIG.LEFTOVER_LABEL, paise: remaining });
  }

  return { items: items, warnings: warnings };
}

// ============================ SHEET WRITE ===========================
function buildRows_(when, parsed, items, sms) {
  const multi = items.length > 1;
  return items.map(function (it, idx) {
    const keepSms = !multi || (idx === 0 && CONFIG.KEEP_RAW_SMS_ON_FIRST_SPLIT_ROW);
    return [
      when,
      parsed.type,
      it.paise == null ? '' : it.paise / 100,
      safeText_(parsed.merchant),
      safeText_(it.reason),
      keepSms ? safeText_(sms) : '',
    ];
  });
}

/** Stops text starting with = + - @ from being run as a spreadsheet formula. */
function safeText_(s) {
  s = String(s == null ? '' : s);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

const NEEDS_REASON = 'Needs reason'; // logged, but the pop-up hasn't been answered yet

/** Finds this exact SMS among the latest rows: {row, when, waiting}, or null. */
function findSms_(sheet, sms) {
  const flat = function (s) { return String(s).replace(/\s+/g, ' ').trim(); };
  const last = sheet.getLastRow();
  const first = Math.max(2, last - 299);
  if (last < first) return null;
  const values = sheet.getRange(first, 1, last - first + 1, HEADERS.length).getValues();
  for (let i = values.length - 1; i >= 0; i--) {
    if (flat(values[i][5]) === flat(sms)) return { row: first + i, when: values[i][0], waiting: values[i][4] === NEEDS_REASON };
  }
  return null;
}

/** Replaces a waiting row with its real reason. Extra split rows go at the end, with the same date. */
function fillWaiting_(sheet, row, when, rows) {
  rows.forEach(function (r, i) {
    r[0] = when;
    const at = i === 0 ? row : sheet.getLastRow() + 1;
    sheet.getRange(at, 1, 1, HEADERS.length).setValues([r]);
    sheet.getRange(at, 1).setNumberFormat('dd-mmm-yyyy hh:mm');
    sheet.getRange(at, 3).setNumberFormat(MONEY_FORMAT);
  });
}

/**
 * Writes the rows. If this SMS is already saved and waiting for a reason, its row is filled in
 * instead (isCheck: left as it is). Returns false, writing nothing, if the SMS was already logged:
 * the macro fired twice (two matching triggers) or the network retried. Bank SMS carry unique
 * reference numbers, so two genuine payments never have identical text.
 * shortcut: split rows keep no SMS text, so only the 6-hour cache spots repeats of those; keep the SMS on split rows if that ever duplicates.
 */
function appendRows_(rows, sms, isCheck) {
  const cache = CacheService.getScriptCache();
  const dedupeKey = 'sms_' + Utilities.base64Encode(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(sms).replace(/\s+/g, ' ').trim())
  );
  const lock = LockService.getScriptLock();
  lock.waitLock(20000); // two SMS arriving together cannot overwrite each other
  try {
    const sheet = getDataSheet_();
    const seen = findSms_(sheet, sms);
    if (seen && seen.waiting) {
      const unanswered = rows.length === 1 && rows[0][4] === CONFIG.DEFAULT_REASON; // pop-up left empty
      if (!isCheck && !unanswered) fillWaiting_(sheet, seen.row, seen.when, rows);
      return true;
    }
    const bin = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(DELETED_SHEET);
    purgeDeleted_(bin);
    if (seen || cache.get(dedupeKey) || (bin && findSms_(bin, sms))) return false; // a late pop-up answer must not bring back a deleted payment
    const start = sheet.getLastRow() + 1;
    sheet.getRange(start, 1, rows.length, HEADERS.length).setValues(rows);
    sheet.getRange(start, 1, rows.length, 1).setNumberFormat('dd-mmm-yyyy hh:mm');
    sheet.getRange(start, 3, rows.length, 1).setNumberFormat(MONEY_FORMAT);
    cache.put(dedupeKey, '1', 21600); // 6 hours, the cache maximum
    return true;
  } finally {
    lock.releaseLock();
  }
}

const MONEY_FORMAT = '[$₹]#,##0.00';

function getDataSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(CONFIG.DATA_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.DATA_SHEET);
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ============================ ONE-TIME SETUP ========================
/** Run once from the editor. It is safe to run again: the summary tab is rebuilt and transactions are not touched. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error("This script is not attached to a spreadsheet. Open your Expense Tracker sheet, go to Extensions > Apps Script, and paste the code there.");
  }
  Logger.log("Setting up tabs in spreadsheet: " + ss.getName() + "  " + ss.getUrl());
  const data = getDataSheet_();
  data.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
  data.setFrozenRows(1);
  data.setColumnWidth(4, 180);
  data.setColumnWidth(5, 160);
  data.setColumnWidth(6, 400);

  let s = ss.getSheetByName(CONFIG.SUMMARY_SHEET);
  if (!s) s = ss.insertSheet(CONFIG.SUMMARY_SHEET);
  s.clear();

  const T = "'" + CONFIG.DATA_SHEET + "'!";
  const range = function (col) { return T + '$' + col + ':$' + col; };
  // Builds:  datetime '"&TEXT($B$2,"yyyy-mm-dd")&" 00:00:00'
  const dateLit = function (cell) { return "datetime '\"&TEXT(" + cell + ",\"yyyy-mm-dd\")&\" 00:00:00'"; };
  const monthWhere = "A >= " + dateLit('$B$2') + " and A < " + dateLit('$B$3');

  s.getRange('A1:B3').setValues([
    ['Month (type any date in it)', ''],
    ['Start', ''],
    ['End (exclusive)', ''],
  ]);
  s.getRange('B1').setFormula('=EOMONTH(TODAY(),-1)+1').setNumberFormat('mmmm yyyy');
  s.getRange('B2').setFormula('=EOMONTH($B$1,-1)+1').setNumberFormat('dd-mmm-yyyy');
  s.getRange('B3').setFormula('=EOMONTH($B$1,0)+1').setNumberFormat('dd-mmm-yyyy');

  s.getRange('A5:A7').setValues([['Total Income'], ['Total Expenses'], ['Net Balance']]);
  s.getRange('B5').setFormula('=SUMIFS(' + range('C') + ',' + range('B') + ',"Credit",' + range('A') + ',">="&$B$2,' + range('A') + ',"<"&$B$3)');
  s.getRange('B6').setFormula('=SUMIFS(' + range('C') + ',' + range('B') + ',"Debit",' + range('A') + ',">="&$B$2,' + range('A') + ',"<"&$B$3)');
  s.getRange('B7').setFormula('=B5-B6');
  s.getRange('B5:B7').setNumberFormat(MONEY_FORMAT);

  s.getRange('A9').setValue('Expenses by Reason');
  s.getRange('A10').setFormula(
    '=IFERROR(QUERY(' + T + 'A:F,"select E, sum(C) where B = \'Debit\' and ' + monthWhere +
      ' group by E order by sum(C) desc label E \'Reason\', sum(C) \'Spent\'",1),"No expenses this month")'
  );
  s.getRange('D9').setValue('Income by Reason / Source');
  s.getRange('D10').setFormula(
    '=IFERROR(QUERY(' + T + 'A:F,"select E, sum(C) where B = \'Credit\' and ' + monthWhere +
      ' group by E order by sum(C) desc label E \'Source\', sum(C) \'Received\'",1),"No income this month")'
  );
  s.getRange('G9').setValue('All months overview');
  s.getRange('G10').setFormula(
    '=IFERROR(QUERY(' + T + 'A:C,"select year(A), month(A)+1, sum(C) where A is not null and C is not null' +
      ' group by year(A), month(A)+1 pivot B label year(A) \'Year\', month(A)+1 \'Month\'",1),"No data yet")'
  );

  s.getRange('E:E').setNumberFormat(MONEY_FORMAT);
  s.getRange('A1:A7').setFontWeight('bold');
  s.getRange('A9:G9').setFontWeight('bold');
  s.getRange('B10:B200').setNumberFormat(MONEY_FORMAT);
  s.getRange('B7').setFontWeight('bold');
  s.setColumnWidth(1, 200);
  s.setColumnWidth(4, 200);
  SpreadsheetApp.flush();
  Logger.log("Done. Tabs now in this spreadsheet: " + ss.getSheets().map(function (sh) { return sh.getName(); }).join(", "));
}

// ============================ SELF-TEST =============================
/** Run from the editor (View > Logs) to check parsing without touching the sheet. */
function runSelfTest() {
  const samples = [
    ['Sent Rs.250.00 from Kotak Bank AC X1234 to swiggy@ybl on 29-12-26.UPI Ref 436512345678. Not you, https://kotak.com/KBANKT/Fraud', 'Lunch'],
    ['Received Rs.5,000.00 in your Kotak Bank AC X1234 from sender@okaxis on 29-12-26.UPI Ref:436512345679.', 'Allowance 3000, Gift'],
    ['Sent Rs.440.00\nFrom HDFC Bank A/C *1234\nTo DMART\nOn 29/12/26\nRef 436512345680\nNot You? Call 18002586161', 'Groceries 320, Snacks 120, Soap'],
    ['ICICI Bank Acct XX123 debited for Rs 250.00 on 29-Dec-26; ZOMATO credited. UPI:436512345681. Call 18002662 for dispute.', 'Groceries 100, Snacks 50'],
    ['Dear UPI user A/C X1234 debited by 50.0 on date 29Dec26 trf to CHAI POINT Refno 436512345682. If not u? call 1800111109 -SBI', ''],
    ['Rs.1,500.00 spent on HDFC Bank Card x1234 at INDIAN OIL PETROL PUMP on 2026-12-29', ''],
    ['Sent Rs.182.00 from Kotak Bank AC X1234 to uber.rides@hdfcbank on 29-12-26.UPI Ref 436512345683.', ''],
    ['Rs.2000 withdrawn at SBI ATM S1NB000123045 from A/cX1234 on 29Dec26 Transaction Number 1234. Available Balance Rs.10000.', ''],
    ['Rs.85.00 deducted from your FASTag for vehicle KA01AB1234 at Attibele Toll Plaza', ''],
    ['Payment of Rs.12,500.00 has been received on your HDFC Bank Credit Card ending 1234 on 29-12-2026.', ''],
    ['Your account will be debited with Rs 1,999.00 towards Google Play for the UPI Mandate on 01/01/2027. Pause mandate to stop execution. IDFC FIRST Bank', ''],
    ['Your A/c X1234 is debited by Rs 500.00 for a failed UPI payment. It will be credited back in 3 days.', ''],
  ];
  samples.forEach(function (s) {
    const p = parseSms_(s[0]);
    const decision = isIgnored_(s[0]) || isCardBillPayment_(s[0]) || isUpcoming_(s[0]) ? 'IGNORED' : (autoReason_(s[0], p) || 'ask for reason');
    Logger.log(JSON.stringify({ decision: decision, parsed: p, split: splitReason_(s[1], p.amount) }));
  });
}

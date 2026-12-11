/* =====================================================================
   Compound Profit Calculator
   Plain HTML + CSS + JS — no dependencies, works offline.
   ===================================================================== */
"use strict";

/* ---------------------------------------------------------------------
   1. Constants
--------------------------------------------------------------------- */
const STORAGE_KEY = "cpfx.state.v1";
const THEME_KEY = "cpfx.theme";
const LANG_KEY = "cpfx.lang";

const PER_PAGE = 50;
const INLINE_ROW_LIMIT = 2000; // rows kept in the DOM (hidden) for printing

const DEFAULTS = {
  startingBalance: 1000,
  periods: 12,
  gain: 5,
  dcaMode: "amount",
  dca: 100,
  dcaPercent: 1,
  dcaPeriods: "",
  withdrawalMode: "amount",
  withdrawal: 0,
  withdrawalPercent: 1,
  withdrawalPeriods: "",
  dcaTiming: "end",
  periodUnit: "month",
  currency: "USD",
  pdfPage: "a4",
};

const FIELDS = {
  startingBalance: { min: 0, max: 1e15, money: true, minMessage: "errMin0" },
  periods: {
    min: 1,
    max: 10000,
    integer: true,
    required: true,
    minMessage: "errMin1",
    maxMessage: "errMaxPeriods",
  },
  gain: { min: -100, max: 1e6, minMessage: "errMinGain" },
  dca: { min: 0, max: 1e15, money: true, minMessage: "errMin0" },
  dcaPercent: { min: 0, max: 1000, minMessage: "errMin0", maxMessage: "errMaxDcaPercent" },
  withdrawal: { min: 0, max: 1e15, money: true, minMessage: "errMin0" },
  withdrawalPercent: { min: 0, max: 100, minMessage: "errMin0", maxMessage: "errMaxPercent" },
};
// minMessage / maxMessage are translation keys (see i18n.js); other limits use "errTooLarge".

// "amount": a fixed sum each period. "percent": a share of the balance.
const DCA_MODES = { amount: "Amount", percent: "% of balance" };

/** State keys holding a period list such as "1-6, 12" (empty = every period). */
const PERIOD_LISTS = ["dcaPeriods", "withdrawalPeriods"];

// Each cash flow has a type dropdown that switches between an amount input and a % input.
const MODE_GROUPS = {
  dca: { mode: "dcaMode", amount: "dca", percent: "dcaPercent" },
  withdrawal: { mode: "withdrawalMode", amount: "withdrawal", percent: "withdrawalPercent" },
};

// Period units; their names are translated as unit_*, units_* and adj_* in i18n.js.
const UNITS = { day: "days", week: "weeks", month: "months", year: "years" };
// Used for the annualized rate (APY).
const PERIODS_PER_YEAR = { day: 365, week: 52, month: 12, year: 1 };
const CURRENCY_SYMBOLS = { USD: "$", THB: "฿", EUR: "€", GBP: "£", NONE: "" };

// widthMm is the page width used for the printed content width.
const PAGE_OPTIONS = {
  a4: { size: "A4 portrait", widthMm: 210 },
  a4l: { size: "A4 landscape", widthMm: 297 },
  letter: { size: "Letter portrait", widthMm: 215.9 },
  letterl: { size: "Letter landscape", widthMm: 279.4 },
};

const PRINT_MARGIN_MM = 12;
const PRINT_CARD_PADDING_MM = 4;
const PRINT_CARD_BORDER_PX = 2;
// Keep in sync with the print rules for .schedule in style.css.
const PRINT_FONT_PX = 8.5 * (96 / 72);
const PRINT_CELL_PADDING_PX = 5 * (96 / 72);
const MM_TO_PX = 96 / 25.4;

// Cash flow timing options and the key of each one's hint text.
const TIMING_HINTS = { end: "timingHintEnd", begin: "timingHintBegin" };

/* ---------------------------------------------------------------------
   2. Small helpers
--------------------------------------------------------------------- */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function xmlEsc(text) {
  // Control characters other than tab and newlines are not allowed in XML 1.0.
  return String(text).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[ch]
  ));
}

const nf2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const nfInput = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const nfCompact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/* Language: the chosen one is saved apart from the parameters, so Reset keeps it. */
let lang = "en";

/** Translated text for `key`, with {name} placeholders filled from `vars`. */
function t(key, vars) {
  const text = (I18N[lang] && I18N[lang][key]) ?? I18N.en[key] ?? key;
  return vars ? text.replace(/\{(\w+)\}/g, (all, name) => (name in vars ? vars[name] : all)) : text;
}

/** "12 periods" / "1 period" in the current language. */
function periodCount(n) {
  return t(n === 1 ? "periodCountOne" : "periodCount", { n: nf0.format(n) });
}

function generatedText() {
  const format = new Intl.DateTimeFormat(LANG_LOCALES[lang], { dateStyle: "medium", timeStyle: "short" });
  return t("generated", { date: format.format(new Date()) });
}

function symbol() {
  return CURRENCY_SYMBOLS[state.currency];
}

/** Short form for very large amounts, e.g. 1.5e18 -> "1.50Qi". */
const COMPACT_SUFFIXES = ["", "K", "M", "B", "T", "Qa", "Qi", "Sx", "Sp", "Oc", "No", "Dc"];

function compact(value) {
  // Past the last suffix the number would print in full, so use scientific notation.
  if (value >= Math.pow(10, 3 * COMPACT_SUFFIXES.length)) return value.toExponential(2);
  const tier = Math.min(Math.floor(Math.log10(value) / 3), COMPACT_SUFFIXES.length - 1);
  return nf2.format(value / Math.pow(10, 3 * tier)) + COMPACT_SUFFIXES[tier];
}

/** Format money with a thousands separator and 2 decimals, e.g. "$1,234.50". */
function money(value, { sign = false } = {}) {
  const rounded = Math.abs(value) > 1e300 ? value : Math.round(value * 100) / 100;
  const abs = Math.abs(rounded);
  const body = symbol() + (abs >= 1e15 ? compact(abs) : nf2.format(abs));
  if (rounded < 0) return "-" + body;
  return sign && rounded > 0 ? "+" + body : body;
}

/** Format a ratio as a percentage; huge ratios use scientific notation. */
function percent(ratio) {
  const value = ratio * 100;
  return `${Math.abs(value) >= 1e9 ? value.toExponential(2) : nf2.format(value)}%`;
}

/** Returns "cell-positive", "cell-negative" or "" for values that round to zero. */
function signClass(value) {
  const rounded = Math.round(value * 100);
  if (rounded === 0) return "";
  return rounded > 0 ? "cell-positive" : "cell-negative";
}

/* ---------------------------------------------------------------------
   3. State
--------------------------------------------------------------------- */
let state = { ...DEFAULTS };
let model = null;
let page = 1;
let printing = false;

function sanitizeState(input) {
  const s = { ...DEFAULTS, ...(input || {}) };
  const num = (value, min, max, fallback) => (
    Number.isFinite(value) ? clamp(value, min, max) : fallback
  );

  s.startingBalance = num(s.startingBalance, 0, FIELDS.startingBalance.max, DEFAULTS.startingBalance);
  s.periods = Number.isInteger(s.periods) ? clamp(s.periods, 1, FIELDS.periods.max) : DEFAULTS.periods;
  s.gain = num(s.gain, FIELDS.gain.min, FIELDS.gain.max, DEFAULTS.gain);
  s.dca = num(s.dca, 0, FIELDS.dca.max, DEFAULTS.dca);
  s.dcaPercent = num(s.dcaPercent, 0, FIELDS.dcaPercent.max, DEFAULTS.dcaPercent);
  s.withdrawal = num(s.withdrawal, 0, FIELDS.withdrawal.max, DEFAULTS.withdrawal);
  s.withdrawalPercent = num(s.withdrawalPercent, 0, FIELDS.withdrawalPercent.max, DEFAULTS.withdrawalPercent);
  PERIOD_LISTS.forEach((key) => {
    // A list with no periods in it (e.g. ",,") means every period: store it as "".
    if (typeof s[key] !== "string" || !parsePeriodList(s[key]).ranges) s[key] = "";
  });
  // hasOwn guards against values like "constructor" or "toString" from tampered storage.
  const hasOwn = (obj, key) => typeof key === "string" && Object.prototype.hasOwnProperty.call(obj, key);
  if (!hasOwn(TIMING_HINTS, s.dcaTiming)) s.dcaTiming = "end";
  if (!hasOwn(UNITS, s.periodUnit)) s.periodUnit = "month";
  if (!hasOwn(CURRENCY_SYMBOLS, s.currency)) s.currency = "USD";
  if (!hasOwn(PAGE_OPTIONS, s.pdfPage)) s.pdfPage = "a4";
  if (!hasOwn(DCA_MODES, s.dcaMode)) s.dcaMode = "amount";
  if (!hasOwn(DCA_MODES, s.withdrawalMode)) s.withdrawalMode = "amount";
  // Drop unknown keys so stale storage does not linger in saved state.
  return Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, s[key]]));
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return sanitizeState(raw ? JSON.parse(raw) : null);
  } catch (err) {
    return { ...DEFAULTS };
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    /* Storage can be unavailable (private mode); the app still works. */
  }
}

/* ---------------------------------------------------------------------
   4. Calculation
--------------------------------------------------------------------- */
function startOfToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Date after `count` periods. Month/year steps keep the day of month where possible. */
function addPeriod(base, unit, count) {
  const date = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  if (unit === "day") {
    date.setDate(date.getDate() + count);
  } else if (unit === "week") {
    date.setDate(date.getDate() + 7 * count);
  } else {
    const months = unit === "year" ? 12 * count : count;
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + months);
    const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, lastDay));
  }
  return date;
}

/** "Jan 5, 2027" in English; "5 ม.ค. 2027" in Thai and Lao. */
function fmtDate(date) {
  const month = LANG_MONTHS[lang][date.getMonth()];
  return lang === "en"
    ? `${month} ${date.getDate()}, ${date.getFullYear()}`
    : `${date.getDate()} ${month} ${date.getFullYear()}`;
}

/**
 * Compound the balance period by period. DCA and withdrawal share one timing:
 *   End of period:       end = start × (1 + gain) + DCA − withdrawal
 *   Beginning of period: end = (start + DCA − withdrawal) × (1 + gain)
 * DCA is a fixed amount, or in "percent" mode a share of the period's start balance.
 * A withdrawal is a fixed amount, or in "percent" mode a share of the balance at that moment,
 * and never takes more than the balance, so the balance stays ≥ 0.
 * Each only happens in the periods listed in dcaPeriods / withdrawalPeriods (all periods when empty).
 */
function calculate(s) {
  const n = s.periods;
  const rate = s.gain / 100;
  const begin = s.dcaTiming === "begin";
  const percentMode = s.dcaMode === "percent";
  const withdrawPercent = s.withdrawalMode === "percent";
  const addIn = periodMask(parsePeriodList(s.dcaPeriods).ranges, n);
  const withdrawIn = periodMask(parsePeriodList(s.withdrawalPeriods).ranges, n);
  const rows = {};
  ["start", "added", "taken", "earned", "end", "invested", "withdrawn"].forEach((key) => {
    rows[key] = new Float64Array(n + 1);
  });

  let balance = s.startingBalance;
  let invested = s.startingBalance;
  let withdrawn = 0;
  rows.end[0] = balance;
  rows.invested[0] = invested;

  for (let i = 1; i <= n; i++) {
    const start = balance;
    const added = addIn && !addIn[i] ? 0 : percentMode ? start * (s.dcaPercent / 100) : s.dca;
    let taken = 0;
    const flow = () => {
      balance += added;
      invested += added;
      if (!withdrawIn || withdrawIn[i]) {
        taken = Math.min(withdrawPercent ? balance * (s.withdrawalPercent / 100) : s.withdrawal, balance);
      }
      balance -= taken;
      withdrawn += taken;
    };
    if (begin) flow();
    const earned = balance * rate;
    balance += earned;
    if (!begin) flow();

    rows.start[i] = start;
    rows.added[i] = added;
    rows.taken[i] = taken;
    rows.earned[i] = earned;
    rows.end[i] = balance;
    rows.invested[i] = invested;
    rows.withdrawn[i] = withdrawn;
  }

  const profit = balance + withdrawn - invested;
  return {
    n,
    rows,
    final: balance,
    invested,
    withdrawn,
    profit,
    return: invested > 0 ? profit / invested : null,
    // Effective yearly rate of the per-period gain.
    apy: Math.pow(1 + rate, PERIODS_PER_YEAR[s.periodUnit]) - 1,
    startDate: startOfToday(),
  };
}

/**
 * Parse a list of periods such as "1-6, 12, 24-120/12" (a range with an optional step).
 * Empty text means every period: ranges is then null.
 */
function parsePeriodList(text) {
  if (text.length > 500) return { ok: false, message: t("listTooLong") };
  const ranges = [];
  for (const part of text.split(",")) {
    const item = part.replace(/\s+/g, "");
    if (item === "") continue;
    const match = /^(\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(item);
    if (!match) return { ok: false, message: t("listBadItem", { item: part.trim() }) };
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    const step = match[3] ? Number(match[3]) : 1;
    if (from < 1) return { ok: false, message: t("listStart") };
    if (to < from) return { ok: false, message: t("listOrder", { item }) };
    if (step < 1) return { ok: false, message: t("listStep") };
    ranges.push([from, to, step]);
  }
  return { ok: true, ranges: ranges.length ? ranges : null };
}

/** 1 for every period 1..n that a parsed list includes; null means every period. */
function periodMask(ranges, n) {
  if (!ranges) return null;
  const mask = new Uint8Array(n + 1);
  for (const [from, to, step] of ranges) {
    for (let i = from; i <= Math.min(to, n); i += step) mask[i] = 1;
  }
  return mask;
}

/** Net profit at the end of `period`: balance plus withdrawals minus contributions. */
function profitAt(rows, period) {
  return rows.end[period] + rows.withdrawn[period] - rows.invested[period];
}
/* ---------------------------------------------------------------------
   5. Excel export (.xlsx written from scratch: a ZIP of XML parts)
--------------------------------------------------------------------- */
const XL_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

// Cell style indices used below (see cellXfs in STYLES_XML).
const XL = {
  text: 7, label: 8, textValue: 9, moneyValue: 10, intValue: 11, percentValue: 12,
  title: 13, section: 14, header: 2,
  money: 3, integer: 4, percent: 5, date: 6,
};

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${XL_NS}">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00;[Red]-#,##0.00"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts>
<fonts count="4">
<font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="14"/><color rgb="FF0F172A"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="4">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF2563EB"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE8EFFD"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left/><right/><top/><bottom style="thin"><color rgb="FFD9DEE7"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="15">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
<xf numFmtId="10" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="10" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a ZIP archive with stored (uncompressed) entries. */
function zipStore(entries) {
  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true); // compressed size
    lv.setUint32(22, data.length, true); // uncompressed size
    lv.setUint16(26, name.length, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const output = new Uint8Array(offset + centralSize + end.length);
  let position = 0;
  for (const part of [...localParts, ...centralParts, end]) {
    output.set(part, position);
    position += part.length;
  }
  return output;
}

function columnName(index) {
  let name = "";
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/** Excel serial date: days since 1899-12-30. */
function excelSerial(date) {
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((utc - Date.UTC(1899, 11, 30)) / 86400000);
}

/** One cell: numbers are written as values, strings as inline strings. */
function xlCell(ref, value, style) {
  const attrs = `r="${ref}"${style ? ` s="${style}"` : ""}`;
  if (typeof value === "number") return `<c ${attrs}><v>${value}</v></c>`;
  return `<c ${attrs} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(value)}</t></is></c>`;
}

function xlRow(number, cells) {
  return `<row r="${number}">${cells}</row>`;
}
function buildSummarySheet(s, m) {
  const out = [];
  let rowNumber = 0;
  const row = (cells) => {
    rowNumber += 1;
    const content = typeof cells === "function" ? cells(rowNumber) : cells;
    out.push(xlRow(rowNumber, content));
    return rowNumber;
  };
  const pair = (label, value, style) => row((r) => (
    xlCell(`A${r}`, label, XL.label) + xlCell(`B${r}`, value, style)
  ));

  const modeText = (mode) => t(mode === "percent" ? "modePercent" : "xlFixedAmount");
  row((r) => xlCell(`A${r}`, t("printTitle"), XL.title));
  row((r) => xlCell(`A${r}`, generatedText(), XL.text));
  row("");
  row((r) => xlCell(`A${r}`, t("xlParameters"), XL.section) + xlCell(`B${r}`, t("xlValue"), XL.section));
  pair(t("startingBalance"), s.startingBalance, XL.moneyValue);
  pair(t("periods"), s.periods, XL.intValue);
  pair(t("periodUnit"), t(`unit_${s.periodUnit}`), XL.textValue);
  pair(t("gain"), s.gain / 100, XL.percentValue);
  pair(t("xlDcaType"), modeText(s.dcaMode), XL.textValue);
  if (s.dcaMode === "percent") pair(t("dca"), s.dcaPercent / 100, XL.percentValue);
  else pair(t("dca"), s.dca, XL.moneyValue);
  pair(t("dcaPeriods"), s.dcaPeriods || t("everyPeriodPlaceholder"), XL.textValue);
  pair(t("xlWithdrawalType"), modeText(s.withdrawalMode), XL.textValue);
  if (s.withdrawalMode === "percent") pair(t("withdrawal"), s.withdrawalPercent / 100, XL.percentValue);
  else pair(t("withdrawal"), s.withdrawal, XL.moneyValue);
  pair(t("withdrawalPeriods"), s.withdrawalPeriods || t("everyPeriodPlaceholder"), XL.textValue);
  pair(t("timing"), t(s.dcaTiming === "begin" ? "timingBegin" : "timingEnd"), XL.textValue);
  pair(t("xlStartDate"), excelSerial(m.startDate), XL.date);
  row("");
  row((r) => xlCell(`A${r}`, t("xlResults"), XL.section) + xlCell(`B${r}`, t("xlValue"), XL.section));
  pair(t("finalBalance"), m.final, XL.moneyValue);
  pair(t("xlContributed"), m.invested - s.startingBalance, XL.moneyValue);
  pair(t("totalInvested"), m.invested, XL.moneyValue);
  pair(t("xlTotalWithdrawn"), m.withdrawn, XL.moneyValue);
  pair(t("netProfit"), m.profit, XL.moneyValue);
  // With nothing invested there is no return: written as "–", as on the page.
  pair(t("totalReturn"), m.return === null ? "–" : m.return, m.return === null ? XL.textValue : XL.percentValue);
  // Excel cannot store Infinity, so an overflowing APY is written as text.
  pair(t("apy"), Number.isFinite(m.apy) ? m.apy : t("xlTooLarge"), Number.isFinite(m.apy) ? XL.percentValue : XL.textValue);

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${XL_NS}"><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews><cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="2" width="22" customWidth="1"/></cols><sheetData>${out.join("")}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
}

function buildScheduleSheet(s, m) {
  const headers = ["#", t("colDate"), t("colStart"), t("colDca"), t("colWithdrawal"), t("colGain"), t("colEnd"), t("totalInvested"), t("xlTotalWithdrawn"), t("netProfit")];
  const styles = [XL.integer, XL.date, XL.money, XL.money, XL.money, XL.money, XL.money, XL.money, XL.money, XL.money];
  const widths = [7, 13, 16, 13, 13, 13, 16, 16, 16, 16];
  const lastColumn = columnName(headers.length - 1);

  const out = [];
  out.push(xlRow(1, headers.map((title, i) => xlCell(`${columnName(i)}1`, title, XL.header)).join("")));
  const r = m.rows;
  for (let i = 1; i <= m.n; i++) {
    const rn = i + 1;
    const date = addPeriod(m.startDate, s.periodUnit, i);
    const values = [
      i,
      // Excel dates stop at 9999-12-31; later dates are written as text.
      date.getFullYear() > 9999 ? fmtDate(date) : excelSerial(date),
      r.start[i],
      r.added[i],
      r.taken[i] ? -r.taken[i] : 0,
      r.earned[i],
      r.end[i],
      r.invested[i],
      r.withdrawn[i],
      profitAt(r, i),
    ];
    out.push(xlRow(rn, values.map((value, c) => xlCell(`${columnName(c)}${rn}`, value, styles[c])).join("")));
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${XL_NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${out.join("")}</sheetData><autoFilter ref="A1:${lastColumn}${m.n + 1}"/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
}

function buildXlsx(s, m) {
  const encoder = new TextEncoder();
  const xml = (text) => encoder.encode(text);
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const packageRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="${XL_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(t("xlSummary"))}" sheetId="1" r:id="rId1"/><sheet name="${xmlEsc(t("xlSchedule"))}" sheetId="2" r:id="rId2"/></sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

  return zipStore([
    { name: "[Content_Types].xml", data: xml(types) },
    { name: "_rels/.rels", data: xml(packageRels) },
    { name: "xl/workbook.xml", data: xml(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: xml(workbookRels) },
    { name: "xl/styles.xml", data: xml(STYLES_XML) },
    { name: "xl/worksheets/sheet1.xml", data: xml(buildSummarySheet(s, m)) },
    { name: "xl/worksheets/sheet2.xml", data: xml(buildScheduleSheet(s, m)) },
  ]);
}

function downloadExcel() {
  const blob = new Blob([buildXlsx(state, model)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const today = model.startDate;
  link.href = url;
  link.download = `compound-profit_${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(t("toastExcel"));
}

/* ---------------------------------------------------------------------
   6. Print fit: shrink the printed table when it is wider than the page
--------------------------------------------------------------------- */
let measureContext = null;

function measureText(text, font) {
  if (!measureContext) measureContext = document.createElement("canvas").getContext("2d");
  measureContext.font = font;
  return measureContext.measureText(text).width;
}

function printFont() {
  const family = getComputedStyle(document.documentElement).getPropertyValue("--font")
    .replace("-apple-system,", "")
    .trim() || "sans-serif";
  return `${PRINT_FONT_PX.toFixed(2)}px ${family}`;
}

/** Estimated natural width (px) of the printed table. */
function measurePrintTableWidth() {
  const font = printFont();
  const r = model.rows;
  // Signed columns get a "+"/"-" prefix, so measure with a sign.
  const widest = (values, signed) => {
    let peak = 0;
    for (let i = 1; i < values.length; i++) {
      const abs = Math.abs(values[i]);
      if (abs > peak) peak = abs;
    }
    return (signed ? "+" : "") + money(peak);
  };
  const profits = new Float64Array(r.end.length);
  for (let i = 1; i < r.end.length; i++) profits[i] = profitAt(r, i);
  const lastYear = dateOf(model.n).getFullYear();
  let dateWidth = 0;
  for (let month = 0; month < 12; month++) {
    dateWidth = Math.max(dateWidth, measureText(fmtDate(new Date(lastYear, month, 28)), font));
  }

  const columns = [
    Math.max(measureText("#", font), measureText(String(model.n), font)),
    Math.max(measureText(t("colDate"), font), dateWidth),
    Math.max(measureText(t("colStart"), font), measureText(widest(r.start), font)),
    Math.max(measureText(t("colDca"), font), measureText(widest(r.added), font)),
    // The withdrawal column is hidden when there are no withdrawals.
    model.withdrawn > 0 ? Math.max(measureText(t("colWithdrawal"), font), measureText(widest(r.taken, true), font)) : null,
    Math.max(measureText(t("colGain"), font), measureText(widest(r.earned, true), font)),
    Math.max(measureText(t("colEnd"), font), measureText(widest(r.end), font)),
    Math.max(measureText(t("totalInvested"), font), measureText(widest(r.invested), font)),
    Math.max(measureText(t("netProfit"), font), measureText(widest(profits, true), font)),
  ];

  const padding = PRINT_CELL_PADDING_PX * 2 + 3;
  return columns.reduce((sum, width) => (width === null ? sum : sum + width + padding), 0);
}

function printContentWidth() {
  const pageWidthMm = PAGE_OPTIONS[state.pdfPage].widthMm;
  return (pageWidthMm - PRINT_MARGIN_MM * 2) * MM_TO_PX - PRINT_CARD_BORDER_PX;
}

function updatePrintZoom() {
  const available = printContentWidth();
  // The estimate already runs 1–3% above the real table, so a small margin is enough.
  const natural = measurePrintTableWidth() * 1.01;
  const zoom = natural > available ? Math.max(0.5, available / natural) : 1;
  document.documentElement.style.setProperty("--print-zoom", zoom.toFixed(4));
}
/* ---------------------------------------------------------------------
   7. Rendering: summary cards
--------------------------------------------------------------------- */
const els = {};

function renderStats() {
  const m = model;
  const setValue = (id, text) => {
    const el = $(`#${id}`);
    el.textContent = text;
    el.classList.toggle("is-long", text.length > 13 && text.length <= 17);
    el.classList.toggle("is-xlong", text.length > 17);
  };

  const after = t(m.n === 1 ? "afterPeriod" : "afterPeriods", { n: nf0.format(m.n) });
  setValue("statFinal", money(m.final));
  $("#statFinalSub").textContent = m.withdrawn > 0
    ? `${after} · ${t("withdrawnAmount", { amount: money(m.withdrawn) })}`
    : after;

  setValue("statInvested", money(m.invested));
  $("#statInvestedSub").textContent = t("investedSub", {
    start: money(state.startingBalance),
    dca: money(m.invested - state.startingBalance),
  });

  setValue("statProfit", money(m.profit, { sign: true }));
  $("#statProfitSub").textContent = t(m.withdrawn > 0 ? "profitSubWithdrawn" : "profitSub");
  $("#statApy").textContent = Number.isFinite(m.apy) ? t("apyLine", { rate: percent(m.apy) }) : "";
  $("#statProfitCard").classList.toggle("is-positive", m.profit > 0.005);
  $("#statProfitCard").classList.toggle("is-negative", m.profit < -0.005);

  setValue("statReturn", m.return === null ? "–" : percent(m.return));
  $("#statReturnCard").classList.toggle("is-positive", m.return !== null && m.return > 0.00005);
  $("#statReturnCard").classList.toggle("is-negative", m.return !== null && m.return < -0.00005);

  $("#tableSubtitle").textContent = `${periodCount(m.n)} · ${t(`adj_${state.periodUnit}`)}`;
}

/* ---------------------------------------------------------------------
   8. Rendering: chart (inline SVG)
--------------------------------------------------------------------- */
let hoverIndex = null;
let chartGeom = null;

function niceStep(rough) {
  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(rough, 1e-9))));
  const normalized = rough / magnitude;
  const factor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return Math.max(1, Math.round(factor * magnitude));
}

/** Polyline path; long series are reduced to their min/max points per bucket. */
function linePath(values, geom) {
  const maxPoints = 700;
  const n = values.length - 1;
  const point = (i) => `${geom.x(i).toFixed(1)} ${geom.y(values[i]).toFixed(1)}`;
  if (n <= maxPoints) {
    let d = "";
    for (let i = 0; i <= n; i++) d += (i ? "L" : "M") + point(i);
    return d;
  }
  let d = "M" + point(0);
  const bucket = n / maxPoints;
  for (let b = 0; b < maxPoints; b++) {
    const first = Math.floor(b * bucket) + 1;
    const last = Math.min(n, Math.floor((b + 1) * bucket));
    if (first > last) continue;
    let low = first;
    let high = first;
    for (let i = first + 1; i <= last; i++) {
      if (values[i] < values[low]) low = i;
      if (values[i] > values[high]) high = i;
    }
    d += "L" + point(Math.min(low, high)) + "L" + point(Math.max(low, high));
  }
  return d;
}

function axisLabel(date, unit, showYear) {
  const year = `'${String(date.getFullYear()).slice(2)}`;
  if (unit === "year") return String(date.getFullYear());
  const month = LANG_MONTHS[lang][date.getMonth()];
  if (unit === "month") return `${month}${showYear ? " " + year : ""}`;
  const day = lang === "en" ? `${month} ${date.getDate()}` : `${date.getDate()} ${month}`;
  return `${day}${showYear ? " " + year : ""}`;
}

function renderChart(width) {
  if (!model) return;
  const m = model;
  const unit = state.periodUnit;
  const n = m.n;
  width = Math.max(260, Math.round(width || els.chart.clientWidth || 640));
  const height = Math.round(clamp(width * 0.4, 230, 360));
  const pad = { top: 20, right: 18, bottom: 32, left: 8 };
  const plotW = Math.max(10, width - pad.left - pad.right);
  const plotH = Math.max(10, height - pad.top - pad.bottom);

  let peak = 0;
  for (let i = 0; i <= n; i++) {
    peak = Math.max(peak, m.rows.end[i], m.rows.invested[i]);
  }
  const step = peak > 0 ? niceStep(peak / 5) : 1;
  const yMax = Math.max(step, Math.ceil(peak / step - 1e-9) * step);

  const geom = {
    width,
    height,
    pad,
    plotW,
    plotH,
    x: (i) => pad.left + (i / n) * plotW,
    y: (value) => pad.top + plotH - (value / yMax) * plotH,
  };

  const parts = [];
  const balance = linePath(m.rows.end, geom);
  const invested = linePath(m.rows.invested, geom);
  const baseline = (pad.top + plotH).toFixed(1);

  parts.push(
    `<svg class="chart-svg${hoverIndex === null ? " is-idle" : ""}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${xmlEsc(t("chartAria"))}">`,
    `<defs><linearGradient id="balanceArea" x1="0" y1="0" x2="0" y2="1"><stop class="stop-top" offset="0"/><stop class="stop-bottom" offset="1"/></linearGradient></defs>`,
  );

  for (let value = 0; value <= yMax * (1 + 1e-9); value += step) {
    const y = geom.y(value).toFixed(1);
    parts.push(
      `<line class="grid" x1="${pad.left}" x2="${width - pad.right}" y1="${y}" y2="${y}"/>`,
      `<text class="label" x="${pad.left + 2}" y="${Number(y) - 6}">${symbol()}${value >= 1e15 ? compact(value) : nfCompact.format(value)}</text>`,
    );
  }

  const baseY = pad.top + plotH;
  const tickStep = niceStep(n / Math.max(2, Math.floor(plotW / 78)));
  let previousYear = null;
  for (let i = 0; i <= n; i += tickStep) {
    const date = addPeriod(m.startDate, unit, i);
    const showYear = previousYear === null || date.getFullYear() !== previousYear;
    previousYear = date.getFullYear();
    const x = geom.x(i).toFixed(1);
    const anchor = i === 0 ? "start" : Number(x) > width - pad.right - 34 ? "end" : "middle";
    parts.push(
      `<line class="tick" x1="${x}" x2="${x}" y1="${baseY}" y2="${baseY + 5}"/>`,
      `<text class="label" x="${x}" y="${height - 8}" text-anchor="${anchor}">${axisLabel(date, unit, showYear)}</text>`,
    );
  }

  parts.push(
    `<path class="area" d="${balance}L${(width - pad.right).toFixed(1)} ${baseline}L${pad.left} ${baseline}Z"/>`,
    `<path class="line-invested" d="${invested}"/>`,
    `<path class="line-balance" d="${balance}"/>`,
    `<g class="hover"><line class="guide" y1="${pad.top}" y2="${baseY}"/>`,
    `<circle class="dot dot-invested" r="4"/><circle class="dot dot-balance" r="4"/></g>`,
    `</svg>`,
  );

  els.chart.querySelector("svg")?.remove();
  els.chart.insertAdjacentHTML("afterbegin", parts.join(""));
  chartGeom = geom;
  bindChartEvents();
  if (hoverIndex !== null) showHover(Math.min(hoverIndex, n));
}
function bindChartEvents() {
  const svg = els.chart.querySelector("svg");
  const track = (event) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !chartGeom) return;
    const localX = ((event.clientX - rect.left) / rect.width) * chartGeom.width;
    const ratio = (localX - chartGeom.pad.left) / chartGeom.plotW;
    if (ratio < -0.02 || ratio > 1.02) {
      hideHover();
      return;
    }
    showHover(Math.round(clamp(ratio, 0, 1) * model.n));
  };
  svg.addEventListener("pointermove", track);
  // A tap on a touch screen sends no pointermove, so show the point on pointerdown too.
  svg.addEventListener("pointerdown", track);
  // A finger lifting also "leaves": keep the tooltip on touch until a tap outside the chart.
  svg.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") hideHover();
  });
}

function showHover(index) {
  hoverIndex = index;
  const svg = els.chart.querySelector("svg");
  if (!svg || !chartGeom) return;
  const m = model;
  const x = chartGeom.x(index).toFixed(1);
  const guide = svg.querySelector(".guide");
  const dots = svg.querySelectorAll(".dot");
  guide.setAttribute("x1", x);
  guide.setAttribute("x2", x);
  dots[0].setAttribute("cx", x);
  dots[0].setAttribute("cy", chartGeom.y(m.rows.invested[index]).toFixed(1));
  dots[1].setAttribute("cx", x);
  dots[1].setAttribute("cy", chartGeom.y(m.rows.end[index]).toFixed(1));
  svg.classList.remove("is-idle");

  const profit = profitAt(m.rows, index);
  $("#ttTitle").textContent = t("tooltipTitle", { n: index, date: fmtDate(addPeriod(m.startDate, state.periodUnit, index)) });
  $("#ttBalance").textContent = money(m.rows.end[index]);
  $("#ttInvested").textContent = money(m.rows.invested[index]);
  const profitEl = $("#ttProfit");
  profitEl.textContent = money(profit, { sign: true });
  profitEl.classList.toggle("is-positive", profit > 0.005);
  profitEl.classList.toggle("is-negative", profit < -0.005);

  const tooltip = $("#chartTooltip");
  tooltip.hidden = false;
  const scale = svg.getBoundingClientRect().width / chartGeom.width;
  const left = Number(x) * scale + 14;
  tooltip.style.left = `${left + tooltip.offsetWidth > els.chart.clientWidth ? Number(x) * scale - tooltip.offsetWidth - 14 : left}px`;
}

function hideHover() {
  hoverIndex = null;
  els.chart.querySelector("svg")?.classList.add("is-idle");
  $("#chartTooltip").hidden = true;
}

/* ---------------------------------------------------------------------
   9. Rendering: table & pagination
--------------------------------------------------------------------- */
function dateOf(period) {
  return addPeriod(model.startDate, state.periodUnit, period);
}

function rowHtml(period, hidden) {
  const r = model.rows;
  const profit = profitAt(r, period);
  return (
    `<tr${hidden ? " hidden" : ""}>` +
    `<td class="cell-muted">${period}</td>` +
    `<td class="cell-muted">${fmtDate(dateOf(period))}</td>` +
    `<td>${money(r.start[period])}</td>` +
    `<td>${money(r.added[period])}</td>` +
    `<td class="col-wd${r.taken[period] ? " cell-negative" : ""}">${money(-r.taken[period])}</td>` +
    `<td class="${signClass(r.earned[period])}">${money(r.earned[period], { sign: true })}</td>` +
    `<td>${money(r.end[period])}</td>` +
    `<td>${money(r.invested[period])}</td>` +
    `<td class="${signClass(profit)}">${money(profit, { sign: true })}</td>` +
    `</tr>`
  );
}

function renderTable() {
  const total = model.n;
  const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));
  page = clamp(page, 1, totalPages);
  const from = (page - 1) * PER_PAGE;
  const to = Math.min(from + PER_PAGE, total);

  // While printing (or for small projections) every row is in the DOM;
  // rows outside the current page are hidden and only revealed by print CSS.
  const allRows = printing || total <= INLINE_ROW_LIMIT;
  const first = allRows ? 1 : from + 1;
  const last = allRows ? total : to;
  const html = [];
  for (let period = first; period <= last; period++) {
    html.push(rowHtml(period, !printing && allRows && (period <= from || period > to)));
  }
  els.tbody.innerHTML = html.join("");
  $("#schedule").classList.toggle("hide-wd", !(model.withdrawn > 0));

  const pager = $("#pager");
  pager.hidden = totalPages <= 1 || printing;
  if (!pager.hidden) {
    $("#pagerInfo").textContent = t("pagerInfo", { from: nf0.format(from + 1), to: nf0.format(to), total: nf0.format(total) });
    $("#pagerStatus").textContent = t("pagerStatus", { page, pages: totalPages });
    $("#pagePrev").disabled = page === 1;
    $("#pageNext").disabled = page === totalPages;
  }
}

/* ---------------------------------------------------------------------
   10. Rendering: printed header
--------------------------------------------------------------------- */
function dcaActive() {
  return state.dcaMode === "percent" ? state.dcaPercent > 0 : state.dca > 0;
}

/** The DCA setting in words, e.g. "$100.00" or "2.00% of balance". */
function dcaText() {
  return state.dcaMode === "percent" ? t("percentOfBalance", { p: nf2.format(state.dcaPercent) }) : money(state.dca);
}

function withdrawalActive() {
  return state.withdrawalMode === "percent" ? state.withdrawalPercent > 0 : state.withdrawal > 0;
}

/** The withdrawal setting in words, e.g. "$50.00" or "4.00% of balance". */
function withdrawalText() {
  return state.withdrawalMode === "percent"
    ? t("percentOfBalance", { p: nf2.format(state.withdrawalPercent) })
    : money(state.withdrawal);
}

function periodsText(key) {
  return state[key] ? t("periodsList", { list: state[key] }) : t("everyPeriod");
}

function renderPrintHeader() {
  $("#printMeta").textContent = generatedText();
  $("#printStarting").textContent = money(state.startingBalance);
  // "1 month", not "1 months".
  const unitName = state.periods === 1 ? t(`unit_${state.periodUnit}`).toLowerCase() : t(`units_${state.periodUnit}`);
  $("#printPeriods").textContent = `${nf0.format(state.periods)} ${unitName}`;
  $("#printGain").textContent = `${nf2.format(state.gain)}%`;
  $("#printDca").textContent = dcaActive()
    ? `${dcaText()} · ${periodsText("dcaPeriods")} · ${t(state.dcaTiming === "begin" ? "beginningOfPeriod" : "endOfPeriod")}`
    : t("none");
  $("#printWithdrawalItem").hidden = !withdrawalActive();
  $("#printWithdrawal").textContent = `${withdrawalText()} · ${periodsText("withdrawalPeriods")}`;
  $("#printApy").textContent = model && Number.isFinite(model.apy) ? percent(model.apy) : "–";
}

function applyPageRule() {
  $("#pageRule").textContent = `@page { size: ${PAGE_OPTIONS[state.pdfPage].size}; margin: ${PRINT_MARGIN_MM}mm; }`;
}
/* ---------------------------------------------------------------------
   11. Parameter inputs
--------------------------------------------------------------------- */
const inputs = {};
const hints = {};

function parseField(raw, def) {
  const text = raw.trim();
  if (text === "") return { ok: !def.required, value: 0, empty: true };
  const cleaned = text.replace(/[\s,]/g, "");
  if (/^[+-]?$/.test(cleaned) || /^[+-]?\.$/.test(cleaned)) return { ok: false, pending: true };
  // Exponents are accepted because String() writes tiny or huge values as "1e-7".
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cleaned)) {
    return { ok: false, message: t("errNumber") };
  }
  const value = Number(cleaned);
  if (def.integer && !Number.isInteger(value)) return { ok: false, message: t("errWhole") };
  if (value < def.min) return { ok: false, message: t(def.minMessage) };
  if (value > def.max) return { ok: false, message: t(def.maxMessage || "errTooLarge") };
  return { ok: true, value: value === 0 ? 0 : value };
}

function inputValue(name, value) {
  if (name === "periods" || name === "gain" || name === "dcaPercent" || name === "withdrawalPercent") return String(value);
  if (Number.isInteger(value)) return nf0.format(value);
  // Up to 8 decimals so a sub-cent amount is not shown as "0.00" while still used.
  return nfInput.format(value);
}

function setFieldError(name, message) {
  const hint = hints[name];
  hint.textContent = message || hint.dataset.default || "";
  hint.classList.toggle("is-error", Boolean(message));
  inputs[name].setAttribute("aria-invalid", message ? "true" : "false");
  inputs[name].closest(".control").classList.toggle("is-invalid", Boolean(message));
}

function validateField(name, silentEmpty) {
  const result = parseField(inputs[name].value, FIELDS[name]);
  let message = "";
  if (!result.ok && !result.pending && !(silentEmpty && result.empty)) {
    message = result.message || t("errNumber");
  }
  setFieldError(name, message);
  return result;
}

function syncInputs() {
  Object.keys(FIELDS).forEach((name) => {
    inputs[name].value = inputValue(name, state[name]);
    setFieldError(name, "");
  });
  $$('input[name="dcaTiming"]').forEach((radio) => {
    radio.checked = radio.value === state.dcaTiming;
  });
  $("#periodUnit").value = state.periodUnit;
  Object.keys(MODE_GROUPS).forEach((group) => {
    $(`#${MODE_GROUPS[group].mode}`).value = state[MODE_GROUPS[group].mode];
    syncMode(group);
  });
  PERIOD_LISTS.forEach((key) => {
    inputs[key].value = state[key];
    setFieldError(key, "");
  });
  $("#currency").value = state.currency;
  $("#pdfPage").value = state.pdfPage;
  $("#timingHint").textContent = t(TIMING_HINTS[state.dcaTiming]);
}

/** Show the input (amount or %) that matches a group's chosen type, e.g. syncMode("dca"). */
function syncMode(group) {
  const { mode, amount, percent } = MODE_GROUPS[group];
  const percentMode = state[mode] === "percent";
  $(`#${group}AmountControl`).hidden = percentMode;
  $(`#${group}PercentControl`).hidden = !percentMode;
  $(`#${group}Label`).htmlFor = percentMode ? percent : amount;
  hints[amount].hidden = percentMode;
  hints[percent].hidden = !percentMode;
}

function syncCurrency() {
  const hasSymbol = symbol() !== "";
  $$(".affix-currency").forEach((affix) => {
    affix.textContent = symbol();
    affix.closest(".control").classList.toggle("has-affix", hasSymbol);
  });
}

function bindInputs() {
  Object.keys(FIELDS).forEach((name) => {
    inputs[name] = $(`[data-field="${name}"]`);
    hints[name] = $(`[data-hint="${name}"]`);
    hints[name].dataset.default = hints[name].textContent;

    inputs[name].addEventListener("input", () => {
      const result = validateField(name, true);
      if (result.ok) update({ [name]: result.value }, name);
      else if (overflowField === name) overflowField = null;
    });
    inputs[name].addEventListener("blur", () => {
      // Keep the overflow message: the typed value is valid but not applied.
      if (overflowField === name) return;
      const result = validateField(name, false);
      if (result.ok) inputs[name].value = inputValue(name, result.value);
    });
    inputs[name].addEventListener("focus", () => {
      // Keep a typed value that overflowed: it is not in state, so do not replace it.
      if (overflowField === name) return;
      // Plain digits are easier to edit than a formatted value.
      if (inputs[name].value.trim() !== "" && validateField(name, true).ok) {
        inputs[name].value = String(state[name]);
      }
    });
  });

  $$('input[name="dcaTiming"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      if (!update({ dcaTiming: radio.value })) {
        $$('input[name="dcaTiming"]').forEach((r) => { r.checked = r.value === state.dcaTiming; });
      }
      $("#timingHint").textContent = t(TIMING_HINTS[state.dcaTiming]);
    });
  });

  Object.keys(MODE_GROUPS).forEach((group) => {
    const { mode, amount, percent } = MODE_GROUPS[group];
    $(`#${mode}`).addEventListener("change", (event) => {
      // Drop a pending overflow on the input that is about to be hidden.
      [amount, percent].forEach((name) => {
        if (overflowField !== name) return;
        overflowField = null;
        inputs[name].value = inputValue(name, state[name]);
        setFieldError(name, "");
      });
      if (!update({ [mode]: event.target.value })) event.target.value = state[mode];
      syncMode(group);
    });
  });

  // Period lists are text, so they are checked by parsePeriodList, not FIELDS.
  PERIOD_LISTS.forEach((key) => {
    inputs[key] = $(`#${key}`);
    hints[key] = $(`[data-hint="${key}"]`);
    hints[key].dataset.default = hints[key].textContent;
    inputs[key].addEventListener("input", () => {
      const text = inputs[key].value;
      const result = parsePeriodList(text);
      // A trailing "-", "/" or "," is a list still being typed: wait instead of flagging it.
      const typing = /[-/,]\s*$/.test(text);
      setFieldError(key, result.ok || typing ? "" : result.message);
      // A list with no periods in it (e.g. ",,") means every period: store it as "".
      if (result.ok) update({ [key]: result.ranges ? text.trim() : "" }, key);
      else if (overflowField === key) overflowField = null;
    });
    inputs[key].addEventListener("blur", () => {
      // Keep the overflow message: the typed list is valid but not applied.
      if (overflowField === key) return;
      const result = parsePeriodList(inputs[key].value);
      setFieldError(key, result.ok ? "" : result.message);
    });
  });

  $("#periodUnit").addEventListener("change", (event) => {
    update({ periodUnit: event.target.value });
  });

  $("#currency").addEventListener("change", (event) => {
    update({ currency: event.target.value });
  });

  $("#pdfPage").addEventListener("change", (event) => {
    state.pdfPage = event.target.value;
    applyPageRule();
    updatePrintZoom();
    saveState();
  });

  $("#paramsForm").addEventListener("submit", (event) => event.preventDefault());

  $("#resetBtn").addEventListener("click", () => {
    state = { ...DEFAULTS };
    overflowField = null;
    page = 1;
    applyPageRule();
    syncInputs();
    saveState();
    refresh();
    toast(t("toastReset"));
  });
}

/* ---------------------------------------------------------------------
   12. Theme, toast, print & export actions
--------------------------------------------------------------------- */
function applyTheme(theme, persist = true) {
  document.documentElement.dataset.theme = theme;
  $("#themeToggle").setAttribute("aria-label", t(theme === "dark" ? "themeToLight" : "themeToDark"));
  // Only an explicit toggle is saved, so first-time visitors keep following the OS theme.
  if (!persist) return;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch (err) {
    /* ignore */
  }
}

/** Saved language, else the browser's language when it is Thai or Lao, else English. */
function loadLanguage() {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved && Object.prototype.hasOwnProperty.call(LANGS, saved)) return saved;
  } catch (err) {
    /* ignore */
  }
  const browser = (navigator.language || "").slice(0, 2).toLowerCase();
  return browser === "th" || browser === "lo" ? browser : "en";
}

/** Translate every marked element and redraw the results in `code` ("en", "th" or "lo"). */
function applyLanguage(code, persist = true) {
  lang = code;
  document.documentElement.lang = code;
  document.title = t("appTitle");
  $("#language").value = code;
  $$("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  $$("[data-i18n-aria]").forEach((el) => el.setAttribute("aria-label", t(el.dataset.i18nAria)));
  $$("[data-i18n-title]").forEach((el) => el.setAttribute("title", t(el.dataset.i18nTitle)));
  $$("[data-i18n-placeholder]").forEach((el) => el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder)));
  // Hints fall back to this text when an error clears.
  // Only translated hints: an untranslated one may be showing an error right now.
  Object.values(hints).forEach((hint) => {
    if (hint.dataset.i18n) hint.dataset.default = hint.textContent;
  });
  applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light", false);
  // Shown errors are in the old language: show the saved values again without them.
  overflowField = null;
  syncInputs();
  if (model) render();
  if (!persist) return;
  try {
    localStorage.setItem(LANG_KEY, code);
  } catch (err) {
    /* ignore */
  }
}

let toastTimer = 0;

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-visible"), 4200);
}

function prepareForPrint() {
  printing = true;
  hideHover();
  renderTable();
  renderPrintHeader();
  updatePrintZoom();
  renderChart(printContentWidth() - PRINT_CARD_PADDING_MM * 2 * MM_TO_PX);
}

function finishPrint() {
  printing = false;
  renderTable();
  renderChart();
}

/* ---------------------------------------------------------------------
   13. Start-up
--------------------------------------------------------------------- */

let overflowField = null;

/**
 * Apply a change to the parameters. A change whose result overflows is not
 * applied, so state, saved storage and the shown results always agree.
 * Returns true when the change was applied.
 */
function update(patch, field) {
  const next = { ...state, ...patch };
  const nextModel = calculate(next);
  // Total withdrawn can overflow while the balance stays finite, so check the profit too.
  if (!Number.isFinite(nextModel.final) || !Number.isFinite(nextModel.profit)) {
    if (field) {
      overflowField = field;
      setFieldError(field, t("overflow"));
    } else {
      toast(t("overflow"));
    }
    return false;
  }
  if (overflowField === field) overflowField = null;
  state = next;
  model = nextModel;
  saveState();
  render();

  // Another field may still hold a value that overflowed earlier: retry it.
  if (overflowField && overflowField !== field) {
    const pending = overflowField;
    const text = inputs[pending].value;
    // Period lists are text; every other pending field is a number from FIELDS.
    const result = PERIOD_LISTS.includes(pending)
      ? (({ ok, ranges }) => ({ ok, value: ranges ? text.trim() : "" }))(parsePeriodList(text))
      : parseField(text, FIELDS[pending]);
    if (result.ok && update({ [pending]: result.value }, pending)) setFieldError(pending, "");
  }
  return true;
}

function refresh() {
  model = calculate(state);
  render();
}

function render() {
  syncCurrency();
  renderStats();
  renderTable();
  renderPrintHeader();
  updatePrintZoom();
  renderChart();
}

function init() {
  state = loadState();
  // Saved parameters that overflow (e.g. from an older version) fall back to defaults.
  const saved = calculate(state);
  if (!Number.isFinite(saved.final) || !Number.isFinite(saved.profit)) state = { ...DEFAULTS };
  bindInputs();
  // Also sets the theme button label and fills the inputs (syncInputs).
  applyLanguage(loadLanguage(), false);
  applyPageRule();

  $("#language").addEventListener("change", (event) => applyLanguage(event.target.value));

  $("#themeToggle").addEventListener("click", () => {
    applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  });

  $("#exportBtn").addEventListener("click", downloadExcel);
  $("#savePdfBtn").addEventListener("click", () => {
    prepareForPrint();
    //toast("Choose “Save as PDF” as the destination in the print dialog.");
    window.print();
  });

  $("#pagePrev").addEventListener("click", () => {
    page -= 1;
    renderTable();
  });
  $("#pageNext").addEventListener("click", () => {
    page += 1;
    renderTable();
  });

  window.addEventListener("beforeprint", prepareForPrint);
  window.addEventListener("afterprint", finishPrint);

  els.chart = $("#chart");
  els.tbody = $("#scheduleBody");
  // Touch screens: a tap outside the chart hides its tooltip.
  document.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" && hoverIndex !== null && !els.chart.contains(event.target)) hideHover();
  });
  new ResizeObserver((entries) => {
    if (!printing) renderChart(entries[0].contentRect.width);
  }).observe(els.chart);

  refresh();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
}

"use strict";

/* ----------------------------------------------------------------------------
 * localtime - a small, static world-time comparison board.
 * No build step, no dependencies. All timezone data comes from the browser's
 * Intl APIs so every IANA zone is available and the page loads instantly.
 * -------------------------------------------------------------------------- */

const STORAGE_KEY = "localtime.state.v1";
const HOURS_IN_DAY = 24;

/* ---- timezone catalog (full IANA list straight from the browser) ---------- */

function allTimezones() {
  if (typeof Intl.supportedValuesOf === "function") {
    try {
      return Intl.supportedValuesOf("timeZone");
    } catch (error) {
      /* fall through to the minimal fallback below */
    }
  }
  return [Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"];
}

const TIMEZONES = allTimezones();

// Derive a human "city" label from an IANA id: last path segment, underscores
// turned into spaces. e.g. "America/Argentina/Buenos_Aires" -> "Buenos Aires".
function cityFromTz(tz) {
  const segment = tz.split("/").pop() || tz;
  return segment.replace(/_/g, " ");
}

// Country for a zone (e.g. "Norway"), from the generated TZ_COUNTRY map.
// Falls back to the region/area part of the id when unknown.
function countryFromTz(tz) {
  return (window.TZ_COUNTRY && window.TZ_COUNTRY[tz]) || regionFromTz(tz);
}

// The region/area part of the id, e.g. "America/Argentina".
function regionFromTz(tz) {
  const parts = tz.split("/");
  if (parts.length <= 1) return "";
  return parts.slice(0, -1).join("/").replace(/_/g, " ");
}

// Identity for a place on the board: its timezone plus an optional custom
// label, so "Osaka" and "Tokyo" (both Asia/Tokyo) are distinct but a place
// can never be added twice.
function placeKey(tz, label) {
  return tz + " " + (label || "");
}

// Unified, searchable catalog of places: every IANA zone (label = null, shown
// by its representative city) plus every bundled city alias (label = the city,
// resolving to an underlying IANA zone, e.g. Osaka -> Asia/Tokyo).
const SEARCH_INDEX = (function buildSearchIndex() {
  const index = [];
  for (const tz of TIMEZONES) {
    const city = cityFromTz(tz);
    index.push({ tz, label: null, city, search: null });
  }
  const aliases = window.CITY_ALIASES || [];
  for (const pair of aliases) {
    const city = pair[0];
    const tz = pair[1];
    index.push({ tz, label: city, city, search: null });
  }
  // Precompute each entry's lowercased search haystack once.
  for (const entry of index) {
    const country = (window.TZ_SEARCH && window.TZ_SEARCH[entry.tz]) || "";
    entry.search = (entry.city + " " + country + " " + entry.tz).toLowerCase();
  }
  return index;
})();

/* ---- formatter caches ----------------------------------------------------- */

const partsFormatterCache = new Map();
const abbrFormatterCache = new Map();
const offsetFormatterCache = new Map();

function getOffsetFormatter(tz) {
  let formatter = offsetFormatterCache.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    offsetFormatterCache.set(tz, formatter);
  }
  return formatter;
}

function getPartsFormatter(tz) {
  let formatter = partsFormatterCache.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    partsFormatterCache.set(tz, formatter);
  }
  return formatter;
}

function getAbbrFormatter(tz) {
  let formatter = abbrFormatterCache.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "2-digit",
      timeZoneName: "short",
    });
    abbrFormatterCache.set(tz, formatter);
  }
  return formatter;
}

// All the local wall-clock fields we need for a given instant + zone.
function zoneParts(tz, date) {
  const map = {};
  for (const part of getPartsFormatter(tz).formatToParts(date)) {
    map[part.type] = part.value;
  }
  return {
    weekday: map.weekday,
    month: map.month,
    dayOfMonth: parseInt(map.day, 10),
    hour: parseInt(map.hour, 10),
    minute: parseInt(map.minute, 10),
  };
}

// "GMT+8", "GMT-3:30", "GMT" for the zone at the given instant.
function gmtLabel(tz, date) {
  const minutes = Math.round(offsetMs(tz, date) / 60000);
  if (minutes === 0) return "GMT";
  const sign = minutes > 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return "GMT" + sign + hours + (mins ? ":" + pad2(mins) : "");
}

// Current local clock in the zone, e.g. "14:30".
function zoneClock(tz, date) {
  const parts = zoneParts(tz, date);
  return parts.hour + ":" + pad2(parts.minute);
}

function zoneAbbr(tz, date) {
  for (const part of getAbbrFormatter(tz).formatToParts(date)) {
    if (part.type === "timeZoneName") return part.value;
  }
  return "";
}

// True when the short name is a real abbreviation (PST, CET) rather than a
// plain "GMT+8" offset string.
function isNamedAbbr(abbr) {
  return abbr && !/^(GMT|UTC)/i.test(abbr);
}

// Extra search terms for a zone: its abbreviations and offsets in both winter
// and summer, so queries like "pst", "pdt", "gmt+8", "utc-5" or "+9" match.
// Sampled at fixed Jan/Jul dates to capture standard *and* daylight names.
const SEARCH_REF_WINTER = new Date(Date.UTC(2025, 0, 15, 12));
const SEARCH_REF_SUMMER = new Date(Date.UTC(2025, 6, 15, 12));
const tzExtraCache = new Map();
function tzSearchExtra(tz) {
  let text = tzExtraCache.get(tz);
  if (text !== undefined) return text;
  const parts = new Set();
  // Accurate named abbreviations from tzdb (cet/cest, jst, pst/pdt, aest...).
  const named = window.TZ_ABBR && window.TZ_ABBR[tz];
  if (named) for (const a of named.split(" ")) parts.add(a);
  // Offsets (winter + summer) as gmt/utc/bare forms, e.g. gmt+8 utc+8 +8.
  for (const date of [SEARCH_REF_WINTER, SEARCH_REF_SUMMER]) {
    const abbr = zoneAbbr(tz, date);
    if (abbr) parts.add(abbr.toLowerCase());
    const gmt = gmtLabel(tz, date).toLowerCase(); // "gmt+8" or "gmt"
    parts.add(gmt);
    parts.add(gmt.replace("gmt", "utc"));
    const sign = gmt.slice(3); // "+8" / "-5:30" / ""
    if (sign) parts.add(sign);
  }
  text = " " + Array.from(parts).join(" ");
  tzExtraCache.set(tz, text);
  return text;
}

/* ---- wall-clock <-> instant math (DST aware) ------------------------------ */

// Offset (ms) of tz at the given instant: localWallClock - utc.
function offsetMs(tz, date) {
  const map = {};
  for (const part of getOffsetFormatter(tz).formatToParts(date)) {
    map[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    parseInt(map.year, 10),
    parseInt(map.month, 10) - 1,
    parseInt(map.day, 10),
    parseInt(map.hour, 10),
    parseInt(map.minute, 10),
    parseInt(map.second, 10)
  );
  return asUtc - date.getTime();
}

// Given a wall-clock time in tz, return the absolute instant (Date) for it.
function zonedWallToInstant(tz, year, month, day, hour, minute) {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offset = offsetMs(tz, new Date(utcGuess));
  let instant = new Date(utcGuess - offset);
  // One correction pass handles the DST transition edges.
  const offset2 = offsetMs(tz, instant);
  if (offset2 !== offset) {
    instant = new Date(utcGuess - offset2);
  }
  return instant;
}

/* ---- state ---------------------------------------------------------------- */

let nextZoneId = 1;

const state = {
  zones: [], // { id, tz, format: null|'12'|'24'|'both' }
  homeId: null,
  format: "both", // global default render mode: '12' | '24' | 'both'
  dateISO: null, // selected day, anchored in the home zone
  selectedCol: null,
};

function todayISOInZone(tz) {
  const parts = zoneParts(tz, new Date());
  // zoneParts gives month name; rebuild from a numeric formatter instead.
  const numeric = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return numeric; // en-CA yields YYYY-MM-DD
}

function homeZone() {
  return state.zones.find((z) => z.id === state.homeId) || state.zones[0] || null;
}

function homeTz() {
  const zone = homeZone();
  return zone ? zone.tz : Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function loadState() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
  } catch (error) {
    saved = null;
  }

  // A shared view in the URL takes precedence over locally stored state.
  const shared = parseSharedState();

  if (shared) {
    state.zones = shared.zones.map((z) => ({
      id: nextZoneId++,
      tz: z.tz,
      label: z.label || null,
    }));
    state.homeId = state.zones[0].id;
    if (isValidFormat(shared.format)) state.format = shared.format;
  } else if (saved && Array.isArray(saved.zones) && saved.zones.length) {
    state.zones = saved.zones.map((z) => ({
      id: nextZoneId++,
      tz: z.tz,
      label: z.label || null,
    }));
    state.homeId = state.zones[0] ? state.zones[0].id : null;
    if (isValidFormat(saved.format)) state.format = saved.format;
  } else {
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    state.zones = [{ id: nextZoneId++, tz: localTz, label: null }];
    state.homeId = state.zones[0].id;
    // The core idea: read every place in *your* format. Default a brand-new
    // board to the home zone's own convention (am/pm or 24h) rather than the
    // both-formats comparison view.
    state.format = localHourConvention(localTz);
  }

  state.dateISO = todayISOInZone(homeTz());

  if (shared) {
    if (shared.dateISO) state.dateISO = shared.dateISO;
    if (shared.selectedCol !== null && shared.selectedCol >= 0 && shared.selectedCol < HOURS_IN_DAY) {
      state.selectedCol = shared.selectedCol;
    }
    // Adopt the shared view into local storage so it survives a plain reload.
    saveState();
  }
}

function isValidFormat(format) {
  return format === "12" || format === "24" || format === "both" || format === "local";
}

function saveState() {
  // homeId is always the first zone, so order encodes it.
  const payload = {
    zones: state.zones.map((z) => ({ tz: z.tz, label: z.label })),
    format: state.format,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (error) {
    /* storage may be unavailable (private mode); ignore */
  }
}

/* ---- shareable view links ------------------------------------------------- */

// True when the runtime recognizes the IANA id (links may arrive from another
// browser whose zone list differs slightly).
function isValidTz(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch (error) {
    return false;
  }
}

// Read a raw, still-percent-encoded query value without letting URLSearchParams
// pre-decode it (so our "," zone delimiter survives encoded labels).
function rawParam(name) {
  const match = location.search.match(new RegExp("[?&]" + name + "=([^&]*)"));
  return match ? match[1] : null;
}

// Encode the current board into a query string: zones (home first), non-default
// format, an off-today date, and any pinned column.
function shareQuery() {
  const parts = [];
  const zones = orderedZones();
  if (zones.length) {
    const tzParam = zones
      .map((zone) =>
        encodeURIComponent(zone.tz) + (zone.label ? "~" + encodeURIComponent(zone.label) : "")
      )
      .join(",");
    parts.push("tz=" + tzParam);
  }
  if (state.format !== "both") parts.push("f=" + state.format);
  if (state.dateISO && state.dateISO !== todayISOInZone(homeTz())) parts.push("d=" + state.dateISO);
  if (state.selectedCol !== null) parts.push("c=" + state.selectedCol);
  return parts.join("&");
}

// Parse a shared view out of the current URL, or null when there is none.
function parseSharedState() {
  const tzRaw = rawParam("tz");
  if (!tzRaw) return null;

  const zones = [];
  for (const token of tzRaw.split(",")) {
    if (!token) continue;
    const pieces = token.split("~");
    const tz = decodeURIComponent(pieces[0]);
    if (!isValidTz(tz)) continue;
    const label = pieces[1] ? decodeURIComponent(pieces[1]) : null;
    zones.push({ tz, label });
  }
  if (!zones.length) return null;

  const dateParam = rawParam("d");
  const colParam = rawParam("c");
  return {
    zones,
    format: rawParam("f"),
    dateISO: dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : null,
    selectedCol: colParam !== null && /^\d+$/.test(colParam) ? parseInt(colParam, 10) : null,
  };
}

// Keep the address bar in sync with the board so it is always a shareable link.
function syncURL() {
  const query = shareQuery();
  const url = location.pathname + (query ? "?" + query : "");
  try {
    history.replaceState(null, "", url);
  } catch (error) {
    /* replaceState can throw on some sandboxed origins; the app still works */
  }
}

// Copy a link to the current view to the clipboard, with brief button feedback.
function copyShareLink() {
  syncURL();
  const url = location.href;

  const done = (ok) => flashShareButton(ok ? "Copied!" : "Copy failed");

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => done(true), () => done(copyViaTextarea(url)));
    return;
  }
  done(copyViaTextarea(url));
}

// Clipboard fallback for browsers without the async clipboard API.
function copyViaTextarea(text) {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "absolute";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (error) {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

let shareResetTimer = null;
function flashShareButton(message) {
  const textEl = shareBtnEl.querySelector(".share-text");
  if (!textEl) return;
  if (shareResetTimer) clearTimeout(shareResetTimer);
  const original = "Copy link";
  textEl.textContent = message;
  shareBtnEl.classList.add("is-copied");
  shareResetTimer = setTimeout(() => {
    textEl.textContent = original;
    shareBtnEl.classList.remove("is-copied");
  }, 1600);
}

/* ---- timeline ------------------------------------------------------------- */

// 24 hourly instants starting at 00:00 of the selected day in the home zone.
function buildTimeline() {
  const [year, month, day] = state.dateISO.split("-").map((n) => parseInt(n, 10));
  const tz = homeTz();
  const instants = [];
  for (let hour = 0; hour < HOURS_IN_DAY; hour++) {
    instants.push(zonedWallToInstant(tz, year, month, day, hour, 0));
  }
  return instants;
}

function nowColumn(instants) {
  const now = Date.now();
  for (let i = 0; i < instants.length; i++) {
    const start = instants[i].getTime();
    const end = i + 1 < instants.length ? instants[i + 1].getTime() : start + 3600000;
    if (now >= start && now < end) return i;
  }
  return -1;
}

/* ---- formatting helpers --------------------------------------------------- */

function pad2(value) {
  return value < 10 ? "0" + value : String(value);
}

function format24(hour, minute) {
  return minute === 0 ? String(hour) : hour + ":" + pad2(minute);
}

function format12(hour, minute) {
  const period = hour < 12 ? "am" : "pm";
  const h12 = ((hour + 11) % 12) + 1;
  return minute === 0 ? h12 + period : h12 + ":" + pad2(minute) + period;
}

// The local hour convention (12 or 24) for a zone, per CLDR region defaults.
function localHourConvention(tz) {
  const hour = window.TZ_HOUR && window.TZ_HOUR[tz];
  return hour === 12 ? "12" : "24";
}

// Resolve a row to a concrete render mode: '12' | '24' | 'both'. Format is
// controlled globally only; 'local' maps to the zone's own convention
// (am/pm in Manila, 24h in Madrid).
function effectiveFormat(zone) {
  if (state.format === "local") return localHourConvention(zone.tz);
  return state.format;
}

function dayPartClass(hour) {
  if (hour < 6) return "part-night";
  if (hour < 9) return "part-early";
  if (hour < 19) return "part-day";
  return "part-evening";
}

/* ---- rendering ------------------------------------------------------------ */

const rowsEl = document.getElementById("rows");
const emptyStateEl = document.getElementById("emptyState");
const dateLabelEl = document.getElementById("dateLabel");
const datePickerEl = document.getElementById("datePicker");
const shareBtnEl = document.getElementById("shareBtn");
const clearAllEl = document.getElementById("clearAll");

function orderedZones() {
  const home = homeZone();
  if (!home) return [];
  return [home, ...state.zones.filter((z) => z.id !== home.id)];
}

function render() {
  const timeline = buildTimeline();
  const currentColumn = nowColumn(timeline);
  const now = new Date();

  rowsEl.innerHTML = "";

  const zones = orderedZones();
  emptyStateEl.hidden = zones.length > 0;
  clearAllEl.hidden = zones.length === 0;

  for (const zone of zones) {
    rowsEl.appendChild(renderRow(zone, timeline, currentColumn, now));
  }

  // selected date label, shown in the home zone
  const [year, month, day] = state.dateISO.split("-").map((n) => parseInt(n, 10));
  const labelInstant = zonedWallToInstant(homeTz(), year, month, day, 12, 0);
  dateLabelEl.textContent = new Intl.DateTimeFormat("en-US", {
    timeZone: homeTz(),
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(labelInstant);
  if (datePickerEl) datePickerEl.value = state.dateISO;

  updateFormatButtons();
  syncURL();
}

function renderRow(zone, timeline, currentColumn, now) {
  const isHome = zone.id === state.homeId;
  const fmt = effectiveFormat(zone);

  const row = document.createElement("div");
  row.className = "row" + (isHome ? " is-home" : "");

  /* ---- sticky label ---- */
  const label = document.createElement("div");
  label.className = "row-label";

  // Line 1: city + offset/abbreviation chip on the left, row actions on the right.
  const top = document.createElement("div");
  top.className = "label-top";

  const idGroup = document.createElement("div");
  idGroup.className = "label-id";
  const city = document.createElement("span");
  city.className = "label-city";
  city.textContent = zone.label || cityFromTz(zone.tz);
  const offsetChip = document.createElement("span");
  offsetChip.className = "label-offset";
  // Named abbreviation (EDT, CET, JST) when the zone has one, else the GMT
  // offset (GMT+9). Both let you place the zone at a glance.
  const abbrNow = zoneAbbr(zone.tz, now);
  offsetChip.textContent = isNamedAbbr(abbrNow) ? abbrNow : gmtLabel(zone.tz, now);
  idGroup.appendChild(city);
  idGroup.appendChild(offsetChip);

  const actions = document.createElement("div");
  actions.className = "label-actions";
  if (!isHome) {
    const homeBtn = document.createElement("button");
    homeBtn.type = "button";
    homeBtn.className = "mini-btn icon-btn t-home-btn";
    homeBtn.dataset.action = "make-home";
    homeBtn.dataset.id = String(zone.id);
    homeBtn.title = "Use as home / anchor day";
    homeBtn.setAttribute("aria-label", "Use as home");
    actions.appendChild(homeBtn);
  }
  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "mini-btn danger t-remove-btn";
  removeBtn.dataset.action = "remove";
  removeBtn.dataset.id = String(zone.id);
  removeBtn.title = "Remove";
  removeBtn.setAttribute("aria-label", "Remove");
  actions.appendChild(removeBtn);

  top.appendChild(idGroup);
  top.appendChild(actions);

  // Line 2: current time (bold) + weekday + country, muted.
  const sub = document.createElement("div");
  sub.className = "label-sub";
  const nowParts = zoneParts(zone.tz, now);
  const timeNow = document.createElement("b");
  timeNow.textContent = cellMain(nowParts, fmt);
  sub.appendChild(timeNow);
  if (fmt === "both") {
    sub.appendChild(document.createTextNode(" " + format12(nowParts.hour, nowParts.minute)));
  }
  const country = countryFromTz(zone.tz) || zone.tz;
  const middot = "\u00b7";
  sub.appendChild(document.createTextNode(" " + nowParts.weekday + " " + middot + " " + country));

  label.appendChild(top);
  label.appendChild(sub);

  /* ---- hours strip ---- */
  const hours = document.createElement("div");
  hours.className = "row-hours";

  for (let i = 0; i < timeline.length; i++) {
    hours.appendChild(renderCell(zone, timeline[i], i, fmt, currentColumn));
  }

  row.appendChild(label);
  row.appendChild(hours);
  return row;
}

function cellMain(parts, fmt) {
  if (fmt === "12") return format12(parts.hour, parts.minute);
  // '24' and 'both' use the 24h value as the primary line
  return format24(parts.hour, parts.minute);
}

function renderCell(zone, instant, columnIndex, fmt, currentColumn) {
  const parts = zoneParts(zone.tz, instant);

  const cell = document.createElement("div");
  cell.className = "cell " + dayPartClass(parts.hour) + (fmt === "both" ? " fmt-both" : "");
  cell.dataset.col = String(columnIndex);

  if (columnIndex === currentColumn) cell.classList.add("is-now");
  if (state.selectedCol === columnIndex) cell.classList.add("is-selected");

  const isDayStart = parts.hour === 0 || columnIndex === 0;
  if (isDayStart) {
    cell.classList.add("is-daystart");
    const badge = document.createElement("span");
    badge.className = "cell-daybadge";
    badge.textContent = parts.month + " " + parts.dayOfMonth;
    cell.appendChild(badge);
  }

  const main = document.createElement("span");
  main.className = "cell-h24";
  main.textContent = cellMain(parts, fmt);
  cell.appendChild(main);

  if (fmt === "both") {
    const sub = document.createElement("span");
    sub.className = "cell-h12";
    sub.textContent = format12(parts.hour, parts.minute);
    cell.appendChild(sub);
  }

  return cell;
}

function updateFormatButtons() {
  for (const btn of document.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("is-active", btn.dataset.format === state.format);
  }
}

/* ---- mutations ------------------------------------------------------------ */

function hasZone(tz, label) {
  return state.zones.some((z) => placeKey(z.tz, z.label) === placeKey(tz, label));
}

function addZone(tz, label) {
  const labelValue = label || null;
  if (hasZone(tz, labelValue)) {
    flashZone(tz, labelValue);
    return false;
  }
  state.zones.push({ id: nextZoneId++, tz: tz, label: labelValue });
  if (state.homeId === null) state.homeId = state.zones[0].id;
  saveState();
  render();
  return true;
}

// Briefly pulse an already-present row so a duplicate add reads as "it's here".
function flashZone(tz, label) {
  const zone = state.zones.find((z) => placeKey(z.tz, z.label) === placeKey(tz, label));
  if (!zone) return;
  const rows = rowsEl.querySelectorAll(".row");
  const ordered = orderedZones();
  const index = ordered.findIndex((z) => z.id === zone.id);
  const row = rows[index];
  if (!row) return;
  row.classList.remove("is-flash");
  // force reflow so re-adding the class restarts the animation
  void row.offsetWidth;
  row.classList.add("is-flash");
}

function removeZone(id) {
  state.zones = state.zones.filter((z) => z.id !== id);
  if (state.homeId === id) {
    state.homeId = state.zones[0] ? state.zones[0].id : null;
    if (state.homeId) state.dateISO = todayISOInZone(homeTz());
  }
  saveState();
  render();
}

function makeHome(id) {
  // Move the chosen zone to the front and re-anchor the day.
  const zone = state.zones.find((z) => z.id === id);
  if (!zone) return;
  state.zones = [zone, ...state.zones.filter((z) => z.id !== id)];
  state.homeId = id;
  state.dateISO = todayISOInZone(homeTz());
  saveState();
  render();
}

function shiftDay(deltaDays) {
  const [year, month, day] = state.dateISO.split("-").map((n) => parseInt(n, 10));
  const base = new Date(Date.UTC(year, month - 1, day));
  base.setUTCDate(base.getUTCDate() + deltaDays);
  state.dateISO =
    base.getUTCFullYear() +
    "-" +
    pad2(base.getUTCMonth() + 1) +
    "-" +
    pad2(base.getUTCDate());
  render();
}

function jumpToday() {
  state.dateISO = todayISOInZone(homeTz());
  state.selectedCol = null;
  render();
}

// Jump to an explicit day (from the date picker). Expects "YYYY-MM-DD".
function setDate(dateISO) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return;
  state.dateISO = dateISO;
  render();
}

function setGlobalFormat(format) {
  state.format = format;
  saveState();
  render();
}

function selectColumn(columnIndex) {
  state.selectedCol = state.selectedCol === columnIndex ? null : columnIndex;
  render();
}

/* ---- search / suggestions ------------------------------------------------- */

const placeInput = document.getElementById("placeInput");
const suggestionsEl = document.getElementById("suggestions");
let activeSuggestion = -1;
let currentMatches = [];

function searchTimezones(query) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const wordStartsWith = (text) =>
    text.split(/[\s/_-]+/).some((word) => word.startsWith(normalized));

  const matches = [];
  for (const entry of SEARCH_INDEX) {
    if (hasZone(entry.tz, entry.label)) continue; // already on the board
    // Full haystack = city + country/aliases + id + abbreviations/offsets.
    if (entry.searchFull === undefined) {
      entry.searchFull = entry.search + tzSearchExtra(entry.tz);
    }
    const haystack = entry.searchFull;
    if (!haystack.includes(normalized)) continue;
    const city = entry.city.toLowerCase();
    const primaryCountry = countryFromTz(entry.tz).toLowerCase();
    // A whole-word match on the city, primary country, an alias, or an
    // abbreviation/offset should beat an incidental substring (e.g. "usa"
    // must not rank "Jerusalem" first).
    let rank = 4;
    if (city.startsWith(normalized)) rank = 0;
    else if (wordStartsWith(primaryCountry)) rank = 1;
    else if (wordStartsWith(haystack)) rank = 2;
    else if (city.includes(normalized)) rank = 3;
    matches.push({ entry, rank });
    if (matches.length > 600) break;
  }
  matches.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.entry.city.localeCompare(b.entry.city) ||
      a.entry.tz.localeCompare(b.entry.tz)
  );
  return matches.slice(0, 50).map((m) => m.entry);
}

function renderSuggestions(query) {
  currentMatches = searchTimezones(query);
  activeSuggestion = -1;
  if (!currentMatches.length) {
    suggestionsEl.hidden = true;
    suggestionsEl.innerHTML = "";
    return;
  }
  const now = new Date();
  suggestionsEl.innerHTML = "";
  currentMatches.forEach((entry, index) => {
    const tz = entry.tz;
    const item = document.createElement("li");
    item.className = "suggestion";
    item.dataset.index = String(index);

    const main = document.createElement("span");
    main.className = "s-main";
    const city = document.createElement("span");
    city.className = "s-city";
    city.textContent = entry.city;
    const sub = document.createElement("span");
    sub.className = "s-tz";
    // Show "Country - Region", plus the live abbreviation (PST, CET) when the
    // zone has a real one, so it is identifiable without the raw id.
    const country = countryFromTz(tz);
    const region = regionFromTz(tz);
    let subText = country && country !== region ? country + " - " + region : tz;
    const abbr = zoneAbbr(tz, now);
    if (isNamedAbbr(abbr)) subText += " - " + abbr;
    sub.textContent = subText;
    main.appendChild(city);
    main.appendChild(sub);

    const meta = document.createElement("span");
    meta.className = "s-meta";
    const off = document.createElement("span");
    off.className = "s-off";
    off.textContent = gmtLabel(tz, now);
    const clock = document.createElement("span");
    clock.className = "s-time";
    clock.textContent = zoneClock(tz, now);
    meta.appendChild(off);
    meta.appendChild(clock);

    item.appendChild(main);
    item.appendChild(meta);
    suggestionsEl.appendChild(item);
  });
  suggestionsEl.hidden = false;
}

function closeSuggestions() {
  suggestionsEl.hidden = true;
  suggestionsEl.innerHTML = "";
  activeSuggestion = -1;
  currentMatches = [];
}

function commitSuggestion(index) {
  const entry = currentMatches[index];
  if (!entry) return;
  addZone(entry.tz, entry.label);
  placeInput.value = "";
  closeSuggestions();
}

function highlightSuggestion(index) {
  const items = suggestionsEl.querySelectorAll(".suggestion");
  items.forEach((el, i) => el.classList.toggle("is-active", i === index));
  if (items[index]) items[index].scrollIntoView({ block: "nearest" });
}

/* ---- events --------------------------------------------------------------- */

placeInput.addEventListener("input", () => renderSuggestions(placeInput.value));

placeInput.addEventListener("keydown", (event) => {
  if (suggestionsEl.hidden) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    activeSuggestion = Math.min(activeSuggestion + 1, currentMatches.length - 1);
    highlightSuggestion(activeSuggestion);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    activeSuggestion = Math.max(activeSuggestion - 1, 0);
    highlightSuggestion(activeSuggestion);
  } else if (event.key === "Enter") {
    event.preventDefault();
    commitSuggestion(activeSuggestion >= 0 ? activeSuggestion : 0);
  } else if (event.key === "Escape") {
    closeSuggestions();
  }
});

suggestionsEl.addEventListener("mousedown", (event) => {
  // mousedown (not click) so it fires before the input blur closes the list
  const item = event.target.closest(".suggestion");
  if (item) {
    event.preventDefault();
    commitSuggestion(parseInt(item.dataset.index, 10));
  }
});

placeInput.addEventListener("blur", () => {
  // delay so a suggestion mousedown can win
  setTimeout(closeSuggestions, 120);
});

document.getElementById("prevDay").addEventListener("click", () => shiftDay(-1));
document.getElementById("nextDay").addEventListener("click", () => shiftDay(1));
document.getElementById("todayBtn").addEventListener("click", jumpToday);

// Date picker: clicking the label opens the native calendar; changing it jumps.
datePickerEl.addEventListener("change", () => setDate(datePickerEl.value));
datePickerEl.addEventListener("click", (event) => {
  if (typeof datePickerEl.showPicker !== "function") return;
  event.preventDefault();
  try {
    datePickerEl.showPicker();
  } catch (error) {
    /* showPicker requires a user gesture / may be unsupported; native click still opens it */
  }
});

shareBtnEl.addEventListener("click", copyShareLink);

clearAllEl.addEventListener("click", () => {
  state.zones = [];
  state.homeId = null;
  saveState();
  render();
});

for (const btn of document.querySelectorAll(".seg-btn")) {
  btn.addEventListener("click", () => setGlobalFormat(btn.dataset.format));
}

// row actions + column selection (event delegation)
rowsEl.addEventListener("click", (event) => {
  const actionBtn = event.target.closest("[data-action]");
  if (actionBtn) {
    const id = parseInt(actionBtn.dataset.id, 10);
    const action = actionBtn.dataset.action;
    if (action === "remove") removeZone(id);
    else if (action === "make-home") makeHome(id);
    return;
  }
  const cell = event.target.closest(".cell");
  if (cell) selectColumn(parseInt(cell.dataset.col, 10));
});

/* ---- live clock ----------------------------------------------------------- */

let lastMinute = -1;
function tick() {
  const minute = new Date().getMinutes();
  if (minute !== lastMinute) {
    lastMinute = minute;
    if (state.zones.length) render();
  }
}

/* ---- boot ----------------------------------------------------------------- */

loadState();
render();
setInterval(tick, 15000);

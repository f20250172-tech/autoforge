// @ts-check
/** Pure text formatting for the dashboard. Times are local, 24-hour, and never throw on missing values. */

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** @param {number} n */
const two = (n) => String(n).padStart(2, '0');
/** @param {unknown} ms @returns {ms is number} */
const isTime = (ms) => typeof ms === 'number' && Number.isFinite(ms) && !Number.isNaN(new Date(ms).getTime());
/** @param {number} n @param {string} one @param {string} [many] */
export const plural = (n, one, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/** @param {unknown} ms @returns {string} `14:05` */
export function formatClock(ms) {
  if (!isTime(ms)) return '–';
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** @param {unknown} ms @returns {string} `14:05:09` */
export function formatClockSeconds(ms) {
  return isTime(ms) ? `${formatClock(ms)}:${two(new Date(ms).getSeconds())}` : '–';
}

/** @param {number} a @param {number} b whether both times fall on the same local day */
function sameDay(a, b) {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/** @param {unknown} ms @param {number} [now] @returns {string} `today 14:05`, `12 Mar 14:05`, `12 Mar 2024 14:05` */
export function formatDateTime(ms, now = Date.now()) {
  if (!isTime(ms)) return '–';
  const d = new Date(ms);
  if (sameDay(ms, now)) return `today ${formatClock(ms)}`;
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : ` ${d.getFullYear()}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${year} ${formatClock(ms)}`;
}

/** For "until …" and "next run …". @param {unknown} ms @param {number} [now] @returns {string} `14:05`, `Mon 09:00`, `12 Mar 09:00` */
export function formatUntil(ms, now = Date.now()) {
  if (!isTime(ms)) return '–';
  if (sameDay(ms, now)) return formatClock(ms);
  const near = ms > now && ms - now < 6 * 86_400_000;
  return near ? `${DAYS[new Date(ms).getDay()]} ${formatClock(ms)}` : formatDateTime(ms, now);
}

/** @param {unknown} ms @param {number} [now] @returns {string} `just now`, `5 min ago`, `3 h ago`, `2 days ago`, then a date */
export function timeAgo(ms, now = Date.now()) {
  if (!isTime(ms)) return '–';
  const s = Math.round((now - ms) / 1000);
  if (s < 0) return formatDateTime(ms, now);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86_400) return plural(Math.round(s / 86_400), 'day') + ' ago';
  return formatDateTime(ms, now);
}

/** @param {unknown} ms @returns {string} `0.4 s`, `12 s`, `3 min 5 s`, `2 h 10 min` */
export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '–';
  if (ms < 9_950) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
  const minutes = Math.round(s / 60);
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** @param {unknown} n @returns {string} `12,345` */
export function formatNumber(n) {
  return typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US') : '0';
}

/** @param {unknown} n @returns {string} `950`, `12.3k`, `1.2M` */
export function formatCompact(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '0';
  if (Math.abs(n) < 1000) return String(Math.round(n));
  if (Math.abs(n) < 999_950) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

/** @param {unknown} n bytes @returns {string} */
export function formatBytes(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return '–';
  if (n < 1024) return `${n} B`;
  return n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** @param {unknown} text @param {number} max @returns {string} one line, cut at a word when possible */
export function shorten(text, max) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** @param {string} key e.g. `gate:spec`, `gen:src/a.js`, `project_health` @returns {string} */
export function humanize(key) {
  const text = String(key ?? '').replace(/[_-]+/g, ' ').trim();
  return text === '' ? '' : text[0].toUpperCase() + text.slice(1);
}

/** @param {{ days?: unknown, start?: unknown, end?: unknown }} w a ProductionWindow @returns {string} `Mon–Fri 09:00–17:00` */
export function describeWindow(w) {
  const days = Array.isArray(w?.days) ? [...new Set(w.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [];
  const time = `${w?.start ?? '?'}–${w?.end ?? '?'}`;
  return `${describeDays(/** @type {number[]} */ (days))} ${time}`;
}

/** @param {number[]} days 0 = Sunday … 6 = Saturday @returns {string} */
export function describeDays(days) {
  // Weeks are read from Monday.
  const order = [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d));
  if (order.length === 7) return 'Every day';
  if (order.length === 0) return 'No days';
  const position = order.map((d) => (d + 6) % 7);
  const consecutive = position.every((p, i) => i === 0 || p === position[i - 1] + 1);
  if (consecutive && order.length > 2) return `${DAYS[order[0]]}–${DAYS[order[order.length - 1]]}`;
  return order.map((d) => DAYS[d]).join(', ');
}

/**
 * Split a search snippet from the research base, which marks matches as `[match]`, into plain and marked parts.
 * Brackets that are part of the text itself (they contain nothing that was searched for) stay as they are.
 * @param {unknown} snippet @param {unknown} query
 * @returns {Array<{ text: string, match: boolean }>}
 */
export function highlightParts(snippet, query) {
  const terms = String(query ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  /** @param {string} word */
  const wasSearched = (word) => {
    const w = word.toLowerCase();
    // The index stems words, so "builds" also matches "building".
    return terms.some((t) => w === t || (t.length >= 3 && w.length >= 3 && w.slice(0, 3) === t.slice(0, 3)));
  };
  /** @type {Array<{ text: string, match: boolean }>} */
  const out = [];
  /** @param {string} text @param {boolean} match */
  const add = (text, match) => {
    if (text === '') return;
    const last = out[out.length - 1];
    if (last && last.match === match) last.text += text;
    else out.push({ text, match });
  };
  for (const piece of String(snippet ?? '').split(/(\[[^[\]]{1,200}\])/)) {
    const inner = /^\[([^[\]]+)\]$/.exec(piece)?.[1];
    if (inner !== undefined && (inner.match(/[\p{L}\p{N}]+/gu) ?? []).some(wasSearched)) add(inner, true);
    else add(piece, false);
  }
  return out;
}

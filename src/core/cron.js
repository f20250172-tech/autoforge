// @ts-check
/**
 * Cron expressions and production windows, evaluated in the machine's local time zone.
 *
 * Calendar arithmetic is done on plain year/month/day numbers, which have no time zone; only the final step maps a
 * local wall-clock time to an instant. That is what makes daylight-saving changes safe:
 *  - a wall-clock time skipped by spring-forward has no instant;
 *  - a wall-clock time repeated by fall-back maps to its first instant (guaranteed by ECMAScript's Date).
 */
import { ValidationError } from './errors.js';

/** @typedef {import('../types.js').ProductionWindow} ProductionWindow */
/** @typedef {{ year: number, month: number, day: number }} CalendarDay month is 1–12 */
/** @typedef {{ start: number, end: number }} Span epoch ms, end exclusive */

/**
 * Normalised cron expression: sorted unique values per field.
 * @typedef {object} CronSchedule
 * @property {string} expr the expression with single spaces
 * @property {number[]} minutes 0–59
 * @property {number[]} hours 0–23
 * @property {number[]} daysOfMonth 1–31
 * @property {number[]} months 1–12
 * @property {number[]} daysOfWeek 0–6, 0 = Sunday
 * @property {boolean} matchEitherDay both day fields are restricted (contain no `*`): a day matches when either
 *   field matches; otherwise both must match
 */

/** @typedef {{ label: string, min: number, max: number, names?: string[], nameBase?: number }} FieldSpec */

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** @type {FieldSpec} */
const MINUTE = { label: 'minute', min: 0, max: 59 };
/** @type {FieldSpec} */
const HOUR = { label: 'hour', min: 0, max: 23 };
/** @type {FieldSpec} */
const DAY_OF_MONTH = { label: 'day-of-month', min: 1, max: 31 };
/** @type {FieldSpec} */
const MONTH = { label: 'month', min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 };
/** 7 is accepted as Sunday and normalised to 0. @type {FieldSpec} */
const DAY_OF_WEEK = { label: 'day-of-week', min: 0, max: 7, names: DAY_NAMES, nameBase: 0 };

const SEARCH_YEARS = 5;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Two weeks plus slack: one occurrence of a weekly window can vanish in a daylight-saving gap. */
const WINDOW_LOOKAHEAD_DAYS = 16;

/**
 * Parse `minute hour day-of-month month day-of-week`.
 * @param {string} expr
 * @returns {CronSchedule}
 * @throws {ValidationError}
 */
export function parseCron(expr) {
  if (typeof expr !== 'string') throw new ValidationError(`Invalid cron expression: expected text, got ${typeof expr}`);
  const fields = expr.trim().split(/\s+/).filter(Boolean);
  if (fields.length !== 5) {
    const hint = fields.length === 6 ? ' (seconds are not supported)' : '';
    throw new ValidationError(
      `Invalid cron expression "${expr}": expected 5 fields (minute hour day-of-month month day-of-week), ` +
        `got ${fields.length}${hint}`,
    );
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  return {
    expr: fields.join(' '),
    minutes: parseField(minute, MINUTE, expr),
    hours: parseField(hour, HOUR, expr),
    daysOfMonth: parseField(dayOfMonth, DAY_OF_MONTH, expr),
    months: parseField(month, MONTH, expr),
    daysOfWeek: parseField(dayOfWeek, DAY_OF_WEEK, expr),
    matchEitherDay: !dayOfMonth.includes('*') && !dayOfWeek.includes('*'),
  };
}

/**
 * First matching minute strictly after `afterMs`, in local time. Times skipped by a spring-forward change do not
 * fire that day; times repeated by a fall-back change fire once, at their first occurrence.
 * @param {string} expr
 * @param {number} afterMs
 * @returns {number} epoch ms
 * @throws {ValidationError} for an invalid expression, or one that matches nothing in the next 5 years
 */
export function nextCronTime(expr, afterMs) {
  const schedule = parseCron(expr);
  const after = toLocalDate(afterMs);
  const today = calendarDay(after);
  const lastYear = today.year + SEARCH_YEARS;

  let day = today;
  while (day.year <= lastYear) {
    if (!schedule.months.includes(day.month)) {
      day = firstOfNextMonth(day);
      continue;
    }
    if (matchesDay(schedule, day)) {
      // Earlier hours of the current day are over: local times map to instants in order.
      const firstHour = day === today ? after.getHours() : 0;
      const found = firstTimeOfDay(schedule, day, firstHour, afterMs);
      if (found !== null) return found;
    }
    day = addDays(day, 1);
  }
  throw new ValidationError(
    `Cron expression "${schedule.expr}" does not match any time in the next ${SEARCH_YEARS} years; ` +
      'check the day-of-month and month fields',
  );
}

/**
 * Whether `ms` lies inside any window (start inclusive, end exclusive). False when there are no windows.
 * @param {ProductionWindow[]} windows
 * @param {number} ms
 * @returns {boolean}
 * @throws {ValidationError} for a malformed window
 */
export function isWithinWindows(windows, ms) {
  return currentWindowEnd(windows, ms) !== null;
}

/**
 * Start of the next window after `ms`. While inside a window this is the start of the one after it; windows that
 * overlap or touch count as one.
 * @param {ProductionWindow[]} windows
 * @param {number} ms
 * @returns {number | null} null when there is no later start: no windows, or windows that cover the whole week
 * @throws {ValidationError} for a malformed window
 */
export function nextWindowStart(windows, ms) {
  return mergedSpans(windows, ms).find((span) => span.start > ms)?.start ?? null;
}

/**
 * End of the window containing `ms`, following windows that overlap or touch it. Windows that cover the whole
 * week never end; then a time at least two weeks ahead is returned.
 * @param {ProductionWindow[]} windows
 * @param {number} ms
 * @returns {number | null} null when `ms` is not inside a window
 * @throws {ValidationError} for a malformed window
 */
export function currentWindowEnd(windows, ms) {
  return mergedSpans(windows, ms).find((span) => span.start <= ms && ms < span.end)?.end ?? null;
}

/* ── cron fields ───────────────────────────────────────────────────────────────────────────── */

/** @param {string} text @param {FieldSpec} spec @param {string} expr @returns {number[]} */
function parseField(text, spec, expr) {
  /** @param {string} problem @returns {never} */
  const fail = (problem) => {
    throw new ValidationError(`Invalid cron expression "${expr}": ${spec.label} field "${text}": ${problem}`);
  };
  /** @type {Set<number>} */
  const values = new Set();
  for (const item of text.split(',')) {
    if (item === '') fail('empty list entry');
    const [range, stepText, ...rest] = item.split('/');
    if (rest.length > 0) fail(`"${item}" has more than one "/"`);
    const step = stepText === undefined ? 1 : parseStep(stepText, spec, fail);
    const [from, to] = parseRange(range, stepText !== undefined, spec, fail);
    for (let value = from; value <= to; value += step) values.add(spec === DAY_OF_WEEK ? value % 7 : value);
  }
  return [...values].sort((a, b) => a - b);
}

/** @param {string} text @param {FieldSpec} spec @param {(problem: string) => never} fail */
function parseStep(text, spec, fail) {
  const step = /^\d{1,3}$/.test(text) ? Number(text) : 0;
  if (step < 1) fail(`the step "${text}" must be a whole number of at least 1`);
  // "*/90" looks like "every 90 minutes" but would fire hourly; refuse rather than surprise.
  const size = highest(spec) - spec.min + 1;
  if (step > size) fail(`the step ${step} is larger than the field allows (at most ${size})`);
  return step;
}

/**
 * @param {string} text the part before "/"
 * @param {boolean} hasStep
 * @param {FieldSpec} spec
 * @param {(problem: string) => never} fail
 * @returns {[number, number]}
 */
function parseRange(text, hasStep, spec, fail) {
  if (text === '*') return [spec.min, highest(spec)];
  const bounds = text.split('-');
  if (bounds.length > 2) fail(`"${text}" is not a valid range`);
  let from = parseValue(bounds[0], spec, fail);
  if (bounds.length === 1) {
    if (!hasStep) return [from, from];
    return [spec === DAY_OF_WEEK ? from % 7 : from, highest(spec)];
  }
  let to = parseValue(bounds[1], spec, fail);
  if (spec === DAY_OF_WEEK) {
    // Sunday is both 0 and 7: read it as whichever end makes "sat-sun" and "7-2" run forwards.
    if (to === 0 && from > 0) to = 7;
    if (from === 7 && to < 7) from = 0;
  }
  if (from > to) fail(`the range "${text}" runs backwards; write it as two ranges separated by a comma`);
  return [from, to];
}

/** @param {string} text @param {FieldSpec} spec @param {(problem: string) => never} fail */
function parseValue(text, spec, fail) {
  const nameIndex = spec.names?.indexOf(text.toLowerCase()) ?? -1;
  if (nameIndex >= 0) return nameIndex + (spec.nameBase ?? 0);
  const names = spec.names ? ` or a name ${spec.names[0]}–${spec.names[spec.names.length - 1]}` : '';
  const expected = `a number from ${spec.min} to ${spec.max}${names}`;
  if (text === '') fail(`a value is missing; expected ${expected}`);
  if (!/^\d+$/.test(text)) fail(`"${text}" is not ${expected}`);
  const value = Number(text);
  if (value < spec.min || value > spec.max) fail(`${text} is out of range; expected ${expected}`);
  return value;
}

/** Largest distinct value of a field: 7 repeats Sunday. @param {FieldSpec} spec */
function highest(spec) {
  return spec === DAY_OF_WEEK ? 6 : spec.max;
}

/** @param {CronSchedule} schedule @param {CalendarDay} day */
function matchesDay(schedule, day) {
  const byMonthDay = schedule.daysOfMonth.includes(day.day);
  const byWeekday = schedule.daysOfWeek.includes(weekday(day));
  return schedule.matchEitherDay ? byMonthDay || byWeekday : byMonthDay && byWeekday;
}

/** @param {CronSchedule} schedule @param {CalendarDay} day @param {number} firstHour @param {number} afterMs */
function firstTimeOfDay(schedule, day, firstHour, afterMs) {
  for (const hour of schedule.hours) {
    if (hour < firstHour) continue;
    for (const minute of schedule.minutes) {
      const at = exactInstant(day, hour, minute);
      if (at !== null && at > afterMs) return at;
    }
  }
  return null;
}

/* ── production windows ────────────────────────────────────────────────────────────────────── */

/**
 * Window occurrences around `ms`, merged where they overlap or touch, in time order.
 * @param {ProductionWindow[]} windows
 * @param {number} ms
 * @returns {Span[]}
 */
function mergedSpans(windows, ms) {
  if (!Array.isArray(windows)) throw new ValidationError('Production windows must be a list');
  const parsed = windows.map(parseWindow);
  const today = calendarDay(toLocalDate(ms));
  /** @type {Span[]} */
  const spans = [];
  // Two days back: yesterday's window may still be open, even when a zone change removed a calendar day.
  for (let offset = -2; offset <= WINDOW_LOOKAHEAD_DAYS; offset++) {
    const day = addDays(today, offset);
    for (const { days, start, end } of parsed) {
      if (!days.has(weekday(day))) continue;
      const span = {
        start: firstInstantFrom(day, start),
        end: firstInstantFrom(end <= start ? addDays(day, 1) : day, end),
      };
      if (span.end > span.start) spans.push(span); // empty when it lies entirely in a skipped hour
    }
  }
  spans.sort((a, b) => a.start - b.start);
  /** @type {Span[]} */
  const merged = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push(span);
  }
  return merged;
}

/** @param {ProductionWindow} window @param {number} index */
function parseWindow(window, index) {
  const what = `production window ${index + 1}`;
  if (typeof window !== 'object' || window === null) throw new ValidationError(`Invalid ${what}: expected an object`);
  const { days } = window;
  if (!Array.isArray(days) || !days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) {
    throw new ValidationError(`Invalid ${what}: "days" must be a list of numbers from 0 (Sunday) to 6 (Saturday)`);
  }
  const start = parseTime(window.start, what, 'start');
  const end = parseTime(window.end, what, 'end');
  return { days: new Set(days), start, end };
}

/** @param {unknown} text @param {string} what @param {string} field @returns {number} minutes since midnight */
function parseTime(text, what, field) {
  const match = typeof text === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text) : null;
  if (!match) {
    const found = typeof text === 'string' ? `"${text}"` : typeof text;
    throw new ValidationError(
      `Invalid ${what}: "${field}" must be a time from 00:00 to 23:59 written as HH:MM, got ${found}`,
    );
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/* ── calendar and local time ───────────────────────────────────────────────────────────────── */

/** @param {number} ms */
function toLocalDate(ms) {
  const date = new Date(typeof ms === 'number' ? ms : NaN);
  if (Number.isNaN(date.getTime())) {
    const found = typeof ms === 'number' ? String(ms) : typeof ms;
    throw new ValidationError(`Invalid time: expected epoch milliseconds, got ${found}`);
  }
  return date;
}

/** @param {Date} date @returns {CalendarDay} the local calendar day */
function calendarDay(date) {
  return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
}

/** @param {CalendarDay} day @param {number} count @returns {CalendarDay} */
function addDays(day, count) {
  // UTC has no daylight saving, so it is safe for pure calendar arithmetic.
  const date = new Date(Date.UTC(day.year, day.month - 1, day.day + count));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

/** @param {CalendarDay} day @returns {CalendarDay} */
function firstOfNextMonth({ year, month }) {
  return month === 12 ? { year: year + 1, month: 1, day: 1 } : { year, month: month + 1, day: 1 };
}

/** @param {CalendarDay} day @returns {number} 0 = Sunday */
function weekday(day) {
  return new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
}

/** Local wall-clock reading of an instant, as a number that sorts chronologically. @param {number} ms */
function wallClock(ms) {
  const date = new Date(ms);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes());
}

/** @param {CalendarDay} day @param {number} hour @param {number} minute @returns {number | null} null if skipped */
function exactInstant(day, hour, minute) {
  const at = new Date(day.year, day.month - 1, day.day, hour, minute).getTime();
  return wallClock(at) === Date.UTC(day.year, day.month - 1, day.day, hour, minute) ? at : null;
}

/**
 * First instant at which the local clock shows `minutes` past midnight, or later if that time is skipped.
 * @param {CalendarDay} day
 * @param {number} minutes
 */
function firstInstantFrom(day, minutes) {
  const exact = exactInstant(day, 0, minutes);
  if (exact !== null) return exact;
  // Date moves a skipped time past the gap by the length of the gap; search back for the moment the gap ends.
  const wanted = Date.UTC(day.year, day.month - 1, day.day, 0, minutes);
  let after = new Date(day.year, day.month - 1, day.day, 0, minutes).getTime();
  let before = after - 2 * DAY_MS;
  while (after - before > MINUTE_MS) {
    const middle = before + Math.floor((after - before) / (2 * MINUTE_MS)) * MINUTE_MS;
    if (wallClock(middle) >= wanted) after = middle;
    else before = middle;
  }
  return after;
}

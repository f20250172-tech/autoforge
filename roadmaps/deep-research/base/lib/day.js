// @ts-check
/**
 * The day in a text, as pages and sources write it. A wrong day is worse than none: what can be read in two ways, what
 * lies in the future and what is older than the web gives "".
 */

const HOUR = 3_600_000;
/** What was made while the page was sent to us is the time of that, and says nothing about the page. */
const JUST_NOW = 2 * 60_000;
const FIRST_YEAR = 1990;
const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november',
  'december',
];
/** @param {string} word "Sept" @returns {number} 9, or 0 when it is no month in English */
const monthOf = (word) => MONTHS.findIndex((name) => name.startsWith(word.toLowerCase())) + 1;

/** Year, month and day, or null when they can be read in two ways. @typedef {Array<string | number> | null} Parts */
/** @type {[RegExp, (found: RegExpExecArray) => Parts][]} */
const FORMS = [
  // 2024-05-17T08:30:00+02:00, 2024/5/17, "Updated: 2024-05-17"
  [/^\D{0,40}(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/, ([, year, , month, day]) => [year, month, day]],
  // 20240517, 20240517T083000, 20240517083000
  [/^(\d{4})(\d\d)(\d\d)(?=T|\s|$|(?:\d{4}|\d{6})$)/i, ([, year, month, day]) => [year, month, day]],
  // Fri, 17 May 2024 08:30:00 GMT, 17-May-2024
  [/^\D{0,40}?(\d{1,2})(?:st|nd|rd|th|\.)?[\s-]+([a-z]{3,9})\.?,?[\s-]+(\d{4})(?!\d)/i,
    ([, day, month, year]) => [year, monthOf(month), day]],
  // May 17, 2024 and Fri May 17 08:30:00 UTC 2024
  [new RegExp(String.raw`^(?:[a-z]{3,9}\.?,?\s+)?([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+`
    + String.raw`(?:[\d:]{5,8}\s+(?:[A-Z]{3,5}\s+)?)?(\d{4})(?!\d)`, 'i'),
    ([, month, day, year]) => [year, monthOf(month), day]],
  // 17.05.2024
  [/^\D{0,40}(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/, ([, day, month, year]) => [year, month, day]],
  // 17/05/2024 is clear, 05/06/2024 is not: half of the world puts the month first
  [/^\D{0,40}(\d{1,2})([-/])(\d{1,2})\2(\d{4})(?!\d)/, ([, one, , two, year]) => {
    if (Number(one) > 12 || one === two) return [year, two, one];
    return Number(two) > 12 ? [year, one, two] : null;
  }],
  // 2024-05, 2024
  [/^(\d{4})(?:[-/](\d{1,2}))?$/, ([, year, month]) => (month ? [year, month] : [year])],
];

/** @param {string} text @param {number} now @returns {boolean} an instant of the last moments */
function isJustNow(text, now) {
  const instant = /\d:\d\d.*(?:Z|GMT|UTC|[+-]\d\d:?\d\d)\)?$/i.test(text) ? now - Date.parse(text) : NaN;
  return instant > -JUST_NOW && instant < JUST_NOW;
}

/**
 * @param {unknown} value what stands in a page or an answer; what is no text gives ""
 * @param {number} [now] for tests
 * @returns {string} "YYYY-MM-DD" as it is written there, so in the time zone of the page; "YYYY-MM" or "YYYY" when no
 *   more is known; "" when there is no day in it, when it is in the future, or before 1990
 */
export function dayOf(value, now = Date.now()) {
  const text = typeof value === 'string' ? value.slice(0, 200).trim() : '';
  for (const [pattern, partsOf] of FORMS) {
    const found = pattern.exec(text);
    if (!found) continue;
    const day = (partsOf(found) ?? []).map((part) => String(part).padStart(2, '0')).join('-');
    const whole = `${day}-01-01`.slice(0, 10);
    const time = Date.parse(`${whole}T00:00:00Z`);
    // Date.parse takes "2024-02-31" for a day in March.
    if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== whole) return '';
    // Where the day begins first it is 14 hours later than in the time zone of the clock.
    if (Number(day.slice(0, 4)) < FIRST_YEAR || time > now + 14 * HOUR || isJustNow(text, now)) return '';
    return day;
  }
  return '';
}

/**
 * @param {unknown} url of a page
 * @param {number} [now] for tests
 * @returns {string} the day in its path: "2024-05-17" for /2024/05/17/tides, /2024-05-17-tides, /20240517/tides and
 *   /2024/may/17/tides; "2024-05" for /2024/05/tides; "" when there is none
 */
export function dayInAddress(url, now = Date.now()) {
  const path = typeof url === 'string' && URL.canParse(url) ? new URL(url).pathname : '';
  // "/2023/10/3-questions" is a page of October with a "3" in its title.
  const [, year, month, day] = /\/(\d{4})\/(\d\d?|[a-z]{3,9})\/(\d\d?)(?:\/|$)/i.exec(path)
    ?? /[/_-](\d{4})[_-](\d\d)[_-](\d\d)(?!\d)/.exec(path)
    ?? /[/_-](\d{4})(\d\d)(\d\d)(?=[/_.-]|$)/.exec(path)
    ?? /\/(\d{4})\/(\d\d)\/[^/]/.exec(path) ?? [];
  if (!year) return '';
  const number = /^\d/.test(month) ? month : monthOf(month);
  return dayOf([year, number, ...(day ? [day] : [])].join('-'), now);
}

/**
 * @param {unknown[]} values each is read by dayOf; those without a day do not count
 * @param {number} [now] for tests
 * @returns {string} the day of all that have one, when it is one and the same; "" when they differ, or none has any
 */
export function onlyDay(values, now = Date.now()) {
  const days = new Set(values.map((value) => dayOf(value, now)).filter(Boolean));
  return days.size === 1 ? [...days][0] : '';
}

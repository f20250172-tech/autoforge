// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import {
  currentWindowEnd, isWithinWindows, nextCronTime, nextWindowStart, parseCron,
} from '../../../src/core/cron.js';

const MODULE_URL = new URL('../../../src/core/cron.js', import.meta.url).href;

/**
 * Run `body(cron, args)` in a child process whose local time zone is `zone` and return its JSON result.
 * `body` is serialised, so it must not use anything from this file.
 * @param {string} zone
 * @param {(cron: any, args: any) => unknown} body
 * @param {unknown} [args]
 * @returns {any}
 */
function inZone(zone, body, args = null) {
  const script = `
    const cron = await import(${JSON.stringify(MODULE_URL)});
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const result = (${body})(cron, ${JSON.stringify(args)});
    process.stdout.write(JSON.stringify({ zone, result }));`;
  const env = { ...process.env, TZ: zone };
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env, encoding: 'utf8', timeout: 60_000,
  });
  const { zone: actual, result } = JSON.parse(output);
  assert.equal(canonical(actual), canonical(zone), 'the child really runs in the requested zone');
  return result;
}

/** Zones have aliases (Asia/Calcutta, Etc/UTC). @param {string} zone */
const canonical = (zone) => Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;

/**
 * Consecutive fire times as ISO strings.
 * @param {string} zone
 * @param {string} expr
 * @param {string} after
 * @param {number} count
 */
const fires = (zone, expr, after, count) =>
  inZone(zone, (cron, args) => {
    const out = [];
    let at = Date.parse(args.after);
    for (let i = 0; i < args.count; i++) {
      at = cron.nextCronTime(args.expr, at);
      out.push(new Date(at).toISOString().replace(':00.000Z', 'Z'));
    }
    return out;
  }, { expr, after, count });

/**
 * [within, currentWindowEnd, nextWindowStart] at each instant.
 * @param {string} zone
 * @param {unknown} windows
 * @param {string[]} times
 */
const windowInfo = (zone, windows, times) =>
  inZone(zone, (cron, args) => {
    const iso = (/** @type {number | null} */ ms) =>
      ms === null ? null : new Date(ms).toISOString().replace(':00.000Z', 'Z');
    return args.times.map((/** @type {string} */ time) => {
      const ms = Date.parse(time);
      return [
        cron.isWithinWindows(args.windows, ms),
        iso(cron.currentWindowEnd(args.windows, ms)),
        iso(cron.nextWindowStart(args.windows, ms)),
      ];
    });
  }, { windows, times });

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

test('parseCron: every form of field', () => {
  const every = parseCron(' *  * * *\t* ');
  assert.equal(every.expr, '* * * * *');
  assert.deepEqual([every.minutes.length, every.hours.length, every.daysOfMonth.length], [60, 24, 31]);
  assert.deepEqual(every.months, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(every.daysOfWeek, ALL_DAYS);
  assert.equal(every.matchEitherDay, false);

  const mixed = parseCron('5,1-3,1,50/4 */8 10-20/5 JAN,mar-May Mon-fri');
  assert.deepEqual(mixed.minutes, [1, 2, 3, 5, 50, 54, 58]);
  assert.deepEqual(mixed.hours, [0, 8, 16]);
  assert.deepEqual(mixed.daysOfMonth, [10, 15, 20]);
  assert.deepEqual(mixed.months, [1, 3, 4, 5]);
  assert.deepEqual(mixed.daysOfWeek, [1, 2, 3, 4, 5]);
  assert.equal(mixed.matchEitherDay, true);
  assert.equal(parseCron('0 0 */2 * 1').matchEitherDay, false);
});

test('parseCron: Sunday is 0, 7 and sun', () => {
  /** @type {Array<[string, number[]]>} */
  const cases = [
    ['0', [0]], ['7', [0]], ['SUN', [0]], ['0,7', [0]], ['5-7', [0, 5, 6]], ['sat-sun', [0, 6]], ['sun-tue', [0, 1, 2]],
    ['7-2', [0, 1, 2]], ['0-7', ALL_DAYS], ['*/2', [0, 2, 4, 6]], ['1/2', [1, 3, 5]], ['7/3', [0, 3, 6]],
  ];
  for (const [field, expected] of cases) assert.deepEqual(parseCron(`0 0 * * ${field}`).daysOfWeek, expected, field);
});

test('parseCron: invalid expressions throw precise messages', () => {
  /** @type {Array<[any, RegExp]>} */
  const cases = [
    ['', /expected 5 fields .* got 0/], ['* * * *', /got 4/], ['0 * * * * *', /got 6 \(seconds are not supported\)/],
    ['@daily', /got 1/], [null, /expected text, got object/], [5, /got number/],
    ['60 * * * *', /minute field "60": 60 is out of range; expected a number from 0 to 59/],
    ['* 24 * * *', /hour field/], ['* * 0 * *', /day-of-month field/], ['* * 32 * *', /out of range/],
    ['* * * 13 *', /month field .* or a name jan–dec/], ['* * * * 8', /day-of-week field/],
    ['* * * * mond', /"mond" is not/],
    ['* * mon * *', /day-of-month/], ['5-1 * * * *', /runs backwards/], ['* * * * fri-mon', /runs backwards/],
    ['*/0 * * * *', /step "0"/], ['*/x * * * *', /step "x"/], ['*/ * * * *', /step ""/],
    ['*/90 * * * *', /step 90 is larger/],
    ['1/2/3 * * * *', /more than one "\/"/], ['1,,2 * * * *', /empty list entry/],
    ['1-2-3 * * * *', /not a valid range/],
    ['-5 * * * *', /a value is missing/], ['1- * * * *', /a value is missing/], ['1.5 * * * *', /"1.5" is not/],
    ['*-5 * * * *', /"\*" is not/], ['1e1 * * * *', /is not/], ['٣ * * * *', /is not/],
  ];
  for (const [expr, message] of cases) {
    assert.throws(() => parseCron(expr), { name: 'ValidationError', message }, String(expr));
  }
});

test('nextCronTime: is strictly after and minute-aligned', () => {
  assert.deepEqual(fires('UTC', '*/15 * * * *', '2025-01-01T10:00:00Z', 3), [
    '2025-01-01T10:15Z', '2025-01-01T10:30Z', '2025-01-01T10:45Z',
  ]);
  assert.deepEqual(fires('UTC', '0 10 * * *', '2025-01-01T09:59:59.999Z', 1), ['2025-01-01T10:00Z']);
  assert.deepEqual(fires('UTC', '0 10 * * *', '2025-01-01T10:00:00.001Z', 1), ['2025-01-02T10:00Z']);
  assert.deepEqual(fires('UTC', '* * * * *', '2024-12-31T23:59:30Z', 1), ['2025-01-01T00:00Z']);
});

test('nextCronTime: day-of-month and day-of-week rules', () => {
  // 13 June 2025 is a Friday.
  assert.deepEqual(fires('UTC', '0 0 13 * fri', '2025-06-01T00:00:00Z', 3), [
    '2025-06-06T00:00Z', '2025-06-13T00:00Z', '2025-06-20T00:00Z',
  ]);
  assert.deepEqual(fires('UTC', '0 0 * * 7', '2025-06-01T00:00:00Z', 1), ['2025-06-08T00:00Z']);
  assert.deepEqual(fires('UTC', '0 0 31 * *', '2025-01-31T00:00:00Z', 2), ['2025-03-31T00:00Z', '2025-05-31T00:00Z']);
  assert.deepEqual(fires('UTC', '0 0 */10 * mon', '2025-06-01T00:00:00Z', 1), ['2025-07-21T00:00Z']);
});

test('nextCronTime: leap days, and expressions that never match', () => {
  assert.deepEqual(fires('UTC', '0 0 29 2 *', '2024-02-29T00:00:00Z', 1), ['2028-02-29T00:00Z']);
  for (const expr of ['0 0 30 2 *', '0 0 31 4,6,9,11 *']) {
    assert.throws(
      () => nextCronTime(expr, Date.UTC(2025, 0, 1)),
      { name: 'ValidationError', message: /does not match any/ },
    );
  }
  // With both day fields restricted, the weekday alone is enough.
  assert.ok(nextCronTime('0 0 30 2 mon', Date.UTC(2025, 0, 1)) > 0);
});

test('nextCronTime: rejects invalid times and expressions', () => {
  for (const bad of [NaN, Infinity, 9e15, undefined, null, '5']) {
    assert.throws(() => nextCronTime('* * * * *', /** @type {any} */ (bad)), { name: 'ValidationError' }, String(bad));
  }
  assert.throws(() => nextCronTime('nope', 0), { name: 'ValidationError' });
});

test('nextCronTime: uses local time (Asia/Kolkata, +05:30)', () => {
  assert.deepEqual(fires('Asia/Kolkata', '0 9 * * mon', '2025-01-01T00:00:00Z', 2), [
    '2025-01-06T03:30Z', '2025-01-13T03:30Z',
  ]);
  assert.deepEqual(fires('Asia/Kolkata', '0 0 1 1 *', '2024-12-31T18:29:00Z', 1), ['2024-12-31T18:30Z']);
});

test('nextCronTime: spring forward in New York (02:00–03:00 skipped on 9 March 2025)', () => {
  assert.deepEqual(fires('America/New_York', '30 2 * * *', '2025-03-08T00:00:00Z', 3), [
    '2025-03-08T07:30Z', '2025-03-10T06:30Z', '2025-03-11T06:30Z',
  ]);
  assert.deepEqual(fires('America/New_York', '0 * * * *', '2025-03-09T06:00:00Z', 2), [
    '2025-03-09T07:00Z', '2025-03-09T08:00Z',
  ]);
  assert.deepEqual(fires('America/New_York', '0 9 * * *', '2025-03-08T00:00:00Z', 2), [
    '2025-03-08T14:00Z', '2025-03-09T13:00Z',
  ]);
});

test('nextCronTime: fall back in New York (01:00–02:00 repeated on 2 November 2025)', () => {
  assert.deepEqual(fires('America/New_York', '30 1 * * *', '2025-11-01T12:00:00Z', 2), [
    '2025-11-02T05:30Z', '2025-11-03T06:30Z',
  ]);
  assert.deepEqual(fires('America/New_York', '30 1 * * *', '2025-11-02T06:10:00Z', 1), ['2025-11-03T06:30Z']);
  assert.deepEqual(fires('America/New_York', '*/30 * * * *', '2025-11-02T05:00:00Z', 2), [
    '2025-11-02T05:30Z', '2025-11-02T07:00Z',
  ]);
});

test('nextCronTime: agrees with a minute-by-minute search across unusual zone changes', () => {
  const problems = [
    ['America/New_York', '2025-03-08T12:00:00Z'], ['America/New_York', '2025-11-01T12:00:00Z'],
    ['Australia/Lord_Howe', '2025-10-04T00:00:00Z'], ['Australia/Lord_Howe', '2025-04-05T00:00:00Z'], // 30-minute shift
    ['America/Santiago', '2025-09-06T12:00:00Z'], ['America/Santiago', '2025-04-05T12:00:00Z'], // changes at midnight
    ['Pacific/Apia', '2011-12-29T00:00:00Z'], // skipped 30 December entirely
    ['America/St_Johns', '2010-11-06T12:00:00Z'], // fell back at 00:01 into the previous day
    ['UTC', '2024-02-27T00:00:00Z'],
  ].flatMap(([zone, from]) =>
    inZone(zone, (cron, args) => {
      let seed = 7;
      const random = (/** @type {number} */ n) => (seed = (seed * 48271) % 2147483647) % n;
      const minutes = ['*', '*/20', '0', '30', '15,45', '1'];
      const hours = ['*', '0', '1', '2', '23', '*/3', '1-3'];
      const days = ['* * *', '* * 0', '30 * *', '29 2 *', '1-15 * 6', '*/2 * *'];
      const failures = [];
      for (let i = 0; i < 150; i++) {
        const expr = `${minutes[random(6)]} ${hours[random(7)]} ${days[random(6)]}`;
        const { minutes: ms, hours: hs, daysOfMonth, months, daysOfWeek, matchEitherDay } = cron.parseCron(expr);
        const after = Date.parse(args.from) + random(48 * 3600) * 1000;
        let expected = null;
        for (let t = Math.floor(after / 60000) * 60000 + 60000; t < after + 4 * 86400000; t += 60000) {
          const d = new Date(t);
          const dom = daysOfMonth.includes(d.getDate());
          const dow = daysOfWeek.includes(d.getDay());
          if (!ms.includes(d.getMinutes()) || !hs.includes(d.getHours())) continue;
          if (!months.includes(d.getMonth() + 1)) continue;
          if (!(matchEitherDay ? dom || dow : dom && dow)) continue;
          // Ignore the second pass through a repeated hour.
          const first = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
          if (first.getTime() !== t) continue;
          expected = t;
          break;
        }
        const actual = cron.nextCronTime(expr, after);
        const ok = expected === null ? actual >= after + 4 * 86400000 - 60000 : actual === expected;
        if (!ok) failures.push({ zone: args.zone, expr, after, expected, actual });
      }
      return failures;
    }, { zone, from }));
  assert.deepEqual(problems, []);
});

test('windows: none, or without days', () => {
  for (const windows of [[], [{ days: [], start: '09:00', end: '15:00' }]]) {
    assert.equal(isWithinWindows(windows, 0), false);
    assert.equal(nextWindowStart(windows, 0), null);
    assert.equal(currentWindowEnd(windows, 0), null);
  }
});

test('windows: plain daytime window on weekdays', () => {
  // 3 January 2025 is a Friday.
  const windows = [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '15:00' }];
  assert.deepEqual(
    windowInfo('UTC', windows, [
      '2025-01-03T08:59:59Z', '2025-01-03T09:00:00Z', '2025-01-03T14:59:59Z', '2025-01-03T15:00:00Z',
      '2025-01-04T10:00:00Z',
    ]),
    [
      [false, null, '2025-01-03T09:00Z'],
      [true, '2025-01-03T15:00Z', '2025-01-06T09:00Z'],
      [true, '2025-01-03T15:00Z', '2025-01-06T09:00Z'],
      [false, null, '2025-01-06T09:00Z'],
      [false, null, '2025-01-06T09:00Z'],
    ],
  );
  assert.deepEqual(
    windowInfo('Asia/Kolkata', windows, ['2025-01-03T03:30:00Z']),
    [[true, '2025-01-03T09:30Z', '2025-01-06T03:30Z']],
  );
});

test('windows: wrapping past midnight belongs to the start day', () => {
  const windows = [{ days: [5], start: '22:00', end: '06:00' }];
  assert.deepEqual(
    windowInfo('UTC', windows, [
      '2025-01-03T05:00:00Z', '2025-01-03T23:00:00Z', '2025-01-04T05:59:00Z', '2025-01-04T06:00:00Z',
    ]),
    [
      [false, null, '2025-01-03T22:00Z'],
      [true, '2025-01-04T06:00Z', '2025-01-10T22:00Z'],
      [true, '2025-01-04T06:00Z', '2025-01-10T22:00Z'],
      [false, null, '2025-01-10T22:00Z'],
    ],
  );
});

test('windows: overlapping and adjacent windows merge', () => {
  const windows = [
    { days: [5], start: '12:00', end: '18:00' },
    { days: [5], start: '09:00', end: '13:00' },
    { days: [5], start: '18:00', end: '00:00' },
    { days: [6], start: '00:00', end: '02:00' },
    { days: [5], start: '10:00', end: '11:00' },
  ];
  assert.deepEqual(
    windowInfo('UTC', windows, ['2025-01-03T09:30:00Z']),
    [[true, '2025-01-04T02:00Z', '2025-01-10T09:00Z']],
  );
});

test('windows: 00:00–00:00 is a full day, and every day never ends', () => {
  assert.deepEqual(
    windowInfo('UTC', [{ days: [5], start: '00:00', end: '00:00' }], ['2025-01-03T00:00:00Z', '2025-01-04T00:00:00Z']),
    [[true, '2025-01-04T00:00Z', '2025-01-10T00:00Z'], [false, null, '2025-01-10T00:00Z']],
  );
  const always = [{ days: ALL_DAYS, start: '00:00', end: '00:00' }];
  const now = Date.UTC(2025, 0, 3, 12);
  assert.equal(isWithinWindows(always, now), true);
  assert.equal(nextWindowStart(always, now), null);
  assert.ok(Number(currentWindowEnd(always, now)) > now + 14 * 86_400_000);
});

test('windows: daylight-saving changes in New York', () => {
  const nights = [{ days: ALL_DAYS, start: '22:00', end: '06:00' }];
  assert.deepEqual(windowInfo('America/New_York', nights, ['2025-03-09T05:00:00Z', '2025-11-02T05:00:00Z']), [
    [true, '2025-03-09T10:00Z', '2025-03-10T02:00Z'], // 7 hours long
    [true, '2025-11-02T11:00Z', '2025-11-03T03:00Z'], // 9 hours long
  ]);
  // An edge inside the skipped hour moves to the moment the gap ends (03:00 EDT = 07:00Z).
  const from = [{ days: [0], start: '02:30', end: '05:00' }];
  const until = [{ days: [0], start: '01:00', end: '02:30' }];
  assert.deepEqual(
    windowInfo('America/New_York', from, ['2025-03-09T06:00:00Z']),
    [[false, null, '2025-03-09T07:00Z']],
  );
  assert.deepEqual(
    windowInfo('America/New_York', until, ['2025-03-09T06:30:00Z']),
    [[true, '2025-03-09T07:00Z', '2025-03-16T05:00Z']],
  );
  // A window entirely inside the skipped hour does not open that day.
  const gone = [{ days: [0], start: '02:00', end: '02:45' }];
  assert.deepEqual(
    windowInfo('America/New_York', gone, ['2025-03-09T06:00:00Z']),
    [[false, null, '2025-03-16T06:00Z']],
  );
  const day = [{ days: ALL_DAYS, start: '00:00', end: '00:00' }];
  assert.deepEqual(
    windowInfo('America/Santiago', day, ['2025-09-07T03:59:59Z', '2025-09-07T04:00:00Z']).map((r) => r[0]),
    [true, true],
  );
});

test('windows: malformed input throws', () => {
  const good = { days: [1], start: '09:00', end: '15:00' };
  for (const time of ['24:00', '9:00', '09:60', '0900', '', '09:00 ', ' 09:00', '09:00\n', null, undefined, 900]) {
    for (const field of ['start', 'end']) {
      const windows = /** @type {any} */ ([good, { ...good, [field]: time }]);
      const message = new RegExp(`production window 2: "${field}" must be a time`);
      const expected = { name: 'ValidationError', message };
      assert.throws(() => isWithinWindows(windows, 0), expected, String(time));
      assert.throws(() => nextWindowStart(windows, 0), expected);
      assert.throws(() => currentWindowEnd(windows, 0), expected);
    }
  }
  const badDays = [[7], ['1'], [1.5], 1, undefined].map((days) => [{ ...good, days }]);
  for (const windows of [null, {}, [null], ...badDays]) {
    assert.throws(() => isWithinWindows(/** @type {any} */ (windows), 0), { name: 'ValidationError' });
  }
  assert.throws(() => isWithinWindows([good], NaN), { name: 'ValidationError' });
});

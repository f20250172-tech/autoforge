// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { field, readFields } from '../../lib/service.js';

/** @param {(value: unknown) => unknown} rule @param {unknown} value */
const read = (rule, value) => /** @type {any} */ (readFields({ x: value }, { x: rule })).x;

/** @param {(value: unknown) => unknown} rule @param {unknown} value @returns {string} what the person is told */
function problem(rule, value) {
  try {
    read(rule, value);
  } catch (err) {
    return /** @type {any} */ (err).fields.x;
  }
  return `accepted: ${String(value)}`;
}

test('all values come back, or one error names every wrong field', () => {
  const rules = { name: field.text({ max: 5 }), age: field.integer({ max: 120 }),
    note: field.text({ optional: true }) };
  assert.deepEqual(readFields({ name: ' Ada ', age: '36', extra: 'ignored' }, rules),
    { name: 'Ada', age: 36, note: null });
  assert.throws(() => readFields({ name: 'Augusta', age: 'old' }, rules), (/** @type {any} */ err) => {
    assert.equal(err.status, 400);
    assert.deepEqual(Object.keys(err.fields), ['name', 'age']);
    return true;
  });
});

test('nothing, a list or inherited properties are no input', () => {
  const rules = { constructor: field.text(), length: field.text() };
  for (const source of [undefined, null, 'text', [], {}]) {
    assert.throws(() => readFields(source, { toString: field.text() }), { status: 400 });
  }
  assert.throws(() => readFields(Object.create({ name: 'inherited' }), { name: field.text() }), { status: 400 });
  assert.throws(() => readFields({}, rules), (/** @type {any} */ err) => Object.keys(err.fields).length === 2);
});

test('a mistake in the program is not reported as a wrong field', () => {
  assert.throws(() => readFields({ x: 'a' }, { x: () => { throw new RangeError('bug'); } }), RangeError);
});

test('names and texts of honest people stay as they were typed', () => {
  for (const name of ['O\'Brien', 'Smith & Sons', 'D’Angelo', 'Nguyễn Thị Minh', '李小龍', 'محمد', 'size < 40',
      'Zoë 👩‍👩‍👧', '-', '=1']) {
    assert.equal(read(field.text(), name), name);
  }
  assert.equal(read(field.text(), 42), '42');
});

test('a text has limits that count characters, and one line unless more are allowed', () => {
  assert.equal(read(field.text({ max: 3 }), '👍👍👍'), '👍👍👍');
  assert.match(problem(field.text({ max: 3 }), 'four'), /at most 3 characters \(now 4\)/);
  assert.match(problem(field.text({ min: 3 }), 'ab'), /at least 3/);
  assert.match(problem(field.text(), 'a\nBcc: b@example.com'), /in one line/);
  assert.equal(read(field.text({ multiline: true }), 'a\r\nb\rc\n\td'), 'a\nb\nc\n\td');
  assert.equal(read(field.text(), 'a\tb'), 'a b');
});

test('invisible control characters and other types are refused', () => {
  for (const value of ['a\u0000b', 'a\u001b[31m', 'a\u0085b']) {
    assert.match(problem(field.text({ multiline: true }), value), /cannot be used/);
  }
  for (const value of [{}, ['a'], true, NaN]) assert.match(problem(field.text(), value), /enter a text/);
  assert.equal(read(field.text(), 'half \ud83d'), 'half \ufffd');
});

test('empty input is missing or null, in every kind of field', () => {
  for (const rule of [field.text, field.email, field.phone, field.integer, field.date]) {
    for (const value of ['', '   ', null, undefined]) {
      assert.match(problem(rule(), value), /^Please /);
      assert.equal(read(rule({ optional: true }), value), null);
    }
  }
  assert.match(problem(field.oneOf(['a']), ''), /choose one/);
  assert.equal(read(field.oneOf(['a'], { optional: true }), ''), null);
});

test('usual e-mail addresses are accepted, in lower case', () => {
  for (const address of ['Ada@Example.com', 'o\'brien+shop@mail.example.co.uk', 'x@bücher.example',
      'a.b-c_d@1.example']) {
    assert.equal(read(field.email(), ` ${address} `), address.toLowerCase());
  }
});

test('things that are no single e-mail address are refused', () => {
  for (const address of ['ada', 'ada@localhost', '@example.com', 'a@b@example.com', 'a@example.com, b@example.com',
    'Ada <a@example.com>', 'a@example..com', 'a@.example.com', 'a b@example.com', 'a@example.com\nBcc: x@example.com',
    'mailto:a@example.com', `${'a'.repeat(65)}@example.com`, `a@${'b'.repeat(250)}.example`, 'a@example.com.']) {
    assert.match(problem(field.email(), address), /such as name@example\.com/, address);
  }
});

test('phone numbers with a country code are understood however they are typed', () => {
  for (const [typed, expected] of [
    ['+44 7911 123456', '+447911123456'], ['0044 7911-123.456', '+447911123456'], ['+1 (650) 555-1234', '+16505551234'],
    ['+49\u00a0151\u202f2345\u20116789', '+4915123456789'], ['\u202a+49 151 23456789\u202c', '+4915123456789'],
    ['011 44 20 7946 0958', '+442079460958'], ['+٩٧١٥٠١٢٣٤٥٦٧', '+971501234567'],
  ]) assert.equal(read(field.phone(), typed), expected, typed);
});

test('the zero that is only dialled inside a country is dropped, and kept where it belongs to the number', () => {
  for (const [typed, expected] of [
    ['+44 07911 123456', '+447911123456'], ['+44 (0)20 7946 0958', '+442079460958'],
    ['+49 0171 2345678', '+491712345678'],
    ['+233 024 123 4567', '+233241234567'], ['+39 06 1234 5678', '+390612345678'],
    ['+225 07 12 34 56 78', '+2250712345678'],
  ]) assert.equal(read(field.phone(), typed), expected, typed);
});

test('a local phone number is completed with the known country and otherwise refused, never guessed', () => {
  assert.match(problem(field.phone(), '(604) 555-0100'), /country code, for example \+1/);
  assert.match(problem(field.phone(), 16505551234), /country code/);
  for (const country of ['44', '+44', '0044', ' 44 ']) {
    assert.equal(read(field.phone({ country }), '07911 123456'), '+447911123456', country);
  }
  assert.equal(read(field.phone({ country: '1' }), '(604) 555-0100'), '+16045550100');
  assert.equal(read(field.phone({ country: '39' }), '06 12345678'), '+390612345678');
  assert.equal(read(field.phone({ country: '44' }), '+1 604 555 0100'), '+16045550100', 'a visitor from abroad');
});

test('things that are no phone number are refused with fitting advice', () => {
  for (const [typed, country] of [['020 7946 0958', '1'], ['07911 123456', '33'], ['+1 0604 555 0100', ''],
    ['+44 7911 12345678', ''], ['20 1234 5678', '20']]) {
    assert.match(problem(field.phone({ country }), typed), /country code/, `${typed} cannot exist or is uncertain`);
  }
  for (const typed of ['CALL-ME-NOW', '+1234567', '+1234567890123456', '+1 650 555 123O', '1'.repeat(5000),
      '+0151234567']) {
    assert.match(problem(field.phone({ country: '1' }), typed), /valid phone number/, typed.slice(0, 20));
  }
  assert.match(problem(field.phone(), '+1 650 555 1234 ext 5'), /without an extension/);
  assert.match(problem(field.phone(), 'tel:+16505551234'), /without "tel:"/);
});

test('whole numbers may be typed with spaces and must be in their range', () => {
  const rule = field.integer({ min: 1, max: 20_000 });
  for (const [typed, expected] of [['12 000', 12000], ['12\u202f000', 12000], [' 7 ', 7], ['+5', 5], ['007', 7],
      [20000, 20000]]) {
    assert.equal(read(rule, typed), expected, String(typed));
  }
  for (const typed of ['0', '20001', '-3', '1.5', 1.5, '1e3', '0x10', 'ten', '12,000', '9'.repeat(30), true]) {
    assert.match(problem(rule, typed), /whole number from 1 to 20000|enter a text/, String(typed));
  }
  assert.match(problem(field.integer(), '-1'), /at least 0/);
  assert.equal(Object.is(read(field.integer(), '-0'), 0), true);
});

test('one of a list means exactly one of the list', () => {
  const rule = field.oneOf(['small', 'large']);
  assert.equal(read(rule, 'small'), 'small');
  for (const value of ['Small', 'constructor', 'small,large', 0]) assert.match(problem(rule, value), /small, large/);
});

test('yes or no is understood from boxes, forms and programs', () => {
  for (const value of [true, 'true', 'on', 'yes', '1', 1, 'YES']) assert.equal(read(field.yesNo(), value), true);
  for (const value of [false, 'false', 'off', 'no', '0', 0, '', undefined, null]) assert.equal(read(field.yesNo(),
      value), false);
  assert.match(problem(field.yesNo(), 'maybe'), /yes or no/);
  assert.match(problem(field.yesNo({ mustBeYes: true }), undefined), /tick this box/);
  assert.equal(read(field.yesNo({ mustBeYes: true }), 'on'), true);
});

test('only days that exist are dates, within the limits', () => {
  const rule = field.date({ min: '2026-01-10', max: '2028-12-31' });
  for (const day of ['2026-01-10', '2028-02-29', '2028-12-31']) assert.equal(read(rule, day), day);
  for (const day of ['2027-02-29', '2026-02-30', '2026-13-01', '2026-1-5', '15.03.2027', '2027-03-15T10:00',
      'tomorrow']) {
    assert.match(problem(rule, day), /year-month-day/, day);
  }
  assert.match(problem(rule, '2026-01-09'), /2026-01-10 or a later day/);
  assert.match(problem(rule, '2029-01-01'), /2028-12-31 or an earlier day/);
});

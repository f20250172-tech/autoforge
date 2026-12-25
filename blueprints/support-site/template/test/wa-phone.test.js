// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canonicalPhone, formatPhone, maskPhone, normalizePhone, phoneProblem, phoneVariants, samePhone, saysCountry,
} from '../src/whatsapp/phone.js';

/** @type {[unknown, string | undefined, string | null, string?][]} input, default country, expected */
const MATRIX = [
  // International notation
  ['+16505551234', undefined, '16505551234'],
  ['+1 (650) 555-1234', undefined, '16505551234'],
  ['+1.650.555.1234', undefined, '16505551234'],
  ['  +49 151 2345 6789 ', undefined, '4915123456789'],
  ['0049 151 23456789', undefined, '4915123456789'],
  ['(+49) 151 23456789', undefined, '4915123456789'],
  ['+49 (0)151 23456789', undefined, '4915123456789', 'bracketed trunk zero'],
  ['+49(0)30 1234567', undefined, '49301234567'],
  ['0044 (0)20 7946 0958', '1', '442079460958'],
  ['+44 20 7946 0958', '1', '442079460958', 'the default country never overrides "+"'],
  ['+49\u00a0151\u202f2345\u20116789', undefined, '4915123456789', 'typographic spaces and dashes'],
  ['\u202a+49 151 23456789\u202c', undefined, '4915123456789', 'direction marks of copied contacts'],
  ['＋４９１５１２３４５６７８９', undefined, '4915123456789', 'full-width digits'],
  ['+٩٧١٥٠١٢٣٤٥٦٧', undefined, '971501234567', 'Arabic digits'],
  ['+29012345', undefined, '29012345', 'shortest'],
  ['+493456789012345', undefined, '493456789012345', 'longest'],
  ['011 44 20 7946 0958', undefined, '442079460958', 'North American prefix without a default country'],
  // The zero that is only dialled inside the country
  ['+44 07911 123456', undefined, '447911123456'],
  ['0044 07911 123456', undefined, '447911123456'],
  ['+44 020 7946 0958', undefined, '442079460958'],
  ['+49 0171 2345678', undefined, '491712345678'],
  ['+358 040 1234567', undefined, '358401234567'],
  ['44 07911 123456', '44', '447911123456'],
  ['+39 06 1234 5678', undefined, '390612345678', 'in Italy it belongs to the number'],
  ['+225 07 12 34 56 78', undefined, '2250712345678', 'and in Ivory Coast'],
  ['+1 055 010 0200', undefined, null, 'no number in North America begins with a zero'],
  // Digits with country code are understood when a default country is set
  [4915123456789, '49', '4915123456789', 'a number instead of a string'],
  ['16505551234', '1', '16505551234'],
  ['447911123456', '1', '447911123456', 'a foreign number without "+"'],
  ['447911123456', '44', '447911123456'],
  ['6591234567', '65', '6591234567'],
  ['919123456789', '91', '919123456789'],
  // National numbers
  ['0151 23456789', '49', '4915123456789'],
  ['0151/23456789', '49', '4915123456789'],
  ['07911 123456', '44', '447911123456'],
  ['7911 123456', '44', '447911123456'],
  ['(650) 555-1234', '1', '16505551234'],
  ['650-555-1234', '1', '16505551234'],
  ['91234567', '65', '6591234567'],
  ['9123456789', '91', '919123456789', 'an Indian mobile that begins with 91'],
  ['55 99912 3456', '55', '5555999123456', 'the Brazilian area code 55'],
  ['06 12345678', '39', '390612345678', 'Italy keeps the zero'],
  ['011 44 20 7946 0958', '1', '442079460958', 'North American international prefix'],
  // Not certain or not a number
  ['0151 23456789', undefined, null, 'national without a default country'],
  ['0151 23456789', 'abc', null, 'a broken default country counts as none'],
  ['(604) 555-0100', undefined, null, 'Vancouver, not Malaysia'],
  ['212 555 0100', undefined, null, 'New York, not Morocco'],
  ['415-555-0100', undefined, null, 'San Francisco, not Switzerland'],
  ['656 555 0100', undefined, null, 'not Singapore'],
  ['16505551234', undefined, null, 'complete, but nobody can know that'],
  ['4915123456789', undefined, null],
  [4915123456789, undefined, null],
  ['0113 496 0000', undefined, null, 'Leeds, not the North American prefix'],
  ['0118 496 0000', undefined, null, 'Reading, not Vietnam'],
  ['555-1234', '1', null, 'local call'],
  ['1234567', undefined, null],
  ['+1234567', undefined, null, 'seven digits'],
  ['+1234567890123456', undefined, null, 'sixteen digits'],
  ['+0151234567', undefined, null, 'no country code starts with 0'],
  ['+0049151234567', undefined, null],
  ['', '49', null],
  ['   ', '49', null],
  ['+', '49', null],
  ['()', '49', null],
  ['CALL-ME-NOW', '1', null],
  ['+1 650 555 1234 ext 5', undefined, null],
  ['+1650555123O', undefined, null, 'letter O'],
  ['+1 650 + 5551234', undefined, null],
  ['16505551234; DROP TABLE', undefined, null],
  ['16505551234@s.whatsapp.net', undefined, null],
  ['1'.repeat(5000), undefined, null],
  [null, '49', null],
  [undefined, '49', null],
  [{}, '49', null],
  [['+16505551234'], undefined, null],
  [NaN, undefined, null],
];

test('phone: normalisation matrix', () => {
  for (const [input, country, expected, note] of MATRIX) {
    const label = `${String(input).slice(0, 40)} (default ${country ?? 'none'})${note ? `: ${note}` : ''}`;
    assert.equal(normalizePhone(input, country), expected, label);
  }
});

test('phone: honest numbers in the spelling of their country are completed or understood', () => {
  /** @type {[string, string, string][]} */
  const honest = [
    ['0171 2345678', '49', '491712345678'], ['+49 0171 2345678', '', '491712345678'],
    ['07911 123456', '44', '447911123456'], ['+44 (07911) 123456', '', '447911123456'],
    ['098765 43210', '91', '919876543210'], ['+91 098765 43210', '', '919876543210'],
    ['(604) 555-0100', '1', '16045550100'], ['+1 604 555 0100', '', '16045550100'],
    ['06 12 34 56 78', '33', '33612345678'], ['+33 06 12 34 56 78', '', '33612345678'],
    ['06 1234567', '39', '39061234567'], ['+39 06 1234567', '', '39061234567'], ['391 234 5678', '39', '393912345678'],
    ['+39 06 698123', '', '3906698123'],
    ['(011) 91234-5678', '55', '5511912345678'], ['+55 (011) 91234-5678', '', '5511912345678'],
    ['+55 011 91234-5678', '', '5511912345678'], ['024 123 4567', '233', '233241234567'],
    ['+233 024 123 4567', '', '233241234567'], ['+212 0612 345678', '', '212612345678'],
    ['+84 091 234 56 78', '', '84912345678'], ['+40 0721 234 567', '', '40721234567'],
    ['+380 050 123 4567', '', '380501234567'], ['+242 06 123 4567', '', '242061234567'],
    ['+225 07 12 34 56 78', '', '2250712345678'], ['0044 20 7946 0958', '1', '442079460958'],
    ['011 34 612 345 678', '1', '34612345678'],
  ];
  for (const [input, country, expected] of honest) assert.equal(normalizePhone(input, country), expected, input);
});

test('phone: a number that cannot exist, or whose country is only guessed, is refused and the text says what to type', () => {
  /** @type {[string, string][]} */
  const wrong = [
    ['020 7946 0958', '1'], ['06 12 34 56 78', '1'], ['0113 496 0000', '1'], ['07911 123456', '33'],
    ['+1 0604 555 0100', ''], ['+44 7911 12345678', ''], ['+33 6 12 34 56', ''],
    ['+55 91234', ''], ['20 1234 5678', '20'],
  ];
  for (const [input, country] of wrong) {
    assert.equal(normalizePhone(input, country), null, `${input} (${country})`);
    assert.match(phoneProblem(input), /including the country code, for example \+/);
  }
});

test('phone: normalising twice changes nothing', () => {
  for (const [input, country] of MATRIX) {
    const once = normalizePhone(input, country);
    if (once) assert.equal(normalizePhone(`+${once}`, country), once);
  }
});

test('phone: the spellings of Argentina, Mexico and Brazil are the same person', () => {
  /** @type {[string, string, boolean][]} */
  const pairs = [
    ['5491123456789', '541123456789', true],
    ['5215512345678', '525512345678', true],
    ['5511988887777', '551188887777', true],
    ['+55 11 98888-7777', '551188887777', true],
    ['4915123456789', '+49 151 23456789', true],
    ['5491123456789', '5491123456780', false],
    ['5511988887777', '5511988887778', false],
    ['5511923456789', '551123456789', false], // the short one is a landline
    ['4915123456789', '49151234567', false],
    ['525512345678', '545512345678', false],
    ['', '', false],
  ];
  for (const [a, b, same] of pairs) {
    assert.equal(samePhone(a, b), same, `${a} / ${b}`);
    assert.equal(samePhone(b, a), same, `${b} / ${a}`);
  }
  assert.equal(samePhone(null, undefined), false);
});

test('phone: variants contain every spelling, the given one first', () => {
  assert.deepEqual(phoneVariants('4915123456789'), ['4915123456789']);
  assert.deepEqual(phoneVariants('541123456789'), ['541123456789', '5491123456789']);
  assert.deepEqual(phoneVariants('5491123456789'), ['5491123456789', '541123456789']);
  assert.deepEqual(phoneVariants('5215512345678'), ['5215512345678', '525512345678']);
  assert.deepEqual(phoneVariants('551188887777'), ['551188887777', '5511988887777']);
  for (const phone of ['5491123456789', '525512345678', '5511988887777']) {
    assert.equal(new Set(phoneVariants(phone).map(canonicalPhone)).size, 1);
  }
});

test('phone: display and log forms', () => {
  assert.equal(formatPhone('4915123456789'), '+4915123456789');
  assert.equal(formatPhone('+4915123456789'), '+4915123456789');
  assert.equal(formatPhone(null), '');
  assert.equal(maskPhone('4915123456789'), '+49•••789');
  assert.equal(maskPhone('12345'), '•••');
  assert.equal(maskPhone(undefined), '');
});

test('phone: national numbers are completed only when a number of this length can exist in the country', () => {
  for (const [input, country, expected] of /** @type {[string, string, string | null][]} */ ([
    ['07911 123456', '44', '447911123456'], ['7911123456', '44', '447911123456'], ['5550100200', '1', '15550100200'],
    ['1712345678', '49', '491712345678'], ['1200 800', '44', null], ['1200 800 750 900', '44', null],
    ['2500000', '1', null], ['12345', '49', null], ['07911 123456', '', null],
  ])) assert.equal(normalizePhone(input, country), expected, `${input} (${country})`);
  assert.deepEqual(['+44 20', '0044 20', '(+44) 20', '020 7946', '604 100'].map(saysCountry),
    [true, true, true, false, false]);
});

test('phone: what is wrong with a refused number is said', () => {
  for (const input of ['tel:+15550100200', '+1 555 010 0200 ext. 12', '+1 555 010 0200 x12', '+1 555 010 0200 #12']) {
    assert.equal(normalizePhone(input), null);
    assert.match(phoneProblem(input), /without "tel:" and without an extension/, input);
  }
  for (const input of ['555 010 0200', '', null, 'abc']) assert.match(phoneProblem(input), /country code/);
});

test('an 8 that is dialled before a national number is no part of it', () => {
  /** @type {[string, string, string | null][]} */
  const cases = [
    ['7', '8 (912) 345-67-89', '79123456789'], ['7', '8 701 234 56 78', '77012345678'], ['7', '89123456789', '79123456789'],
    ['7', '912 345-67-89', '79123456789'], ['7', '+7 912 345-67-89', '79123456789'],
    ['380', '8 (050) 123-45-67', '380501234567'], ['380', '050 123-45-67', '380501234567'],
    ['370', '8 612 34567', '37061234567'], ['370', '612 34567', '37061234567'], ['370', '8 (800) 12345', '37080012345'],
    ['375', '8 (029) 123-45-67', '375291234567'], ['375', '29 123-45-67', '375291234567'],
    // Elsewhere an 8 is an ordinary digit.
    ['1', '812 555 0100', '18125550100'], ['91', '81234 56789', '918123456789'],
  ];
  for (const [country, typed, digits] of cases) assert.equal(normalizePhone(typed, country), digits, `${typed} in ${country}`);
});

test('a number with a calling code that nobody has is refused, every real one is accepted', () => {
  for (const typed of ['+89 123 456 789', '0080 501 234 567', '+210 1234567', '+259 123456789', '+379 0612345678',
    '+999 12345678', '+290', '+0 7911 123456']) {
    for (const country of ['', '44', '7']) assert.equal(normalizePhone(typed, country), null, `${typed} (${country})`);
  }
  assert.equal(normalizePhone('89 123 456 789 0', '44'), null, 'also without a plus');
  for (const typed of ['+7 912 345 67 89', '+44 7911 123456', '+998 90 123 45 67', '+211 912 345 678', '+992 91 234 5678',
    '+689 87 12 34 56', '+1 604 555 0100', '+382 67 123 456', '+95 9 1234 5678']) {
    assert.equal(normalizePhone(typed), typed.replace(/\D/g, ''), typed);
  }
});

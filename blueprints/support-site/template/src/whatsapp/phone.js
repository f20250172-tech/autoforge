// @ts-check
/**
 * Phone numbers. Inside the application a number is a string of digits with country code (`4915123456789`); people
 * may type it in many ways, and WhatsApp itself spells some numbers differently from how they are dialled.
 */

/**
 * Lengths of national numbers (without trunk 0) in countries where a number typed without "+" is easily mistaken for
 * one with a country code, or the other way round. Calling codes are prefix-free, so a number matches at most one.
 * @type {Readonly<Record<string, readonly number[]>>}
 */
const NATIONAL_LENGTHS = Object.freeze({
  1: [10],
  7: [10],
  27: [9],
  33: [9],
  34: [9],
  39: [9, 10, 11],
  44: [9, 10],
  52: [10, 11], // 11: with the mobile digit 1 that WhatsApp still uses
  54: [10, 11], // 11: with the mobile digit 9
  55: [10, 11],
  61: [9],
  65: [8],
  91: [10],
  92: [10],
  234: [10],
  254: [9],
  971: [8, 9],
});

/**
 * Countries whose national numbers are dialled with a leading zero that is dropped after the country code: "+44 07911"
 * is a mistake for "+44 7911 …". Only countries where no international number begins with that zero. Italy (39) and
 * Ivory Coast (225) must never be here: there the zero belongs to the number.
 */
const TRUNK_ZERO = new Set(['44', '49', '33', '31', '32', '41', '43', '61', '64', '27', '91', '81', '82', '90', '20',
  '234', '254', '62', '60', '66', '63', '92', '880', '94', '46', '358', '353', '972', '971', '966']);

const MIN_DIGITS = 8;
const MAX_DIGITS = 15;

/** Fewest digits after "011" that are taken as dialled from North America when nobody said where the site is: British
 * and other national numbers begin with 011 as well ("0113 496 0000"), but have fewer digits left. */
const MIN_AFTER_011 = 10;

/** Longest national number in common use; more digits than this must include a country code. */
const MAX_NATIONAL = 11;

/**
 * A number typed by a person. Without a default country it must begin with "+", "00" or "011": "604 555 0100" may be
 * Vancouver without its 1 or Malaysia without its plus, and a wrong guess sends somebody's order to a stranger.
 * Numbers that arrive from WhatsApp are complete; whoever passes one on puts the "+" in front.
 * @param {unknown} input
 * @param {string} [defaultCountry] calling code in digits, applied to national numbers
 * @returns {string | null} digits with country code, or null when that is not certain
 */
export function normalizePhone(input, defaultCountry = '') {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  const text = plainText(String(input));
  if (text.length > 40 || !/^\(?\s*\+?[\d\s().\-/]+$/.test(text)) return null;

  const country = /^[1-9]\d{0,3}$/.test(defaultCountry) ? defaultCountry : '';
  let digits = text.replace(/\D/g, '');
  let international = text.includes('+');
  if (!international && digits.startsWith('00')) {
    international = true;
    digits = digits.slice(2);
  } else if (!international && digits.startsWith('011') && (country === '1' || (!country
    && digits.length >= 3 + MIN_AFTER_011 && plausible(digits.slice(3))))) {
    international = true; // how North Americans dial abroad
    digits = digits.slice(3);
  }
  if (international) {
    // "+44 (0)20 …": the bracketed trunk zero is only dialled inside the country.
    const trunk = /^\D*[1-9]\d{0,3}\s*\(0\)/.exec(text.replace(/^\s*(?:00|011)/, ''));
    if (trunk) {
      const code = trunk[0].slice(0, trunk[0].lastIndexOf('(')).replace(/\D/g, '');
      digits = code + digits.slice(code.length + 1);
    }
    return checked(withoutTrunkZero(digits));
  }
  if (!country) return null;
  if (digits.startsWith('0')) {
    // Italy is the one large country where the leading zero belongs to the number itself.
    return checked(country + (country === '39' ? digits : digits.replace(/^0/, '')));
  }
  return checked(withCountry(digits, country));
}

/** @param {string} input */
function plainText(input) {
  return input
    // Numbers copied from contact lists and web pages carry invisible direction marks and typographic spaces/dashes.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .normalize('NFKC')
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (c) => String(c.charCodeAt(0) & 0xf))
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .trim();
}

/** Without the zero that is only dialled inside the country. @param {string} digits with country code */
function withoutTrunkZero(digits) {
  for (let length = 2; length <= 3; length++) {
    if (digits[length] === '0' && TRUNK_ZERO.has(digits.slice(0, length))) {
      return digits.slice(0, length) + digits.slice(length + 1);
    }
  }
  return digits;
}

/**
 * A local number of the default country, for texts in which nothing else says that the digits are a phone number: the
 * length must be right, and where numbers are dialled with a leading zero it must be there, or the digits be grouped
 * like a phone number.
 * @param {string} input
 * @param {string} defaultCountry calling code; '' = there are no local numbers
 * @returns {string | null} digits with country code
 */
export function nationalPhone(input, defaultCountry) {
  const text = plainText(input);
  const digits = text.replace(/\D/g, '');
  const phone = defaultCountry && !text.includes('+') ? normalizePhone(text, defaultCountry) : null;
  if (!phone?.startsWith(defaultCountry)) return null;
  const national = phone.length - defaultCountry.length;
  const lengths = NATIONAL_LENGTHS[defaultCountry];
  const fits = lengths ? lengths.includes(national) : national >= 7 && national <= MAX_NATIONAL;
  const isDialled = !TRUNK_ZERO.has(defaultCountry) || digits.startsWith('0') || /\d\D+\d/.test(text);
  return fits && isDialled ? phone : null;
}

/**
 * What to tell somebody whose number was refused.
 * @param {unknown} input what they typed
 * @returns {string}
 */
export function phoneProblem(input) {
  const text = typeof input === 'string' ? plainText(input) : '';
  if (/^tel:/i.test(text) || /\d[\s,;(]*(?:ext(?:ension)?|extn|x|#)\W*\d+\W*$/i.test(text)) {
    return 'Enter only the number itself, without "tel:" and without an extension, for example +1 555 010 0200.';
  }
  return 'Enter a valid phone number including the country code, for example +1 555 010 0200.';
}

/** @param {string | null} digits */
function checked(digits) {
  return digits && /^[1-9]\d*$/.test(digits) && digits.length >= MIN_DIGITS && digits.length <= MAX_DIGITS
    ? digits : null;
}

/**
 * Decide whether digits without "+" already include the country code.
 * @param {string} digits @param {string} country
 */
function withCountry(digits, country) {
  const lengths = NATIONAL_LENGTHS[country];
  if (digits.startsWith(country)) {
    const rest = digits.length - country.length;
    if (lengths ? lengths.includes(rest) : rest >= 7) return withoutTrunkZero(digits);
    const without = withoutTrunkZero(digits);
    if (lengths?.includes(without.length - country.length) && without !== digits) return without;
  }
  if (lengths ? lengths.includes(digits.length) : digits.length <= MAX_NATIONAL) return country + digits;
  // Too long or too short for a number of this country.
  return digits.length >= MAX_NATIONAL ? plausible(digits) : null;
}

/** Digits that can be a complete number: the length fits the country they begin with. @param {string} digits */
function plausible(digits) {
  for (let length = 1; length <= 3; length++) {
    const lengths = NATIONAL_LENGTHS[digits.slice(0, length)];
    if (lengths) return lengths.includes(digits.length - length) ? digits : null;
  }
  return digits;
}

/**
 * For numbers that may come from the database: plain digits are taken as complete. Guessing again whether a country
 * code is missing could turn a foreign customer's number into somebody else's.
 * @param {unknown} input
 * @param {string} [defaultCountry]
 * @returns {string | null}
 */
export function storedPhone(input, defaultCountry = '') {
  if (typeof input === 'string' && /^[1-9]\d+$/.test(input)) return checked(input);
  return normalizePhone(input, defaultCountry);
}

/** @param {string | null | undefined} digits @returns {string} `+4915…`, or '' without a number */
export function formatPhone(digits) {
  const clean = String(digits ?? '').replace(/\D/g, '');
  return clean ? `+${clean}` : '';
}

/**
 * One spelling per person for comparisons only. WhatsApp reports Argentine mobiles as 54 9 …, Mexican ones as 52 1 …
 * and older Brazilian accounts without the ninth digit, while people save them in the other form.
 * @param {string} digits with country code
 */
export function canonicalPhone(digits) {
  if (/^549\d{10}$/.test(digits)) return `54${digits.slice(3)}`;
  if (/^521\d{10}$/.test(digits)) return `52${digits.slice(3)}`;
  // Only numbers that existed before the ninth digit was added (they begin with 6–9) have a short form.
  if (/^55\d{2}9[6-9]\d{7}$/.test(digits)) return digits.slice(0, 4) + digits.slice(5);
  return digits;
}

/**
 * All spellings under which the same person may be stored, the given one first.
 * @param {string} digits with country code
 * @returns {string[]}
 */
export function phoneVariants(digits) {
  const base = canonicalPhone(digits);
  const variants = [digits, base];
  if (/^54\d{10}$/.test(base)) variants.push(`549${base.slice(2)}`);
  if (/^52\d{10}$/.test(base)) variants.push(`521${base.slice(2)}`);
  if (/^55\d{2}[6-9]\d{7}$/.test(base)) variants.push(`${base.slice(0, 4)}9${base.slice(4)}`);
  return [...new Set(variants)];
}

/**
 * Whether two numbers (digits with country code, "+" and separators allowed) belong to the same person.
 * @param {string | null | undefined} a
 * @param {string | null | undefined} b
 */
export function samePhone(a, b) {
  const [x, y] = [a, b].map((phone) => String(phone ?? '').replace(/\D/g, ''));
  return x !== '' && y !== '' && canonicalPhone(x) === canonicalPhone(y);
}

/** For logs: enough to recognise a number, not enough to call it. @param {string | null | undefined} phone */
export function maskPhone(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.length < 8 ? '•••' : `+${digits.slice(0, 2)}•••${digits.slice(-3)}`;
}

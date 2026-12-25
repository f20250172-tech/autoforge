// @ts-check
/**
 * Phone numbers. Inside the application a number is a string of digits with country code (`4915123456789`); people
 * may type it in many ways, and WhatsApp itself spells some numbers differently from how they are dialled.
 */

/**
 * Digits of national numbers (without trunk 0) where the numbering plan is settled. A country that is not listed here is
 * simply not checked. Calling codes are prefix-free, so a number matches at most one.
 * Source: possible lengths of landline and mobile numbers in Google's libphonenumber (PhoneNumberMetadata.xml, read in
 * December 2026), which follows the numbering plans published by the ITU (E.164).
 * @type {Readonly<Record<string, readonly number[]>>}
 */
const NATIONAL_LENGTHS = Object.freeze({
  1: [10],
  7: [10],
  20: [8, 9, 10],
  27: [9],
  30: [10],
  31: [9],
  32: [8, 9],
  33: [9],
  34: [9],
  36: [8, 9],
  39: [9, 10, 11], // landlines, which begin with a zero, may be shorter
  40: [9],
  41: [9],
  44: [9, 10],
  45: [8],
  46: [7, 8, 9],
  47: [8],
  48: [9],
  51: [8, 9],
  52: [10, 11], // 11: with the mobile digit 1 that WhatsApp still uses
  54: [10, 11], // 11: with the mobile digit 9
  55: [10, 11],
  56: [9],
  57: [10],
  60: [8, 9, 10],
  61: [9],
  63: [8, 9, 10],
  64: [8, 9, 10],
  65: [8],
  66: [8, 9],
  81: [9, 10],
  84: [9, 10],
  90: [10],
  91: [10],
  92: [9, 10],
  94: [9],
  212: [9],
  213: [8, 9],
  216: [8],
  221: [9],
  225: [10],
  233: [9],
  234: [10],
  251: [9],
  254: [7, 8, 9],
  255: [9],
  256: [9],
  351: [9],
  353: [7, 8, 9],
  370: [8],
  380: [9],
  420: [9],
  852: [8],
  966: [9],
  971: [8, 9],
  972: [8, 9],
});

/**
 * Countries whose numbers may begin with a zero that belongs to the number, also after the country code. Everywhere else
 * such a zero is only dialled inside the country: "+44 07911 …" is a mistake for "+44 7911 …".
 * Italy (39) with the Vatican, San Marino (378), Ivory Coast (225), Burkina Faso (226), Benin (229), Gabon (241),
 * Republic of the Congo (242), Tajikistan (992), satellite phones (881).
 * Source: patterns of landline and mobile numbers in libphonenumber, as above.
 */
const ZERO_BELONGS = new Set(['39', '378', '225', '226', '229', '241', '242', '992', '881']);

/**
 * All calling codes that are assigned and in use. A number that begins with anything else cannot exist.
 * Source: the calling codes of libphonenumber 9.0.46 (December 2026), which follows the ITU list of assigned E.164 country
 * codes. 379 (Vatican) and 997 (Kazakhstan) are only reserved: numbers there begin with 39 and 7.
 */
const CALLING_CODES = new Set(`1 7
20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92
93 94 95 98
211 212 213 216 218 220 221 222 223 224 225 226 227 228 229 230 231 232 233 234 235 236 237 238 239 240 241 242 243 244
245 246 247 248 249 250 251 252 253 254 255 256 257 258 260 261 262 263 264 265 266 267 268 269 290 291 297 298 299
350 351 352 353 354 355 356 357 358 359 370 371 372 373 374 375 376 377 378 380 381 382 383 385 386 387 389 420 421 423
500 501 502 503 504 505 506 507 508 509 590 591 592 593 594 595 596 597 598 599
670 672 673 674 675 676 677 678 679 680 681 682 683 685 686 687 688 689 690 691 692
800 808 850 852 853 855 856 870 878 880 881 882 883 886 888
960 961 962 963 964 965 966 967 968 970 971 972 973 974 975 976 977 979 992 993 994 995 996 998`.split(/\s+/));

/**
 * Countries where an 8 is, or was, dialled before a national number, and what a number typed that way looks like. Only
 * the 8 goes; a zero after it is the ordinary trunk zero.
 * Russia and Kazakhstan (7), Lithuania (370), Belarus (375), Ukraine (380).
 * Source: national prefixes in libphonenumber, as above.
 * @type {Readonly<Record<string, RegExp>>}
 */
const TRUNK_EIGHT = Object.freeze({ 7: /^8\d{10}$/, 370: /^8\d{8}$/, 375: /^80\d{9}$/, 380: /^80\d{9}$/ });

const MIN_DIGITS = 8;
const MAX_DIGITS = 15;

/** Fewest digits after "011" that are taken as dialled from North America when nobody said where the site is: British
 * and other national numbers begin with 011 as well ("0113 496 0000"), but have fewer digits left. */
const MIN_AFTER_011 = 10;

/** Shortest and longest national numbers in common use, for countries that are not in the list. */
const MIN_NATIONAL = 7;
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
  } else if (!international && digits.startsWith('011')
    && (country === '1' || (!country && digits.length >= 3 + MIN_AFTER_011))) {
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
    return plausible(withoutTrunkZero(digits));
  }
  if (!country) return null;
  if (TRUNK_EIGHT[country]?.test(digits)) digits = digits.slice(1);
  if (digits.startsWith('0')) {
    // In North America no number begins with a zero, so this one was typed the way it is dialled somewhere else.
    if (country === '1') return null;
    const national = ZERO_BELONGS.has(country) ? digits : digits.slice(1);
    return fitsCountry(national, country) ? checked(country + national) : null;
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

/** @param {string} digits with country code @returns {string} the calling code */
const callingCode = (digits) => [1, 2].map((n) => digits.slice(0, n)).find((code) => CALLING_CODES.has(code))
  ?? digits.slice(0, 3);

/**
 * Whether a national number of this length can exist. Landlines that keep their zero have many lengths, and countries
 * that are not in the list get the usual range.
 * @param {string} national @param {string} country
 */
const fitsCountry = (national, country) => (
  NATIONAL_LENGTHS[country]?.includes(national.length) || ((!NATIONAL_LENGTHS[country] || national.startsWith('0'))
    && national.length >= MIN_NATIONAL && national.length <= MAX_NATIONAL));

/** Without the zero that is only dialled inside the country. Numbers in North America never have one, so there it is
 * another mistake, which nobody can correct for the person. @param {string} digits with country code */
function withoutTrunkZero(digits) {
  const code = callingCode(digits);
  return digits[code.length] === '0' && code !== '1' && !ZERO_BELONGS.has(code)
    ? code + digits.slice(code.length + 1) : digits;
}

/** Whether a number begins with "+" or "00", so that nothing about it has to be guessed. @param {string} input */
export const saysCountry = (input) => /^\(?\s*(?:\+|00)/.test(plainText(input));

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
 * Decide whether digits without "+" already include the country code; null when both can be meant.
 * @param {string} digits @param {string} country
 */
function withCountry(digits, country) {
  const lengths = NATIONAL_LENGTHS[country];
  if (digits.startsWith(country)) {
    const complete = withoutTrunkZero(digits);
    const rest = complete.length - country.length;
    if (lengths ? lengths.includes(rest) : rest >= MIN_NATIONAL) {
      // "20 1234 5678" may be a whole number in Egypt, or one without its country code: nobody can know.
      return lengths?.includes(digits.length) ? null : complete;
    }
  }
  if (fitsCountry(digits, country)) return country + digits;
  // Too long or too short for a number of this country.
  return digits.length >= MAX_NATIONAL ? plausible(withoutTrunkZero(digits)) : null;
}

/**
 * Digits that can be a complete number: they begin with a calling code that exists, the length fits its country, and
 * nothing is left that is dialled only inside a country. @param {string} digits @returns {string | null}
 */
function plausible(digits) {
  const code = callingCode(digits);
  const national = digits.slice(code.length);
  if (!CALLING_CODES.has(code) || (code === '1' && national.startsWith('0'))) return null;
  const mayExist = !NATIONAL_LENGTHS[code] || national.startsWith('0')
    || NATIONAL_LENGTHS[code].includes(national.length);
  return mayExist ? checked(digits) : null;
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

// @ts-check
/**
 * Keyword rules of the chat (SPEC §6 stages 3 and 5): what a message is about, and the answers that need no model.
 *
 * Everything here is pure and deterministic. A rule that is too eager is worse than one that is missing: a message no
 * rule understands still reaches the model, the knowledge base or a person, but a wrong hand-off or a wrong tracking
 * answer cannot be taken back. That is why most patterns look at phrases, not at single words.
 */
import { formatMoney } from '../util.js';
import { formatPhone, saysCountry } from '../whatsapp/phone.js';

/** @typedef {import('../config.js').SiteConfig} SiteConfig */
/** @typedef {import('../config.js').Offering} Offering */
/** @typedef {import('./state.js').ConversationState} ConversationState */
/** @typedef {import('./state.js').InterestKind} InterestKind */
/** @typedef {{ id?: number, question: string, answer: string, score?: number }} KbHit */
/** @typedef {(raw: string) => string | null} NormalizePhone   returns digits with country code, or null */

/**
 * @typedef {'opt_out' | 'opt_in' | 'stop_unclear' | 'handoff' | 'track_order' | 'contact' | 'decline' | 'hours'
 *   | 'location' | 'price' | 'lead_time' | 'offerings' | 'offering' | 'buy' | 'identity' | 'greeting' | 'thanks'
 *   | 'bye' | 'ack' | 'unknown'} Intent
 *
 * @typedef {object} Contact
 * @property {string | null} phone     digits with country code; only when the message itself says the country
 * @property {{ phone: string, shown: string, typed: string, rest: string } | null} guess   a number whose country code
 *   had to be added: the person has to say "yes" to `shown` before anybody uses it. `typed`: as it was written; `rest`: what
 *   else the message says, when the number stands among other words of an answer to our question; mostly ''
 * @property {string | null} email     lower case
 * @property {string} name             '' when none was found
 * @property {boolean} badPhone        something looked like a phone number but cannot be used (no country code, …)
 * @property {string} typed            digits as they were written: in the answer to our question for a number all that may be
 *   meant as one, usable or not; elsewhere only a certain phone number that cannot be used; '' when there are none
 *
 * @typedef {object} IntentResult
 * @property {Intent} intent           what to answer
 * @property {string} text             the message
 * @property {string[]} codes          tracking codes without dash, upper case, the most likely one first
 * @property {Contact} contact
 * @property {InterestKind | null} buying   the visitor wants something, whatever else the message asks
 * @property {boolean} explicit        "I want to order", in contrast to "how much is …"
 * @property {Offering | null} offering     the one offering that is meant; null when none or several fit
 * @property {Offering[]} mentioned    every offering that fits equally well
 * @property {string} besides          for `stop_unclear`: what the message wants besides the end of messages; mostly ''
 * @property {boolean} forTeam         for `stop_unclear`: it is about something that only a person can settle, such as the
 *   end of a warranty, or a new number
 */

/** One pattern from several alternatives, written as raw strings. @param {string[]} parts @param {string} [flags] */
const any = (parts, flags = '') => new RegExp(parts.join('|'), flags);
const { raw } = String;

const CODE_SHAPE = /(?<![\p{L}\p{N}_-])([A-Za-z0-9]{4})([- ]?)([A-Za-z0-9]{4})(?![\p{L}\p{N}_]|-\w)/gu;
const CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/;

/** Unify what keyboards and phones make different: quotes, dashes, full-width and local digits. @param {string} text */
export function normalizeText(text) {
  return text.normalize('NFKC')
    .replace(/[\u2018\u2019\u02bc\u00b4`]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f]/g, (c) => {
      const code = c.charCodeAt(0);
      return String(code - (code >= 0x966 ? 0x966 : code >= 0x6f0 ? 0x6f0 : 0x660));
    });
}

/* --------------------------------------------------------------------------------------- tracking codes */

/**
 * Tokens shaped like a tracking code. `sure` ones contain a letter and a digit and are taken as codes anywhere.
 * `maybe` ones are only codes when the conversation is about tracking or such an order exists: one real code in eleven
 * has no digit and then looks like the word "database", and eight digits may as well be a phone number.
 * @param {string} text
 * @returns {{ sure: string[], maybe: string[] }}
 */
export function findOrderCodes(text) {
  /** @type {Set<string>} */
  const sure = new Set();
  /** @type {Set<string>} */
  const maybe = new Set();
  const plain = normalizeText(text)
    // Our own tracking link carries the code; any other address or link is full of code-shaped pieces.
    .replace(/[?&]code=([A-Za-z0-9]{4}-?[A-Za-z0-9]{4})(?![A-Za-z0-9])/g, ' $1 ')
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+|\S{1,64}@\S+/gi, ' ');
  for (const [, a, dash, b] of plain.matchAll(CODE_SHAPE)) {
    const code = (a + b).toUpperCase();
    if (!CODE.test(code)) continue;
    const mixed = /\d/.test(code) && /[A-Z]/.test(code);
    const isSize = /^\d+X\d+[A-Z]*$/.test(code); // 245x85cm
    if (mixed && !isSize && dash !== ' ') sure.add(code);
    else maybe.add(code);
  }
  return { sure: [...sure], maybe: [...maybe] };
}

/* ---------------------------------------------------------------------------------------------- contact */

/**
 * Used while the WhatsApp module offers no `normalizePhone`. Refuses numbers whose country cannot be known.
 * @param {string} raw
 * @param {string} [defaultCountry] calling code for local numbers
 * @returns {string | null}
 */
export function basicPhone(raw, defaultCountry = '') {
  const digits = raw.replace(/\D/g, '');
  const international = /^\s*\+/.test(raw) ? digits : /^\s*00/.test(raw) ? digits.slice(2) : '';
  const full = international || (defaultCountry ? defaultCountry + digits.replace(/^0+/, '') : '');
  return /^[1-9]\d{7,14}$/.test(full) ? full : null;
}

const EMAIL = /[A-Za-z0-9._%+'-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}(?![A-Za-z0-9-])/;
const PHONE = /(?<![\p{L}\d.,$€£])(?:\+ ?)?\(?\d(?:[ \t().\/-]{0,3}\d){6,16}(?!\d)/gu;
/** Words that announce a phone number, for the check whether digits belong to an invoice instead. */
const PHONE_WORD = raw`\b(?:phone|mobile|mob|cell|cellphone|tel|telephone|whats ?app|call(?:ing)?|ring|text|sms`
  + raw`|reach (?:me|us)|get back to (?:me|us)|(?:call|ring|text|write(?: to)?|message) me|contact (?:me|us)`
  + raw`|my (?:number|no|nr))\b`;
/** Digits are a phone number when one of these stands directly before them, with nothing but "is", a colon and the like
 * in between. "Number" alone says nothing: invoices and serial plates have one, too. */
const ANNOUNCED = new RegExp(raw`(?:^|[^\p{L}\p{N}'])(?:${[
  raw`(?:phone|mobile|mob|cell|cellphone|telephone|tel|whats ?app|contact|handy)(?: (?:number|no|nr))?`,
  raw`(?:my|our|his|her|their|new|best)(?: (?:new|own|work|home|business|private|direct|other|current))? (?:number|no|nr)`,
  raw`(?:call|calling|ring|text|phone|sms)(?: (?:me|us|him|her|them))?(?: back)?`,
  raw`(?:whats ?app|message|reach|contact|write(?: to)?|get back to) (?:me|us|him|her|them)`,
  raw`(?:call|calling|called|rang|phoned|text|texted|texting|writing|wrote)(?: (?:you|to you))? from`,
].join('|')})(?:[ :=,.(-]|\b(?:is|now|please|at|on|under|via|today|tomorrow|later|any ?time)\b)*$`, 'iu');
const ANNOUNCED_AFTER = /^\W*(?:is|'s) my (?:\w+ )?(?:number|phone|mobile|cell|whats ?app)\b/i;
/** Opening hours and appointments: "10.30 - 11.30". */
const TIMES = /^\W*(?:[01]?\d|2[0-4])[.:][0-5]\d\s*-\s*(?:[01]?\d|2[0-4])[.:][0-5]\d\b/;
/** What people write around a number that is their whole answer. */
const AROUND = new RegExp(raw`\b(?:yes|yeah|no|nope|sorry|sure|ok|okay|hi|hello|hey|please|thanks|thank you|it's|its|it is|this is|here|you go`
  + raw`|you can use|use|try|my|name|name's|is|i'm|i am|and|or|e-?mail|mail|number|regards|best)\b|\u0001`, 'giu');
/** What happened before says nothing about the digits that follow: "I sent a text about …". */
const PAST = any([
  raw`\b(?:called|rang|rung|phoned|texted|messaged|contacted|e-?mailed|wrote)\b(?! (?:(?:you|me|us) )?from\b)`,
  raw`\b(?:sent|got|had|received|left|made|missed)(?: (?:you|me|us))?(?: (?:a|an|the|your|my|another|one|this))?`
    + raw` (?:phone |text )?(?:call|text|sms|message|whats ?app)s?(?: message)?\b`,
  raw`\b(?:cannot|can'?t|could not|couldn'?t) (?:reach|call|contact|get through)\b`,
], 'gi');
/** How far before the digits a word for a document may stand, in characters. */
const CUE_BEFORE = 45;
/** Things with a number of their own. */
const DOCUMENT = any([
  raw`\b(?:invoices?|receipts?|tickets?|serials?|s\/n|refs?|references?|tracking|iban|vat|isbn|dockets?|passport`
    + raw`|licen[cs]e|bank transfer|credit card|card number|dhl|ups|fedex|usps|dpd|gls|tnt|hermes)\b`,
], 'gi');
/** These words also occur without any number, so nothing but "number", "is" and the like may stand in between. */
const LABELLED = new RegExp(raw`(?:\b(?:orders?|bill|case|claim|parcel|shipment|package|account|acct|customer|client`
  + raw`|member(?:ship)?|contract|policy|quote|quotation|model|part|item|article|product|sku|ean|barcode|transaction`
  + raw`|payment|booking|reservation|purchase order|p\.?o\.?|error|warranty|tax|budget|price|cost|amount|total)s?\b|#)`
  + raw`(?:'s|[\s:#=.(-]|\b(?:number|no|nr|num|id|code|is|was|ref)\b)*$`, 'i');
/** Sizes and amounts, for answers to our question for a number, where digits need no other sign of a phone number. */
const MEASURED = /\b(?:sizes?|dimensions?|measur(?:es?|ing|ements?)|length|width|height|depth)[\s:=]*$/i;
const UNIT_AFTER = /^\s*(?:mm|cm|m|km|inch(?:es)?|ft|feet|kg|g|lbs?|euros?|eur|usd|gbp|dollars?|pounds?|pcs|pieces|%|€|\$|£)(?![\p{L}\p{N}])/iu;
const DATE_OR_SIZE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})\b/;

/** Words that follow "I'm" or stand before a phone number without being anybody's name. */
const NOT_A_NAME = new Set(`a an the i im i'm i'd i've i'll me my mine you your we our us he she it its it's they
this that these
those is are was be been am do does did can could will would should may might must have has had not no yes yeah yep ok
okay sure please pls thanks thank thx hi hello hey dear hiya good morning afternoon evening great fine nice cool well
so and or but if at on in of for from to by with about as via just only also really very quite still already here
there now actually today tomorrow later soon asap back again when where what who how why which any some all every one two three
phone mobile mob cell tel telephone handy mein number num no. email e-mail mail mailbox whatsapp wa sms text
call contact reach
address name best write send sent use try ring drop message msg details info happy glad sorry afraid interested
looking trying hoping thinking planning wondering waiting calling writing new based local ready free available
customer visitor able unable keen curious unsure certain after better instead rather either
buying getting shopping need want like love order quote
buy get see know question help table chair desk working work`.split(/\s+/));

const NAME_INTRO = new RegExp("(?:^|[\\s,.;:!(])(my name is|my name's|name is|name ?:|i am|i'm|im|this is|call me)\\s+"
  + '([^\\n,;:!?()\\d\\u0001]{1,80})', 'giu');
const NAME_WORD = /^\p{L}[\p{L}\p{M}'-]*\.?$/u;

/** @param {string} word */
const isCapitalised = (word) => word[0] !== word[0].toLowerCase() || word[0].toLowerCase() === word[0].toUpperCase();

/**
 * The words at the start of `text` that can be a name.
 * @param {string} text @param {{ capitals: boolean, whole?: boolean }} options
 *   `capitals`: demand capital letters; `whole`: every word must belong to the name
 */
function leadingName(text, { capitals, whole = false }) {
  const words = text.trim().replace(/[!?.]+$/, '').split(/\s+/).filter(Boolean);
  /** @type {string[]} */
  const name = [];
  for (const word of words) {
    const bare = word.replace(/\.$/, '').toLowerCase();
    const plausible = NAME_WORD.test(word) && !NOT_A_NAME.has(bare)
      && (isCapitalised(word) || (!capitals && !/(?:ing|ed)$/.test(bare)));
    if (!plausible) {
      if (whole) return '';
      break;
    }
    name.push(word);
  }
  return name.length > 0 && name.length <= 4 && name.join(' ').length <= 60 ? name.join(' ') : '';
}

/** Where one sentence ends and the next begins; not after "Dr.", "no." or "ref.". */
const SENTENCE_END = /[!?]\s|(?<=\p{L}{4})(?<!\bprof)\.\s|\n/iu;

/** The last sentence before the digits. @param {string} before */
const lastSentence = (before) => before.split(SENTENCE_END).filter((part) => part.trim() !== '').at(-1) ?? '';

/** @param {string} text @param {string} rest text without phone numbers and e-mail addresses, those marked by \u0001 */
function findName(text, rest, { expected = false, hasContact = false, amongWords = false }) {
  for (const [, phrase, tail] of rest.matchAll(NAME_INTRO)) {
    const certain = /name/i.test(phrase);
    const name = leadingName(tail.replace(/\.\s.*$/s, ''), { capitals: !certain && !expected });
    if (name) return name;
  }
  if (hasContact) {
    const at = rest.indexOf('\u0001');
    /** @param {string} part */
    const segments = (part) => part.split(/[\n,;:|/()\u0001]|\s-\s/).map((s) => s.trim()).filter(Boolean);
    const before = segments(rest.slice(0, at)
      .replace(/^[\s,.!]*(?:(?:hi|hello|hey|sure|yes|ok|okay|thanks|great)\b[\s,.!]*)+/i, ''));
    const after = segments(rest.slice(at));
    // "Evenings are best, 07911 …": only a part that is nothing but a name is one.
    if (amongWords) {
      return [...before, ...after].map((part) => leadingName(part, { capitals: true, whole: true })).find(Boolean) ?? '';
    }
    // "I want to order a table. Ann Lee, 0791…"
    const [closest = ''] = segments(lastSentence(rest.slice(0, at)));
    if (closest !== before[0]) {
      const name = leadingName(closest, { capitals: true, whole: true });
      if (name) return name;
    }
    for (const part of before) {
      const name = leadingName(part, { capitals: false });
      if (name && (part === before[0] || isCapitalised(name))) return name;
    }
    for (const part of after) {
      const name = leadingName(part, { capitals: true, whole: true });
      if (name) return name;
    }
    return '';
  }
  return expected ? leadingName(text, { capitals: true, whole: true }) : '';
}

/**
 * Whether digits belong to an invoice, a ticket, a serial plate …: such a word stands before them, with no phone word
 * in between ("about my invoice, call me on 604 …").
 * @param {string} before text up to the digits
 */
function isDocumentNumber(before) {
  const near = lastSentence(before).slice(-CUE_BEFORE).replace(PAST, ' ');
  if (LABELLED.test(near)) return true;
  const word = [...near.matchAll(DOCUMENT)].at(-1);
  if (!word) return false;
  const between = near.slice(word.index + word[0].length);
  // "Invoice 88123, and 604 …": the first digits were the ones of the invoice.
  return !new RegExp(PHONE_WORD, 'i').test(between) && !/\d{4}/.test(between);
}

/**
 * Whether a message is nothing but a phone number with a name, a greeting or an e-mail address around it. "Sizes 1200 800
 * 750" is something else. Only what follows our own question or invitation is read this way.
 * @param {string} before @param {string} found @param {string} after
 */
function isWholeAnswer(before, found, after) {
  const rest = `${before} \u0001 ${after}`.replace(AROUND, ' ').replace(/[^\p{L}\p{M}\p{N}'. -]+/gu, ' ')
    .replace(/(?:^|\s)[.'-]+(?=\s|$)/g, ' ').trim();
  // A name in small letters is one only next to digits that are dialled like a phone number.
  return rest === '' || leadingName(rest, { capitals: !/^\W*0/.test(found), whole: true }) !== '';
}

/** A number as the person wrote it, with its country code. @param {string} phone digits @param {string} typed */
function shownNumber(phone, typed) {
  const groups = typed.replace(/[^\d]+/g, ' ').trim().split(' ');
  // Without the zero that is not dialled after a country code, and without a code that was typed.
  let national = groups.join(' ');
  while (national && !phone.endsWith(national.replace(/ /g, ''))) national = national.slice(1).trim();
  const code = phone.slice(0, phone.length - national.replace(/ /g, '').length);
  return code && national ? `+${code} ${national}` : formatPhone(phone);
}

/**
 * Contact details in a message. Digits are a phone number only when they are certainly meant as one: they begin with "+"
 * or "00", a phone word stands directly before them, or they are the whole answer to our question for a number. Sizes,
 * times, prices, dates and order numbers look the same, and a wrong guess writes to a stranger.
 *
 * After our own question for a number (`expected`) every number that can exist is a guess, whatever stands around it:
 * nobody uses a guess before the person has said "yes" to it.
 * @param {string} message
 * @param {{ normalizePhone?: NormalizePhone, expected?: boolean, numberExpected?: boolean }} [options]
 *   `expected`: contact details were asked for, so weaker signs of a name are enough. `numberExpected`: they were only
 *   invited ("or leave your number"), which says something about digits, but nothing about names
 * @returns {Contact}
 */
export function extractContact(message, {
  normalizePhone = basicPhone, expected = false, numberExpected = expected,
} = {}) {
  const text = normalizeText(message).replace(/\(0\)/g, '');
  const email = EMAIL.exec(text)?.[0].replace(/^[.'-]+/, '').toLowerCase() ?? null;
  let rest = text.replace(new RegExp(EMAIL.source, 'g'), '\u0001').replace(/\bhttps?:\/\/\S+/gi, ' ');

  /** @type {string | null} */
  let phone = null;
  /** @type {Contact['guess']} */
  let guess = null;
  let badPhone = false;
  let typed = '';
  let amongWords = false;
  rest = rest.replace(PHONE, (found, offset, whole) => {
    const digits = found.replace(/\D/g, '');
    const before = whole.slice(0, offset);
    const after = whole.slice(offset + found.length);
    const plus = /^\(?\+/.test(found.trim());
    // The numbers of invoices and tickets may begin with 00, but never with a plus.
    if (DATE_OR_SIZE.test(found) || TIMES.test(found) || (!plus && isDocumentNumber(before))) return found;
    const saysIt = plus || (saysCountry(found) && digits.startsWith('00') && digits.length >= 10);
    const isSure = saysIt || ANNOUNCED.test(before.replace(/\s+/g, ' ')) || ANNOUNCED_AFTER.test(after)
      || (numberExpected && isWholeAnswer(before, found, after));
    if (!isSure && (!expected || MEASURED.test(before) || UNIT_AFTER.test(after))) return found;
    const usable = normalizePhone(found.trim());
    if (expected || (isSure && !usable)) typed ||= found.trim();
    if (!usable && !isSure) return found;
    if (!usable) badPhone = true;
    else if (saysIt) phone ??= usable;
    else if (!guess) {
      amongWords = !isSure;
      const others = `${before} ${after}`.replaceAll('\u0001', ' ').replace(/\s+/g, ' ').trim();
      guess = {
        phone: usable, shown: shownNumber(usable, found), typed: found.trim(),
        rest: expected && !isWholeAnswer(before, found, after) ? others : '',
      };
    }
    return '\u0001';
  });
  const hasContact = rest.includes('\u0001');
  return {
    phone, guess: phone ? null : guess, email, name: findName(text, rest, { expected, hasContact, amongWords }), typed,
    badPhone: badPhone && !phone && !guess,
  };
}

/* -------------------------------------------------------------------------------------------- offerings */

const FILLER = new Set(`a an and are as at be by can custom do for from get got have how i in is it made make me my
need of on or our please some that the their them there these this to us want we what when where which will with you
your order buy price cost much long service services does did would could should may might if about any its into not
no quote like know tell say hi hello hey thanks`.split(/\s+/));

/** Too general to name an offering, but telling in a question to the knowledge base. */
const TELLING = new Set(['quote', 'price', 'cost', 'buy', 'custom', 'service', 'services']);

/** Languages written without spaces: words cannot be told apart, so whole names are searched as text. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}]/u;

/** Words in lower case without accents. @param {string} text @returns {string[]} */
function wordsOf(text) {
  return normalizeText(text).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The word and the singular forms it can have. @param {string} word @returns {string[]} */
function forms(word) {
  const out = [word];
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) out.push(word.slice(0, -1));
  if (word.length > 4 && word.endsWith('ies')) out.push(`${word.slice(0, -3)}y`);
  if (word.length > 4 && /(?:s|x|z|ch|sh|o)es$/.test(word)) out.push(word.slice(0, -2));
  if (word.length > 4 && word.endsWith('ves')) out.push(`${word.slice(0, -3)}f`, `${word.slice(0, -3)}fe`);
  return out;
}

/** @param {string} a @param {string} b @returns {boolean} the same word, one of them maybe in the plural */
function sameWord(a, b) {
  const other = forms(b);
  return forms(a).some((form) => other.includes(form));
}

/** @param {string[]} words @param {string[]} phrase @returns {boolean} the phrase occurs as consecutive words */
function hasPhrase(words, phrase) {
  if (phrase.length === 0) return false;
  return words.some((_, i) => phrase.every((part, k) => i + k < words.length && sameWord(words[i + k], part)));
}

/**
 * Offerings a message talks about, by the words of their name or key, else by tag. Names beat tags, so "oak dining
 * table" means the tables although shelves are tagged "oak" too; and of "dining table" and "coffee table" only the one
 * that explains more of the message is meant.
 * @param {string} text
 * @param {readonly Offering[]} offerings
 * @returns {Offering[]} those that fit equally well
 */
export function matchOfferings(text, offerings) {
  const words = wordsOf(text);
  const flat = normalizeText(text).toLowerCase();
  const named = offerings.map((offering) => {
    const own = [...wordsOf(offering.name), ...wordsOf(offering.key)].filter((w) => w.length > 2 && !FILLER.has(w));
    const hits = words.flatMap((word, i) => (own.some((w) => sameWord(word, w)) ? [i] : []));
    const name = normalizeText(offering.name).toLowerCase();
    return { offering, hits, whole: UNSPACED.test(name) && flat.includes(name) };
  }).filter(({ hits, whole }) => whole || hits.length > 0);
  if (named.length === 0) {
    return offerings.filter((offering) => offering.tags.some((tag) => hasPhrase(words, wordsOf(tag))));
  }
  return named.filter(({ hits, whole }) => whole || !named.some((other) => (
    other.hits.length > hits.length && hits.every((i) => other.hits.includes(i))
  ))).map(({ offering }) => offering);
}

/* ---------------------------------------------------------------------------------------------- phrases */

const OPT_OUT = any([
  raw`^(?:please )?(?:stop|unsubscribe|opt[ -]?out)(?: (?:all|now|it|please|this|these|me|messages|updates|texts`
    + raw`|(?:sending|messaging|texting)(?: me)?(?: (?:any |more |any more )?(?:messages|updates|texts))?))*$`,
]);

/** Words of politeness and impatience around a wish. A sentence must be complete with them: "don't write to me before
 * Friday" is not the end of all messages. */
const POLITE = raw`(?:(?:hi|hello|hey|ok|okay|thanks|thank you|no|please|pls|just|now|and|so|kindly|you|can you`
  + raw`|could you|would you|will you|i want you to|i would like you to|i'd like you to|i said|i asked you to) )*`;
const AT_ONCE = raw`(?: (?:again|any ?more|ever|now|please|pls|immediately|right now|right away|at once|at all|thanks`
  + raw`|thank you|on here|here|on whats ?app|by whats ?app|on this number|from now on|in (?:the )?future`
  + raw`|with (?:these|this|your|the|any|more|all) (?:messages|updates|texts|spam|stuff)))*`;
const NEVER = raw`(?:do not|don't|dont|never)(?: ever)?`;
/** "Messages about my order", but not "about my order to my old number". */
const NEWS = raw`(?:any |anymore |more |these |those |your |the |such |further |all |all of |whats ?app |text |sms )*`
  + raw`(?:messages|msgs|updates|texts|notifications|spam|whats ?apps)`
  + raw`(?: about (?!.*\b(?:but|except|only|until|till|before|unless|to|if|when)\b).{1,40})?`;
/** Phoning is something else: "stop calling me" gets the hint how to end the messages. */
const LEAVE_ME = any([
  raw`^${POLITE}stop (?:contacting|messaging|texting|spamming|bothering|writing(?: to)?) (?:me|us)${AT_ONCE}$`,
  raw`^${POLITE}(?:remove|delete|take) (?:me|us|my (?:phone |mobile |whats ?app )?number) (?:from|off) `
    + raw`(?:your|the|this|all|any) (?:mailing |contact |whats ?app )?lists?${AT_ONCE}$`,
  raw`^${POLITE}remove (?:me|us)${AT_ONCE}$`,
  raw`^${POLITE}(?:remove|delete|erase) my (?:phone |mobile |whats ?app )?number${AT_ONCE}$`,
  raw`^${POLITE}${NEVER} (?:contact|message|text|write(?: to)?|spam) (?:me|us)${AT_ONCE}$`,
  raw`^${POLITE}(?:${NEVER} send|stop sending) (?:me |us )?${NEWS}${AT_ONCE}$`,
  raw`^${POLITE}stop (?:with )?${NEWS}${AT_ONCE}$`,
  raw`^${POLITE}no (?:more|further) ${NEWS}(?: from you)?${AT_ONCE}$`,
  raw`^${POLITE}i (?:do not|don't|dont|no longer) want (?:to (?:get|receive|have) )?${NEWS}(?: from you)?${AT_ONCE}$`,
  raw`^${POLITE}i (?:do not|don't|dont|no longer) want (?:to hear from you|to be (?:contacted|messaged|texted))`
    + raw`${AT_ONCE}$`,
  raw`^${POLITE}(?:unsubscribe(?: me| us)?|opt(?: me| us)? out)(?: (?:from|of) (?:${NEWS}`
    + raw`|(?:all |any |the |your |this |these )*(?:(?:mailing |contact |message |whats ?app )?lists?|newsletters?|marketing|whats ?app)`
    + raw`|these|this|everything|all|all of (?:this|these|it)|it|you|\u0002))?${AT_ONCE}$`,
]);
/** "Opt me out of the extended warranty": the end of something, but not of the messages. */
const OUT_OF_SOMETHING = /\b(?:unsubscribe(?: me| us)?|opt(?: me| us)? out) (?:from|of) \S/;
/** The one word as a sentence of its own. */
const JUST_STOP = new RegExp(raw`^${POLITE}stop${AT_ONCE}$`);
/** A question that is a request all the same: "Can you stop messaging me?" */
const REQUEST = /\b(?:can|could|would|will) you\b|\bplease\b|\bpls\b/;
/** Sentences next to "stop …" that want something from us, or that name the way messages may come. */
const WANTS_MORE = any([
  raw`\?\s*$`, raw`\bplease\b|\bpls\b`, raw`\bwhats ?app\b|\btext(?:s|ing)?\b|\bsms\b`,
  raw`^(?:just |but |and |instead |rather |only )*(?:send|tell|give|let|use|call|phone|ring|write|e-?mail|reply|answer`
    + raw`|confirm|deliver|ship|cancel|change|show|help|contact)\b`,
  raw`\b(?:i|we) (?:want|need|would like|'d like)\b(?! (?:you to |this to |it to )?stop)|\bi'd like\b`,
  raw`^(?:when|where|what|why|how|who|which|is|are|do|does|did|can|could|will|has|have)\b`,
]);
/** "Please stop" next to these may mean the work or the calls, not the messages. */
const ABOUT_WORK = /\b(?:order|orders|production|work|working|deliver\w*|call|calls|calling|phone|cancel\w*)\b/;
/** "I never signed up for texts" wants nothing. */
const NEVER_AGREED = raw`\b(?:never|not|didn't|don't|haven't)\b.{0,20}\b(?:sign(?:ed)?|ask(?:ed)?|agreed?|want(?:ed)?`
  + raw`|subscribed?)\b`;

const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{fe0f}\u{200d}\u{20e3}]+/gu;

/**
 * The sentences of a message with their closing marks, without emoji, quotes and commas.
 * @param {string} flat lower case @returns {{ text: string, asks: boolean }[]} `asks`: ends with a question mark
 */
function sentencesOf(flat) {
  return [...flat.replace(EMOJI, ' ').matchAll(/([^.!?;\n]+)([.!?;\n]*)/g)].map(([, body, mark]) => ({
    text: body.replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim(), asks: mark.includes('?'),
  })).filter(({ text }) => text !== '');
}

/**
 * Somebody who wants no more messages: one of the words WhatsApp users know ("stop"), or a sentence that says it.
 * A message that also asks for something is left to the person: ending the updates of somebody who waits for an order
 * cannot be taken back by us.
 * @param {string} flat lower case @param {string} business name of the business: "unsubscribe from Oak & Co"
 * @returns {{ optOut: boolean, rest: string, other: boolean }} `rest`: with a sentence that says it, what else the
 *   message wants; `other`: the end of something else is meant
 */
function readOptOut(flat, business) {
  const [name] = sentencesOf(normalizeText(business).toLowerCase().replace(/[.!?;]/g, ' '));
  const sentences = sentencesOf(flat).map(({ text, asks }) => ({
    text: name ? ` ${text} `.replace(` ${name.text} `, ' \u0002 ').trim() : text, asks,
  }));
  /** @param {{ text: string, asks: boolean }} sentence */
  const counts = ({ text, asks }) => !asks || REQUEST.test(text);
  if (sentences.length === 1 && OPT_OUT.test(sentences[0].text) && counts(sentences[0])) {
    return { optOut: true, rest: '', other: false };
  }
  const clear = sentences.filter((sentence) => LEAVE_ME.test(sentence.text) && counts(sentence));
  const bare = sentences.filter((sentence) => JUST_STOP.test(sentence.text) && counts(sentence));
  // "No more updates?" is a question about them, but as little a matter of its own as the request itself.
  const others = sentences.filter(({ text }) => !LEAVE_ME.test(text) && !JUST_STOP.test(text) && !OPT_OUT.test(text));
  const more = others.filter(({ text, asks }) => (
    WANTS_MORE.test(asks ? `${text}?` : text) && !new RegExp(NEVER_AGREED).test(text)));
  const mentioned = clear.length > 0 || bare.length > 0 || sentences.some(({ text }) => LEAVE_ME.test(text));
  const optOut = more.length === 0
    && (clear.length > 0 || (bare.length > 0 && !others.some(({ text }) => ABOUT_WORK.test(text))));
  const rest = more.map(({ text, asks }) => (asks ? `${text}?` : text)).join('. ');
  return {
    optOut, rest: mentioned && !optOut ? rest : '',
    other: !optOut && sentences.some(({ text }) => OUT_OF_SOMETHING.test(text) && !LEAVE_ME.test(text)),
  };
}

/** Mentions the end of messages without being clear enough to act on. */
const ABOUT_STOPPING = any([
  raw`\b(?:stop(?! by\b)|cease|no more)\b.{0,30}\b(?:messag\w*|contacting|text(?:s|ing)|writing|call(?:s|ing)|spam\w*`
    + raw`|updates?|notifications?|bothering)\b`,
  raw`\b(?:unsubscrib\w*|opt(?:ing|ed)?[ -]?out|spam(?:ming)?)\b`,
  raw`\b(?:remove|delete) me\b|\btake me off\b|\bleave me alone\b`,
]);
/** Weaker: often about something else, so only a message that nothing else explains is taken this way. */
const MAYBE_STOPPING = any([
  raw`\b${NEVER} (?:message|text|contact|write(?: to)?|send|call|bother|disturb) (?:me|us)\b`,
  raw`\b(?:remove|delete|erase) my (?:phone |mobile |whats ?app )?number\b|\bhear from you any ?more\b|\bblock me\b`,
  raw`(?:\b(?:please|to|must|should|just|now|you)|,) stop$|^stop\b(?! (?:by|my order|the order|production)\b)`,
]);

/** The explicit way back after "stop". */
const OPT_IN = any([
  raw`^(?:please )?(?:start|unstop|subscribe|resume|opt[ -]?in)(?: (?:again|now|please|it|me|messages|updates|texts`
    + raw`|(?:sending|messaging|texting)(?: me)?(?: (?:messages|updates|texts))?))*$`,
]);

/** Words that may stand between "talk" and "a person". */
const LINK = raw`(?:(?:to|with|a|an|the|one of|your|you|some|real|live|actual|human|me|us|through|speak|talk|chat`
  + raw`|directly|over|in|touch|contact)\s+){0,7}`;
const HUMAN = raw`(?:human(?: being)?|agent|person|representative|rep|operator|staff member|team member|manager`
  + raw`|(?:member of|someone (?:from|in|on)|person (?:from|in|on)) (?:the |your )?(?:staff|team)`
  + raw`|customer (?:service|support|care)|support team)`;
const ANYBODY = raw`(?:${HUMAN}|humans|agents|people|someone|somebody|anyone|anybody|staff|owner|your team)`;
const HANDOFF = any([
  raw`\b(?:talk|speak|chat|connect|transfer|put|switch|reach|contact|touch)\s+${LINK}${ANYBODY}\b`,
  raw`\b(?:get|give|want|need|prefer|like|have)\s+${LINK}${HUMAN}\b`,
  raw`\b(?:is|are) there (?:any|some|a |an )\s*(?:real |live )?(?:person|people|human|humans|agent|one|body)\b`,
  raw`\b(?:can|could|will|would) (?:someone|somebody|anyone|a person|a human) (?:please )?`
    + raw`(?:call|help|contact|assist|phone|ring|talk|speak)\b`,
  raw`\bcall me(?: back)?(?=$|[.,!?]| (?:now|today|tonight|tomorrow|later|please|asap|at|on|when|about|if|to|or|via|by`
    + raw`|in|this|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b| \+?\(?\d)`,
  raw`\bcall ?back\b`,
  raw`\brepresentative\b`,
], 'g');
const BARE_PERSON = /^(?:a |an |the )?(?:real |live |actual )?(?:human|agent|person|representative|rep|operator)$/;
/** "Price per person", "an estate agent", "visit you in person". */
const OTHER_PERSON = any([
  raw`\b(?:for|per|each|every|another|estate|travel|cleaning|in|by|as) (?:a |an |one |the )?`
    + raw`(?:person|people|agent|human|someone|somebody|anyone)\b`,
], 'g');
const IDENTITY = any([
  raw`\bare you (?:a |an )?(?:real|human|person|bot|robot|machine|ai|automated|chatbot|computer)\b`
    + raw`(?: (?:person|human))?`,
  raw`\bam i (?:talking|speaking|chatting) (?:to|with) (?:a |an )?(?:real |actual |live )?`
    + raw`(?:person|human|bot|robot|machine|ai|computer)\b`,
  raw`\bis this (?:a |an )?(?:bot|robot|chatbot|real person|human|person|automated|ai)\b`,
  raw`^who are you\??$`,
]);

const PARCEL = '(?:order|orders|package|parcel|delivery|shipment)';
const TRACKING = any([
  raw`\btrack(?:ing)?\b.{0,20}\b(?:${PARCEL}|code|number|link|status|purchase)\b`,
  raw`\b${PARCEL} (?:tracking|status)\b`,
  raw`^(?:please )?track(?:ing)?(?: it| this)?\W*$`,
  raw`\bwhere(?:'s| is| are|s)? (?:my|our|the) (?:\w+ )?(?:${PARCEL}|stuff)\b`,
  raw`\bstatus (?:of|on|for) (?:my|our|the|an|this) (?:\w+ )?${PARCEL}\b`,
  raw`\b(?:check|follow|find|see|update|news) (?:up )?(?:on )?(?:my|our) ${PARCEL}\b`,
  raw`\b(?:has|is|when will|when does|did) (?:my|our) ${PARCEL}\b.{0,20}`
    + raw`\b(?:ship|shipped|arrive|arrived|arriving|come|coming|ready|sent|delivered|left|on its way)\b`,
]);

/** Stands directly before a wish: "I do not want to …". "I don't know which … to buy" is still a wish. */
const NEGATED = any([
  raw`\b(?:not|never|don't|dont|didn't|no longer|won't|cancel|isn't|aren't)\s+`
    + raw`(?!(?:know|see|mind|understand|sure)\b)(?:[\w']+\s+){0,3}$`,
]);

const HOW_MUCH = raw`\bhow much\b(?! (?:time|longer|notice|space|room|experience|work|weight|does it weigh))`;

/** @type {{ kind: InterestKind, explicit: boolean, pattern: RegExp }[]} most binding first */
const BUYING = [
  {
    kind: 'order',
    explicit: true,
    pattern: any([
      raw`\b(?:place|make|put in|start|submit) (?:an? |my |the )?(?:new )?order\b`,
      raw`\b(?:to|can i|can we|could i|could we|do i|i'll|we'll|i will|let me|let's|may i) `
        + raw`(?:please |just |also |now |even )?(?:pre-?)?order\b(?! (?:status|number|code|tracking))`,
      raw`(?<!\b(?:in|my|your|the|an|this|that|working|short) )\border (?:an?|one|two|three|four|some|this|these|\d+)\b`
        + raw`(?! (?:days?|weeks?))`,
      raw`\b(?:buy|buying|purchasing)\b`,
      raw`(?<!\b(?:my|the|your|a|after|of|this|last|previous) )\bpurchase\b`,
      raw`(?<!\b(?:a|the|this|my|your|good|comic) )\bbook (?:an?|me|us|in|now|your|the|my|it|this)\b`,
      raw`\bto book(?! (?:shel|case|end))\b`,
      raw`^book(?:ing)?\W*$`,
      raw`\b(?:make|like|want) a (?:booking|reservation)\b`,
    ], 'g'),
  },
  {
    kind: 'quote',
    explicit: true,
    pattern: any([raw`\b(?:quote|quotes|quotation)\b`, raw`\b(?:an|price|cost|free|rough) estimate\b`], 'g'),
  },
  { kind: 'quote', explicit: false, pattern: any([raw`\bprices? (?:for|of|on)\b`, HOW_MUCH], 'g') },
  { kind: 'inquiry', explicit: true, pattern: /\binterested in\b/g },
];
const WISH = any([
  raw`\b(?:need|want|looking for|after|would like|i'd like|we'd like|searching for|in the market for|commission`
    + raw`|build me|make me)\b`,
], 'g');

const PLACE = '(?:shop|store|office|workshop|showroom|studio)';
const HOURS = any([
  raw`\b(?:opening|open|business|working|office|shop|store|your) (?:hours|times?)\b`,
  raw`^(?:the )?hours\W*$`,
  raw`\bwhat(?:'s| are)? (?:your |the )?hours\b`,
  raw`\b(?:when|what time|until when|till when|how late|how early) (?:do|are|does|is|will|can) `
    + raw`(?:you|(?:the|your) \w+) (?:\w+ )?(?:open|close|closed|opening|closing)\b`,
  raw`\b(?:are|is|will) (?:you|(?:the|your) ${PLACE}|it) (?:be )?(?:still )?(?:open|closed)\b`,
  raw`\bopen (?:on|at|now|today|tomorrow|tonight|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekends?)\b`,
]);
const LOCATION = any([
  raw`\bwhere (?:are|r) you\b(?! (?:ship|deliver|get|from))`,
  raw`\bwhere(?:'s| is) (?:your|the) (?:${PLACE}|place)\b`,
  raw`\b(?:your|the|shop|store) (?:address|location|phone|telephone|number|e-?mail|contact)\b`,
  raw`\bcontact (?:details|info|information|you|us)\b`,
  raw`\b(?:reach|call|phone|e-?mail|visit|find) you\b`,
  raw`\bhow (?:do|can) i get (?:there|to you)\b|\bdirections\b`,
  raw`^(?:address|location|contact|phone|phone number|e-?mail)\W*$`,
  raw`\bvisit (?:your|the) ${PLACE}\b`,
]);
const PRICE = any([
  raw`\b(?:price|prices|pricing|priced|costs?|fees?|expensive|cheap|cheaper|cheapest)\b`,
  raw`\byour rates?\b|\bwhat do you charge\b`,
  HOW_MUCH,
]);
const LEAD_TIME = any([
  raw`\blead ?times?\b|\bturnaround\b|\bdelivery times?\b|\bhow (?:soon|quickly|fast)\b|\bhow much (?:time|longer)\b`,
  raw`\bhow long (?:does|do|will|would|until|till|before|to|for|is the (?:wait|lead|delivery)|it takes)\b`,
  raw`\bhow many (?:days|weeks|months|hours) (?:does|do|will|would|until|to|for|is)\b`,
  raw`\bwhen (?:can|could|will|would) (?:i|we|you|it|they) .{0,40}`
    + raw`\b(?:get|have|receive|ready|deliver|delivered|done|finish|finished)\b`,
]);
const OFFERINGS = any([
  raw`\bwhat (?:\w+ )?(?:do|can|does|are) (?:you|your (?:company|shop|store|business)) (?:guys )?`
    + raw`(?:offer|offering|sell|selling|make|do|provide|have|build)\b`,
  raw`\bwhat (?:products|services|kinds?|types?|options|items)\b|\bwhat(?:'s| is) available\b`,
  raw`\b(?:your|all|full|see|show me|list) (?:your |the )?`
    + raw`(?:products?|services?|offerings?|catalog(?:ue)?|range|menu|options)\b`,
  raw`^(?:products?|services?|offerings?|catalog(?:ue)?|menu|options)\W*$`,
]);

const GREETING = any([
  raw`^(?:hi|hiya|hello|hey|heya|howdy|greetings|hola|salam|namaste|yo|good (?:morning|afternoon|evening|day))\b`,
]);
const GREETING_REST = any([
  raw`\b(?:hi|hiya|hello|hey|heya|yo|hola|salam|namaste|greetings|howdy|there|good|morning|afternoon|evening|day|how`
    + raw`|are|you|doing|today|all|everyone|team|is|anyone|anybody|here|home|online|around|i|have|got|a|quick`
    + raw`|questions?|some|can|could|help|me|please|need|want|to|ask|something|it's|its|im|i'm|and|nice|meet|your|sir`
    + raw`|madam|folks|guys)\b`,
], 'g');
const THANKS = /\b(?:thanks|thank you|thank u|thx|ty|cheers|much appreciated|appreciate it)\b/;
const BYE = any([
  raw`^(?:ok |okay |thanks |thank you |great )*(?:bye|goodbye|good ?bye|bye bye|see you|see ya|cya|good night|take care`
    + raw`|have a (?:good|nice|great) (?:day|one|evening|weekend))\b`,
]);
const ACK = any([
  raw`^(?:ok|okay|k|yes|yeah|yep|yup|sure|no|nope|great|perfect|cool|nice|awesome|alright|all right|got it|sounds good`
    + raw`|fine|good|super|excellent|understood|i see|will do|no problem)`
    + raw`(?: (?:ok|okay|great|then|good|perfect|cool))*$`,
]);
const DECLINE = any([
  raw`^(?:no|nope|nah|not now|not yet|not really|later|maybe later|skip|cancel|never ?mind|forget it|no need|pass)\b`,
  raw`\b(?:rather not|prefer not|(?:don't|do not) want to (?:share|give|say|leave)|won't (?:share|give)`
    + raw`|not comfortable)\b`,
]);

/**
 * @param {string} flat @param {RegExp} pattern with the g flag
 * @returns {boolean} whether it matches somewhere without a "not" in front
 */
function wants(flat, pattern) {
  for (const match of flat.matchAll(pattern)) {
    const clause = flat.slice(0, match.index).split(/[.!?;]|, /).at(-1) ?? '';
    if (!NEGATED.test(clause)) return true;
  }
  return false;
}

/** @param {string} flat @param {Offering[]} mentioned @returns {{ kind: InterestKind, explicit: boolean } | null} */
function buyingIntent(flat, mentioned) {
  const rule = BUYING.find(({ pattern }) => wants(flat, pattern));
  if (rule) return { kind: rule.kind, explicit: rule.explicit };
  return mentioned.length > 0 && wants(flat, WISH) ? { kind: 'inquiry', explicit: true } : null;
}

/**
 * @param {string} flat @param {Offering[]} mentioned
 * @returns {Intent}
 */
function topicOf(flat, mentioned) {
  if (IDENTITY.test(flat)) return 'identity';
  if (HOURS.test(flat)) return 'hours';
  if (LEAD_TIME.test(flat)) return 'lead_time';
  if (PRICE.test(flat)) return 'price';
  if (LOCATION.test(flat)) return 'location';
  if (OFFERINGS.test(flat)) return 'offerings';
  return mentioned.length > 0 ? 'offering' : 'unknown';
}

/** @param {string} flat @returns {Intent} */
function smallTalk(flat) {
  const bare = flat.replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (BYE.test(bare)) return 'bye';
  if (THANKS.test(bare) && bare.split(' ').length <= 10) return 'thanks';
  if (GREETING.test(bare) && bare.replace(GREETING_REST, '').trim().split(/\s+/).filter(Boolean).length <= 1) {
    return 'greeting';
  }
  return ACK.test(bare) ? 'ack' : 'unknown';
}

/**
 * Work out what a message is about.
 * @param {string} text
 * @param {{ channel?: 'web' | 'whatsapp', state?: Partial<ConversationState>, offerings?: readonly Offering[],
 *   normalizePhone?: NormalizePhone, orderExists?: (code: string) => boolean, numberInvited?: boolean,
 *   business?: string, ownPhone?: string | null }} [context]
 *   `numberInvited`: our last message offered to leave a number; `business`: its name; `ownPhone`: digits of the number
 *   the message comes from
 * @returns {IntentResult}
 */
export function detectIntent(text, {
  channel = 'web', state = {}, offerings = [], normalizePhone, orderExists = () => false, numberInvited = false,
  business = '', ownPhone = null,
} = {}) {
  const lines = normalizeText(text).toLowerCase();
  const flat = lines.replace(/\s+/g, ' ').trim();
  const bare = flat.replace(EMOJI, ' ').replace(/^[\s.!?,'"-]+|[\s.!?,'"-]+$/g, '');
  const awaitingContact = state.awaiting === 'contact' || state.awaiting === 'phone_check';

  const mentioned = matchOfferings(text, offerings);
  const buying = buyingIntent(flat, mentioned);
  const contact = extractContact(text, {
    normalizePhone, expected: awaitingContact, numberExpected: awaitingContact || numberInvited,
  });
  const reachable = Boolean(contact.phone || contact.guess || contact.email);
  const { sure, maybe } = findOrderCodes(text);
  const aboutTracking = TRACKING.test(flat);

  /** @type {Omit<IntentResult, 'intent'>} */
  const base = {
    text,
    codes: aboutTracking || state.awaiting === 'order_code' ? [...sure, ...maybe]
      : [...sure, ...maybe.slice(0, 10).filter(orderExists)],
    contact,
    buying: buying?.kind ?? null,
    explicit: buying?.explicit ?? false,
    offering: mentioned.length === 1 ? mentioned[0] : null,
    mentioned,
    besides: '',
    forTeam: false,
  };
  /** @param {Intent} intent @returns {IntentResult} */
  const result = (intent) => ({ intent, ...base });

  const stopping = channel === 'whatsapp' ? readOptOut(lines, business) : { optOut: false, rest: '', other: false };
  // "Stop writing here, my new number is …": who gives a new number wants messages, only somewhere else.
  const number = contact.phone ?? contact.guess?.phone ?? (contact.badPhone ? '?' : null);
  const movesOn = number !== null && number !== ownPhone
    && (stopping.optOut || ABOUT_STOPPING.test(bare) || MAYBE_STOPPING.test(bare));
  if (stopping.optOut && !movesOn) return result('opt_out');
  if (channel === 'whatsapp' && OPT_IN.test(bare)) return result('opt_in');

  const asked = BARE_PERSON.test(bare.replace(/ ?please$/, ''))
    || wants(flat.replace(OTHER_PERSON, ' ').replace(IDENTITY, ' '), HANDOFF);
  // "Sure, call me on +1 555 …" answers our own question for a number; it is not a request for a person.
  const answersUs = awaitingContact && reachable && /\bcall(?:ing)? ?(?:me|back)\b/.test(flat);
  if (asked && !answersUs) return result('handoff');

  if (channel === 'whatsapp' && (movesOn || stopping.rest || stopping.other || ABOUT_STOPPING.test(bare))) {
    return { ...result('stop_unclear'), besides: stopping.rest, forTeam: movesOn || stopping.other };
  }
  if (base.codes.length > 0 || aboutTracking) return result('track_order');
  if (reachable && awaitingContact) return result('contact');

  const topic = topicOf(flat, mentioned);
  if (topic !== 'unknown' && !(topic === 'offering' && buying)) return result(topic);
  if (buying) return result('buy');
  if (reachable) return result('contact');
  if (awaitingContact && DECLINE.test(bare)) return result('decline');
  const talk = smallTalk(flat);
  return result(channel === 'whatsapp' && talk === 'unknown' && MAYBE_STOPPING.test(bare) ? 'stop_unclear' : talk);
}

/* ---------------------------------------------------------------------------------------------- answers */

/** Begins every answer that is none. */
export const UNSURE = "I'm not sure about that one.";

/** Without a real answer the visitor is offered a person or a call back, never a guess. */
const OFFER_PERSON = 'I can bring in someone from our team: just say "talk to a person", '
  + 'or leave your number or e-mail and we will get back to you.';

/** @param {string[]} parts @returns {string} `a, b and c` */
function listText(parts) {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * @param {Offering} offering @param {SiteConfig} config
 * @returns {string} e.g. `from $450`; '' when nothing is known about the price
 */
export function priceText(offering, { business }) {
  const money = formatMoney(offering.priceFrom, business.currency, business.locale);
  const note = offering.priceNote;
  if (!money || !note) return money || note;
  return /^(?:from|starting|starts|around|about|approx|ab|à partir|desde|a partir|dès)\b/iu.test(note)
    ? `${note} ${money}` : `${money} (${note})`;
}

/** @param {Offering} offering @param {SiteConfig} config @returns {string} one line without the description */
function offeringLine(offering, config) {
  const price = priceText(offering, config);
  const facts = [price, offering.leadTime && `usual lead time ${offering.leadTime}`].filter(Boolean);
  return `${offering.name}${facts.length > 0 ? `: ${facts.join(', ')}` : ''}.`;
}

/** @param {readonly Offering[]} offerings @param {SiteConfig} config */
const bullets = (offerings, config) => (
  offerings.map((o) => `• ${offeringLine(o, config).replace(/\.$/, '')}`).join('\n')
);

/** @param {SiteConfig} config @returns {string} '' when no contact detail is configured */
function contactText({ business }) {
  return [
    business.address && `Address: ${business.address}`,
    business.phone && `Phone: ${business.phone}`,
    business.whatsappNumber && `WhatsApp: https://wa.me/${business.whatsappNumber}`,
    business.email && `E-mail: ${business.email}`,
  ].filter(Boolean).join('\n');
}

/**
 * The knowledge base answer that really fits: the article must contain most of the visitor's own words, or be rated
 * as good by the search (scores are 0–1).
 * @param {string} text
 * @param {readonly KbHit[]} hits best first
 * @returns {KbHit | null}
 */
export function bestKbHit(text, hits) {
  const asked = [...new Set(wordsOf(text))].filter((w) => w.length > 2 && (!FILLER.has(w) || TELLING.has(w)));
  if (asked.length === 0) return null;
  /** @param {string} a @param {string} b */
  const related = (a, b) => sameWord(a, b) || (Math.min(a.length, b.length) >= 6
    && Math.abs(a.length - b.length) <= 4 && (a.startsWith(b) || b.startsWith(a)));
  /** @type {KbHit | null} */
  let best = null;
  let bestShare = 0;
  for (const hit of hits) {
    const question = wordsOf(hit.question);
    const answer = wordsOf(hit.answer);
    const points = asked.reduce((sum, word) => sum
      + (question.some((w) => related(w, word)) ? 1 : answer.some((w) => related(w, word)) ? 0.5 : 0), 0);
    if (points / asked.length > bestShare) {
      best = hit;
      bestShare = points / asked.length;
    }
  }
  if (bestShare >= 0.6) return best;
  // An article can also be found by its tags, which are not part of the hit; the search counts them in its score.
  return hits.find((hit) => (hit.score ?? 0) > 0.6) ?? null;
}

/** @param {IntentResult} result @param {SiteConfig} config @returns {string} */
function priceReply({ mentioned }, config) {
  if (mentioned.length === 0) return `Here is what we offer:\n${bullets(config.offerings, config)}`;
  const known = mentioned.filter((o) => priceText(o, config) !== '');
  if (known.length === 0) {
    return `We price ${listText(mentioned.map((o) => o.name))} individually. Tell me what you have in mind and we will `
      + 'work out a price for you.';
  }
  return mentioned.length === 1 ? offeringLine(mentioned[0], config) : bullets(mentioned, config);
}

/** @param {IntentResult} result @param {SiteConfig} config @returns {string} '' when no lead time is known */
function leadTimeReply({ mentioned }, config) {
  const known = (mentioned.length > 0 ? mentioned : config.offerings).filter((o) => o.leadTime !== '');
  if (known.length === 0) return '';
  if (known.length === 1) return `Our usual lead time for ${known[0].name} is ${known[0].leadTime}.`;
  return `Our usual lead times:\n${known.map((o) => `• ${o.name}: ${o.leadTime}`).join('\n')}`;
}

/** @param {IntentResult} result @param {SiteConfig} config @returns {string} */
function buyReply({ mentioned }, config) {
  if (mentioned.length > 0) return `Happy to help with that!\n${bullets(mentioned, config)}`;
  return `Happy to help with that! We offer ${listText(config.offerings.map((o) => o.name))}. `
    + 'Tell me what you have in mind.';
}

/** Mentions stopping, but not clearly enough to end the updates of a paying customer. */
export const STOP_HINT = 'Send STOP to end all updates.';

/** @param {string} text one of our messages @returns {boolean} whether it offers to leave a number */
export const invitesNumber = (text) => (
  /\b(?:leave|send) (?:your|a|us your) (?:phone |whats ?app )?number\b/i.test(text));

/**
 * Whether the rules know nothing better than "I'm not sure" for this message.
 * @param {IntentResult} result @param {string} reply what `ruleReply` returned
 */
export const isFallback = (result, reply) => reply.startsWith(UNSURE) && result.intent !== 'stop_unclear';

/**
 * Answer without a model (SPEC §6 stage 5). There is always an answer.
 * @param {IntentResult} result
 * @param {{ config: SiteConfig, kb?: readonly KbHit[] }} facts `kb`: search results for the message, best first
 * @returns {string}
 */
export function ruleReply(result, { config, kb = [] }) {
  const { business, chat, offerings } = config;
  const article = bestKbHit(result.text, kb)?.answer ?? '';
  const unsure = `${UNSURE} ${OFFER_PERSON}`;
  switch (result.intent) {
    case 'stop_unclear':
      return `${STOP_HINT} For anything else I can bring in someone from our team: just say "talk to a person".`;
    case 'greeting':
      return `Hello! I'm ${chat.assistantName} from ${business.name}. How can I help you?`;
    case 'thanks':
      return "You're welcome! Is there anything else I can help you with?";
    case 'bye':
      return `Goodbye, and thank you for contacting ${business.name}!`;
    case 'ack':
      return "Great. Just let me know if there is anything else you'd like to know.";
    case 'identity':
      return `I'm ${chat.assistantName}, the automated assistant of ${business.name}. `
        + 'If you would rather have a person, just say "talk to a person".';
    case 'hours':
      return business.hours
        ? `Our opening hours: ${business.hours}.`
        : article || `I don't have our opening hours at hand. ${OFFER_PERSON}`;
    case 'location': {
      const details = contactText(config);
      if (details) return `Here is how to reach us:\n${details}`;
      return article || `The best way to reach us is right here. ${OFFER_PERSON}`;
    }
    case 'offerings':
      return `Here is what we offer:\n${bullets(offerings, config)}\nWhich one are you interested in?`;
    case 'price':
      return (result.mentioned.length === 0 && article) || priceReply(result, config);
    case 'lead_time':
      return (result.mentioned.length === 0 && article) || leadTimeReply(result, config) || article || unsure;
    case 'offering': {
      if (article) return article;
      const { mentioned } = result;
      if (mentioned.length > 1) return `Here is what we offer:\n${bullets(mentioned, config)}`;
      return `${mentioned[0].description} ${offeringLine(mentioned[0], config)}`.trim();
    }
    case 'buy':
      return (result.mentioned.length === 0 && article) || buyReply(result, config);
    default:
      return article || unsure;
  }
}

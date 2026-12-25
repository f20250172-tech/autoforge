// @ts-check
/**
 * What the answer to "Is … your number?" says (SPEC §15). Only a certain yes uses the number: a wrong guess writes
 * to a stranger, and whoever is asked once more loses nothing.
 */
import { detectIntent, extractContact, normalizeText } from './rules.js';

/** @typedef {import('./rules.js').IntentResult} IntentResult */
/**
 * @typedef {{ kind: 'yes', name: string, rest: string } | { kind: 'withdrawn' | 'wait' | 'corrected' | 'unclear' }}
 *   PhoneAnswer   `rest`: a separate question or wish next to the yes, '' when there is none; `corrected`: the
 *   number is wrong, and the right one is not in the message
 */

/** Whose number it may be called: "that's my work number", but not "that's my neighbour's number". */
const MINE = '(?:right|correct|it|mine|me|my (?:(?:own|new|main|direct|private|personal|business|work|home|office'
  + '|mobile|cell|phone|whats ?app|right|correct) )*(?:number|phone|mobile|cell|cellphone|whats ?app))';
/** Between two words. A question mark ends a yes: "yes? who is this". */
const GAP = '(?![\\p{L}\\p{N}\'])[^\\p{L}\\p{N}?]*';
const AGREES = new RegExp('^[^\\p{L}\\p{N}?]*(?:(?:yes|yeah|yep|yup|y|ok|okay|sure|correct|right|exactly'
  + `|(?:that is|that's|thats|it is|it's|its) ${MINE}|it is(?! ${MINE}))${GAP})+`, 'iu');

/** Parts of a message that only repeat or strengthen the yes. */
const CONFIRMS = new RegExp(`^(?:(?:and|please|pls|thanks|thank you|thx|ty|cheers|very much|so much|a lot|many|yes`
  + '|yeah|yep|ok|okay|sure|exactly|indeed|great|good|perfect|fine|cool|absolutely|definitely|of course|go ahead'
  + '|i agree|agreed|sir|madam|mate|that one|this one'
  + '|sounds good|that works|(?:that is|that\'s|thats) (?:ok|okay|fine|good|great|perfect)'
  + `|(?:that is|that's|thats|it is|it's|its|this is) ${MINE}|my number|my e-?mail(?: address)? is`
  + '|(?:you (?:can|may) )?(?:(?:call|ring|phone|text|message|contact|reach|whats ?app|write(?: to)?) me|call|write)'
  + '(?: back)?'
  + '(?: (?:there|here|now|today|tonight|tomorrow|later|soon|asap|any ?time|on (?:it|that|this)(?: number)?'
  + `|on whats ?app|(?:in the )?(?:morning|afternoon|evening)))*)${GAP})+$`, 'iu');

/** Takes something back or puts it off, whatever the message begins with. */
const NOT_A_YES = new RegExp("\\b(?:no|nope|nah|not|never|nevermind|cannot|dont|doesnt|didnt|isnt|wasnt|cant|wont|but"
  + '|wrong|old|other|another|different|instead|digits?|typos?|mistakes?|mistyped|zero|ends?|ending|change|remove'
  + '|replace|except|unless|maybe|perhaps|wait|hold on|hang on|moment|second|sec|minute|stop|cancel|forget|let me'
  + '|(?:will|gonna|going to) (?:send|give)'
  + "|(?:i|i'll|i'd)\\b[^.?!]{0,25}\\b(?:send|give|type|check|look|prefer|mean|meant))\\b|n't\\b"
  + "|'ll (?:send|give)\\b", 'i');

/** The whole message, without punctuation: the matter ends. */
const WITHDRAWS = new RegExp("^(?:(?:no|nope|please|just|sorry|actually|then|let's) )*(?:stop|cancel|forget|never ?mind"
  + '|leave it|drop it|skip it)(?: (?:it|that|this|all|everything|about|the|my|request|whole|thing|please|then|thanks'
  + '|thank you|sorry|for now))*$', 'i');
const WAITS = new RegExp("\\b(?:wait|hold on|hang on|moment|(?:a|one|just a) (?:second|sec|minute)|let me"
  + ' (?:check|look|see|think)'
  + "|(?:i will|i'll|will|gonna|i'm going to|i am going to) (?:just )?(?:send|give|check|look|get|type))\\b", 'i');
/** About the number itself, with or without "ok" in front. */
const CORRECTS = /\bdigits?\b|\btypos?\b|\bmistyped\b|\bends? (?:in|with)\b|\bending\b|\bwrong number\b/i;
/** The same after "ok" or "right". */
const REFUSES = /\b(?:wrong|old|other|another|different|instead|mistake|change)\b/i;

/** Questions and wishes that are about something else than the number. */
const OTHER_MATTERS = ['hours', 'location', 'price', 'lead_time', 'offerings', 'offering', 'buy', 'identity',
  'track_order', 'handoff'];
const ABOUT_ADDRESS = /\b(?:numbers?|mobile|landline|phone|cell|telephone|e-?mail|call|ring|text)\b/i;
/** "Ok, what do you mean?" asks about our question. */
const PUZZLED = /\b(?:why|whose|you mean|which one|what for|understand)\b/i;

/**
 * @param {string} part @param {Parameters<typeof detectIntent>[1]} context
 * @returns {string} the name, when the part is nothing else
 */
function nameIn(part, context) {
  const bare = part
    .replace(/^(?:(?:and|thanks|thank you|please)\b[^\p{L}]*)+|(?:[^\p{L}]*\b(?:thanks|thank you|please))+$/giu, '')
    .replace(/[^\p{L}\p{M}]+$/u, '').trim();
  const { name } = extractContact(bare, { ...context, expected: true });
  const own = bare.replace(/^(?:my name is|my name's|name is|i am|i'm|im|this is)\s+/i, '');
  if (!name || own !== name.replace(/\.$/, '')) return '';
  const { intent } = detectIntent(own, context);
  return intent === 'unknown' ? name : '';
}

/**
 * @param {IntentResult} result the message @param {string} phone digits of the number we asked about
 * @param {Pick<NonNullable<Parameters<typeof detectIntent>[1]>, 'offerings' | 'normalizePhone'>} context
 * @returns {PhoneAnswer} `unclear` also when the message brings another number, or is about something else
 */
export function readPhoneAnswer({ intent, text, contact }, phone, context) {
  /** @type {PhoneAnswer} */
  const unclear = { kind: 'unclear' };
  if (contact.phone || contact.badPhone || (contact.guess && contact.guess.phone !== phone)) return unclear;
  // The very number we showed, typed once more, is no other digit.
  const plain = normalizeText(text).replace(contact.guess?.typed ?? '', ' ').replace(/\S+@\S+/g, ' , ').trim();
  const agrees = AGREES.test(plain);
  const rest = plain.replace(AGREES, '').trim();
  if (!plain.includes('?') && !contact.email && !OTHER_MATTERS.includes(intent)) {
    const words = (agrees ? rest : plain).replace(/[^\p{L}\p{N}']+/gu, ' ').trim();
    if (WITHDRAWS.test(words)) return { kind: 'withdrawn' };
    if (WAITS.test(plain)) return { kind: 'wait' };
    if (CORRECTS.test(plain) || (agrees && REFUSES.test(plain))) return { kind: 'corrected' };
  }
  if (!agrees || rest.startsWith('?') || /\p{N}/u.test(plain) || NOT_A_YES.test(plain)) return unclear;

  let name = '';
  /** @type {string[]} */
  const asks = [];
  for (const sentence of rest.split(/(?<=[.!?])\s+|\n/).filter((part) => /[\p{L}?]/u.test(part))) {
    const open = sentence.split(/[,;]|\s-\s/).filter((part) => {
      if (!/\p{L}/u.test(part) || CONFIRMS.test(part.trim())) return false;
      const found = nameIn(part.trim(), context);
      name ||= found;
      return !found;
    });
    if (open.length === 0) continue;
    const about = detectIntent(sentence, context);
    const isOther = sentence.includes('?') || about.buying !== null || OTHER_MATTERS.includes(about.intent);
    if (!isOther || ABOUT_ADDRESS.test(sentence) || PUZZLED.test(sentence)) return unclear;
    asks.push(sentence);
  }
  return { kind: 'yes', name, rest: asks.join(' ') };
}

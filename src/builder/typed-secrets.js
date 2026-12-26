// @ts-check
/**
 * Passwords in what a person typed as a wish, a correction or a comment.
 *
 * `secrets.js` finds values that look generated. A password that a person has thought up looks like an ordinary word, so
 * here only its place counts: directly after "password", "key" and the like. That would be far too eager for a file of a
 * project, where such values would be guesses. For a wish it is right: the person is shown the masked wish before
 * anything is built, so a wrong mask costs one correction, and a missed password would be stored for good.
 */

/**
 * Words that say something about a password instead of being one, each compared as a whole and without its case. Everything
 * else is masked, also a word of a dictionary. "admin" and "secret" are missing on purpose: people use them as passwords.
 */
const ORDINARY = new Set(`
  a an the this that these those there my our your his her their its it they he she we you i one some any each every all both either neither none nothing
  to in on at by for from with without of as if when while until after before where which who what how because only just also even
  not no never always often sometimes still now then again already currently too so very more less at-least and or but
  is are be been must should shall can cannot can't could may might will would has have had do does did isn't doesn't
  required needed necessary mandatory optional missing wrong right correct incorrect valid invalid empty blank present absent available unavailable known unknown
  hidden shown visible invisible masked displayed printed stored saved kept hashed salted encrypted decrypted changed changeable reset forgotten lost leaked stolen
  expired renewed replaced removed deleted created generated random chosen picked set unset sent resent mailed emailed entered typed given asked requested checked
  verified confirmed rejected refused accepted allowed forbidden used reused unused unique shared public private protected safe unsafe secure insecure
  strong weak short long longer shorter simple easy hard same different equal identical similar enough good bad ok fine new old
  pressed clicked held read written copied pasted read-only write-only one-time case-sensitive temporary permanent min max minimum maximum
  yes true false null undefined tbd later today tomorrow customers customer visitors users people everybody everyone anybody nobody somebody someone
  required-field text string number value
  der die das ein eine einen dem den des es er sie wir ihr man mein unser nicht kein keine nie immer nur noch schon jetzt zu zum zur im in am an auf bei mit ohne von vom
  für wenn wo wer was wie und oder aber muss soll kann darf wird werden wurde ist sind hat haben mindestens höchstens
  erforderlich nötig notwendig optional pflicht freiwillig falsch richtig leer gültig ungültig sichtbar unsichtbar versteckt verborgen gespeichert verschlüsselt
  geändert änderbar zurückgesetzt vergessen verloren abgelaufen gelöscht erzeugt gesetzt gesendet geschickt eingegeben geprüft erlaubt verboten geheim sicher unsicher
  stark schwach kurz lang länger kürzer gleich dasselbe anders neu alt bekannt unbekannt kunden besucher ja nein
`.trim().split(/\s+/));

/** The words after which a value counts, with what may stand in front of them: `MAIL_PASSWORD`, `smtpPassword`, `API key`, `mapsKey`. */
const LONG_WORD = String.raw`(?:pass(?:word|phrase|code|wort)|passwörter|kennwort|kennwörter|pwd|secret|token)`;
/** Short ones are the end of many others ("monkey", "bypass"), so they need a border or a capital letter in front. */
const SHORT_WORD = String.raw`(?:(?<![\p{L}])(?:[Kk]ey|KEY|[Pp]ass|PASS)|(?<=[a-z\d])(?:Key|Pass))`;
const anyCase = (/** @type {string} */ words) => words.replace(/\\p\{L\}|\p{Ll}/gu, (at) => (at.length > 1 ? at : `[${at}${at.toUpperCase()}]`));
const WORD = String.raw`(?:${anyCase(LONG_WORD.replaceAll('?:', '\0')).replaceAll('\0', '?:')}|${SHORT_WORD})(?:s|S|es|ES)?(?![\p{L}\p{N}])`;
const MARK = String.raw`["'\x60*“”„«»‘’‚]`;
/** "password for the mail server (new)": what it is for may stand between the word and its value. */
const ABOUT = String.raw`(?:[ \t]+(?:for|of|to|from|on|für|von|vom|zum|zur)(?:[ \t]+[\p{L}\p{N}_.@'’-]{1,40}){1,5}?)?(?:[ \t]*\([^()\n]{0,60}\))?`;
const SAYS = String.raw`(?:${MARK}?\s*(?::=|=>|->|→|={1,3}|:)|[ \t]+(?:[Ii]s|IS|[Aa]re|[Ww]as|[Ii]st|[Ll]autet|[Ss]ind)(?![\p{L}\p{N}])[ \t]*[:=]?|[ \t]+(?=["“„«]))`;
/** "**password:** hunter2", "is now hunter2" */
const FILLER = String.raw`(?:[*_]{1,3}(?=\s)\s*)?(?:(?:now|currently|still|simply|just|jetzt|einfach|noch)[ \t]+)?`;
/** In quotation marks a value may have spaces; else it ends at the first one. */
const VALUE = String.raw`(?:"[^"\n]{1,200}"|'[^'\n]{1,200}'(?![\p{L}\p{N}])|‘[^’\n]{1,200}’|“[^”“\n]{1,200}[”“]|„[^“”\n]{1,200}[“”]|«[^»\n]{1,200}»|\x60[^\x60\n]{1,200}\x60|[^\s]{1,2000})`;
const LABELLED = new RegExp(String.raw`(${WORD}${ABOUT}${SAYS}\s*${FILLER})(${VALUE})`, 'gu');

const OPENING = /^["'\x60*_“”„«»‘’‚(<[{]+/;
/** What closes a sentence or a bracket. An exclamation mark stays with the value, because passwords like to end with one. */
const CLOSING = /["'\x60*“”„«»‘’)>\]}.,;:]+$/;
/** "password: 12 characters", "the token is 30 minutes old" */
const AMOUNT = /^[ \t]*(?:or more |bis \d+ )?(?:characters?|chars?|letters?|digits?|numbers?|words?|bytes?|bits?|seconds?|minutes?|hours?|days?|weeks?|months?|times?|zeichen|buchstaben|ziffern|stellen|minuten|stunden|tage)(?![\p{L}])/iu;

/** Whether what stands there only talks about the password. @param {string} value @param {string} after the text behind it */
function isOrdinary(value, after) {
  if (/^\d{1,4}(?:-\d{1,4})?$/.test(value) && AMOUNT.test(after)) return true;
  const word = value.toLowerCase().replaceAll('’', "'").replace(/[!?]+$/, '');
  if (ORDINARY.has(word)) return true;
  // "required,shown" and "wrong/missing": still words, the first of them an ordinary one.
  const [first, ...more] = word.split(/[,;/]/);
  return more.length > 0 && ORDINARY.has(first) && more.every((one) => /^[\p{L}-]*$/u.test(one));
}

/**
 * @param {string} text @returns {string} every value that stands directly after such a word is replaced by its length; doing
 *   it twice changes nothing. Nothing of it is shown: of a short password four letters would be half
 */
export function maskTypedPasswords(text) {
  return text.replace(LABELLED, (whole, /** @type {string} */ label, /** @type {string} */ found, /** @type {number} */ at) => {
    const start = OPENING.exec(found)?.[0] ?? '';
    const inner = found.slice(start.length);
    const end = CLOSING.exec(inner)?.[0] ?? '';
    const value = inner.slice(0, inner.length - end.length);
    if (!/[\p{L}\p{N}]/u.test(value) || value.includes('••••')) return whole;
    if (value.split(/\s+/).every((word) => isOrdinary(word, text.slice(at + whole.length)))) return whole;
    return `${label}${start}•••• (${value.length} characters)${end}`;
  });
}

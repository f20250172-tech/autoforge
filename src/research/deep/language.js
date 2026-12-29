// @ts-check
/**
 * The language of a page, as far as it matters here: "14,700" is fourteen thousand seven hundred on an English page and
 * fourteen point seven on a German one, and the word lists of the guard know English and German.
 */

/** Small words that tell a language. @type {Array<[string, RegExp]>} */
const TELLTALES = Object.entries({
  en: 'the and is of to was were with for in on not are by has have it than at this that from which'
    + ' what when why how does',
  de: 'der die das und ist ein eine einen einem von dem des mit für im auf nicht wird wurde beträgt sich bei zu sind'
    + ' in wer wann warum wieso welche welcher welches welchen welchem gibt kann kostet seit',
  fr: 'le les des du et est une dans que qui sur au aux avec ne pas sont ses cette',
  es: 'el los las del y es una por con para se su más como fue',
  it: 'il di che è della dei con non sono nel gli alla più una',
  nl: 'het een van op dat voor niet zijn aan werd wordt bij',
  pt: 'os da em um uma para com não foi são ao mais pela',
}).map(([lang, words]) => [lang, new RegExp(`(?<!\\p{L})(?:${words.replaceAll(' ', '|')})(?!\\p{L})`, 'giu')]);
/** "Was" at the beginning asks in German and in English. */
const WAS_FIRST = /^\s*was(?!\p{L})/iu;
/** Enough to know the language of a page. */
const READ_CHARS = 20_000;

/** In Spanish the sign before the decimals depends on the country, so that it stands in neither list. */
const DECIMAL_COMMA = new Set(['de', 'fr', 'it', 'nl', 'pt', 'pl', 'ru', 'sv', 'da', 'nb', 'no', 'fi', 'cs', 'tr']);
const DECIMAL_POINT = new Set(['en', 'ja', 'zh', 'ko', 'th', 'he']);

/**
 * @param {string} text
 * @returns {string | null} "en", "de" …; null when the small words do not tell it, as in a row of a table
 */
export function languageOf(text) {
  const start = text.slice(0, READ_CHARS).replace(WAS_FIRST, '');
  const [first, second] = TELLTALES.map(([lang, words]) => ({ lang, count: start.match(words)?.length ?? 0 }))
    .sort((a, b) => b.count - a.count);
  // One word is little: English texts write "un" and "per" as well.
  const enough = first.lang === 'en' || first.lang === 'de' ? 1 : 2;
  return first.count >= enough && first.count > second.count ? first.lang : null;
}

/** @param {string | null} lang @returns {',' | '.' | null} the sign before the decimals; null when it is not certain */
export function decimalSign(lang) {
  const start = (lang ?? '').slice(0, 2).toLowerCase(); // "de-AT" is "de"
  if (DECIMAL_COMMA.has(start)) return ',';
  return DECIMAL_POINT.has(start) ? '.' : null;
}

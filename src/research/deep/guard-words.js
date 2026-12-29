// @ts-check
/**
 * The words that the guard looks for, in English and German, and how it compares words.
 *
 * A pattern is always a list of whole words. In other languages none of them is found; then the guard compares only
 * numbers, dates and names.
 */

/** @param {string} list words, parted by "|" or a line break @returns {RegExp} */
export const anyOf = (list) => new RegExp(`(?<!\\p{L})(?:${list.trim().replace(/\s*\n\s*/g, '|')})(?!\\p{L})`, 'giu');

export const NOT = anyOf(`not|no|never|none|nor|neither|without|cannot|\\p{L}+n't|lacks?|lacking|fail(?:s|ed)? to
  failure|unable|nicht|kein\\p{L}*|nie|niemals|ohne|weder`);
/** A "not" that does not turn the statement round. */
const NOT_REALLY = new RegExp('(?<!\\p{L})(?:not (?:only|just|alone|\\w+ \\w+(?: \\w+)? alone)'
  + '|not? (?:more|less|later|fewer|longer) than|nicht nur|nicht(?=-\\p{L})|no(?=\\. ?\\d)'
  // "Nicht mehr als 40 Euro" is a limit, and "nicht mehr als Schule" is "no longer as a school".
  + '|nicht (?:mehr|weniger|länger|später|höher) als(?= (?:etwa |rund |\\d|ein|zwei|drei|vier|fünf|sechs|sieben|acht'
  + '|neun|zehn|elf|zwölf)))(?!\\p{L})', 'giu');
/** Words that deny something by themselves: what "was suspended" "did not run". */
export const DENIES = anyOf(`suspend\\w*|stopp?\\w*|ceas\\w*|halt(?:s|ed)|paus\\w*|clos(?:ed?|es|ing|ure)|cancel\\w*
  abandon\\w*|reject\\w*|refus\\w*|den(?:y|ies|ied)|oppos\\w*|contradict\\w*|bann?\\w*|prohibit\\w*|forb\\w+
  prevent\\w*|absen\\w+|miss(?:ed|es|ing)|empty|dis(?:agree|approv|continu)\\w*
  un(?!der|it|ion|iv|iq|til|less|d|ter|s(?!\\p{L})|gefähr)\\p{L}{4,}|ruh\\w*|pausier\\w*|eingestellt|gesperrt
  geschlossen|abgesagt|ausgefallen|abgelehnt|lehnt\\w*|verweiger\\w*|widerspr\\w*|verb[io]\\w*t\\w*|verhinder\\w*
  fehl\\w*|leer\\w?`);
export const EXCEPT = anyOf('except\\w*|exclud\\w+|unless|other than|apart from|außer|ausgenommen|ausschließlich');

export const HEDGE = anyOf(`may|might|could|should|in theory|theoretically|thinks?|thought|believe[sd]?|assum\\w*
  suggest\\w*|possibly|possible|probabl[ey]|likely|appear(?:s|ed)?(?: to)?|seem\\w*|preliminary|expected|planned
  plans?|propos\\w*|projects?|projected|estimate\\w*|will|would|kann|könnte\\w*|möglich\\w*|vermutlich
  wahrscheinlich|wohl|soll\\w*|geplant\\w*|voraussichtlich|alleged\\w*|reported\\w*|accus\\w*|suspect\\w*|claim\\w*
  angeblich\\w*|mutmaßlich\\w*|verdächtig\\w*|verdacht\\w*|beschuldig\\w*|vorgeworfen|wirft|vorwurf|vorwürfe`);
/** Losing one of these makes a guess a fact. */
export const STRONG_HEDGE = anyOf(`may|might|could|should|in theory|theoretically|suggest\\w*|possibly
  (?:is|be) possible|probabl[ey]|likely|appear(?:s|ed)? to|seem\\w*|preliminary (?:results?|evidence|data|findings?)
  thought to|believed|planned|propos\\w*|könnte\\w*|möglicherweise|vermutlich|wahrscheinlich|soll|sollen|geplant\\w*
  alleged(?:ly)?|reportedly|accused of|suspected (?:of|to)|angeblich\\w*|mutmaßlich\\w*|verdächtigt|beschuldigt`);

/** Two things that go together. */
export const LINK = anyOf(`associat\\w*|correlat\\w*|linked|link|relat(?:ed|ion\\w*)|after|following|followed
  coincid\\w*|assoziiert|korrel\\w*|zusammenhang|nach`);
export const CAUSE = anyOf(`caus\\w+|leads? to|led to|results? in|resulted in|because|due to|thanks to|reasons?
  therefore|prove[sdn]?|verursach\\w*|ursach\\w*|ursächlich\\w*|kausal\\w*|führt\\w* zu|weil|wegen|aufgrund|dank
  grund`);
export const CHANGE = anyOf(`lowers|lowered|(?:can|may|could|will|would|to) lower|reduc\\w+|increas\\w+|improv\\w+
  prevent\\w*|protect\\w*|boost\\w*|cuts?|rais\\w+|shorten\\w*|lengthen\\w*|senk\\w+|erhöh\\w+|verbesser\\w+
  verhinder\\w+|verkürz\\w+`);
export const UP = anyOf(`increas\\w+|rose|risen|rises?|rising|grew|grow[sn]?|rais\\w+|erhöh\\w*|stieg\\w*|steig\\w*
  gestiegen|gewachsen`);
export const DOWN = anyOf(`decreas\\w+|reduc\\w+|fell|falls?|fallen|declin\\w+|dropp?\\w*|lower(?:s|ed|ing)
  shorten\\w*|sank|gesunken|senk\\w*|sink\\w*`);
/** "Is the longest" from "was the longest". */
export const IS = anyOf('is|are|has|have|ist|sind|hat|haben');
export const WAS = anyOf('was|were|had|war|waren|hatte|hatten');
export const NOW = anyOf(`now|currently|today|at present|presently|nowadays|heute|heutzutage|derzeit|zurzeit|aktuell
  momentan|inzwischen|jetzt`);

export const ALL = anyOf(`all|every|each|any|total|together|overall|insgesamt|entire\\w*|whole|full|fully|complete
  always|everywhere|everyone|completely|alle\\w*|jede\\w*|immer|überall|ganz\\w*|gesamt\\w*|sämtliche\\w*`);
/** "Two years later" is a time of its own. */
export const LATER = anyOf('(?:years?|months?|weeks?|days?|jahre?|monate?|wochen?|tage?) '
  + '(?:later|earlier|after|before|später|früher|danach|zuvor)');
/** "Four other ships": there were more than four. */
export const OTHER = anyOf('others?|another|further|additional|more|remaining|rest|weiter\\w*|ander\\w*|übrig\\w*');
/** What a length or an age says anyway: "251 metres" and "251 metres high". */
export const DIMENSION = anyOf(`high|tall|long|wide|deep|heavy|old|height|length|width|depth|weight|age|hoch|lang|breit
  tief|schwer|alt|höhe|länge|breite|tiefe|gewicht|alter`);
const SUPERLATIVES = [
  'best|optimal|optimi[sz]ed|beste\\w*|optimiert\\w*', 'worst|schlecht\\w*', 'largest|biggest|greatest|größte\\w*',
  '(?<!at )least|smallest|kleinste\\w*', 'highest|tallest|höchste[mnrs]?|maximum|peak', 'lowest|niedrigste\\w*|minimum',
  'longest|längste\\w*', 'shortest|kürzeste\\w*', 'fastest|schnellste\\w*', 'oldest|älteste\\w*',
  'newest|latest|neueste\\w*', 'deepest|tiefste\\w*', 'widest|broadest|breiteste\\w*',
  'heaviest|schwerste\\w*', 'strongest|stärkste\\w*', 'hottest|warmest|wärmste\\w*', 'coldest|kälteste\\w*',
  'youngest|jüngste\\w*', 'richest|reichste\\w*', 'busiest|meistbefahrene\\w*',
];
export const SUPERLATIVE = anyOf(SUPERLATIVES.join('|'));
/** Words that make a claim wide, or its thing the first of its kind. In the quote any word of the same line will do. */
export const SCOPE = [ALL, ...[
  'never|nie|niemals', 'usually|typical\\w*|general\\w*|normally|mostly|typisch\\w*|in der regel|meistens|üblich\\w*',
  '(?<!at )most|mostly|largely|majority|meist\\w*|mehrheit',
  'worldwide|global\\w*|world|international\\w*|weltweit\\w*|welt|erde|earth',
  'only|just|solely|merely|nur|ausschließlich|lediglich|bloß',
].map(anyOf)];
/** Of these there is one only, unless it is "one of the first" or "the second largest". */
export const RANKS = ['first|earliest|earlier|initial|preliminary|erste\\w*', ...SUPERLATIVES].map(anyOf);
const NOT_THE_ONE = new RegExp('(?<!\\p{L})(?:(?:one|some|two|three|four|five|many|several|part|out) of|among|unter|zu'
  + '|eine[rsmn]?|einige[rsn]?|zwei|drei|viele)(?: of)? (?:the|its|their|der|den|seiner|ihrer)(?: \\p{L}+){0,2} $'
  + '|(?<!\\p{L})(?:second|third|fourth|fifth|sixth|\\d+(?:nd|rd|th))[ -]$', 'iu');

/**
 * Whether a text calls something the first, the largest and so on, and not only one of several.
 * @param {RegExp} rank one of `RANKS`
 * @param {string} text
 */
export const isTheOne = (rank, text) =>
  [...text.matchAll(rank)].some(({ index }) => !NOT_THE_ONE.test(text.slice(Math.max(0, index - 50), index)));
/** Who or what was looked at. Leaving it out makes the claim wider. */
export const GROUP = anyOf(`children|adults?|women|men|boys|girls|infants?|adolescents|teenagers|elderly|pregnant
  athletes|runners|smokers|students|mice|mouse|rats?|animals?|dogs|in vitro|cell cultures?|kinder\\w*|erwachsene\\w*
  frauen|männer\\w*|jugendliche\\w*|ältere\\w*|schwangere\\w*|mäuse\\w*|ratten|tiere\\w*`);
/** "Their children": a group that belongs to somebody. */
export const SOMEBODYS = anyOf(`(?:their|his|her|its|our|ihre\\w{0,2}|seine\\w{0,2}|deren|dessen) \\p{L}+`);
/** These speak only of the words behind them. */
export const MAYBE_BEFORE = anyOf(`possibly|probably|perhaps|maybe|likely|möglicherweise|vielleicht|wahrscheinlich
  vermutlich|wohl`);
/** "They only met 10%": the thing itself is named in another clause. */
export const STANDS_FOR = anyOf('its?|they|their|there|this|these|those|er|sie|es|dies\\w*|deren|dessen|dort');

/** Letters without accents and capitals. @param {string} text */
export const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Words that say nothing about what a sentence is about. */
export const SMALL_WORDS = new Set(fold(`the this that these those its they them their his she her our you your not nor
  also there here which who whom whose what when where while about around over under between into out down more less
  most least very such same other another some any all each both one two per via just only within during through
  against among across own new for from with and but than then are was were been being does did done has have had
  having will would can could may might shall should said says say show shows shown showed found find finds see seen
  saw get got make made makes use used uses using give given gave take takes taken took include includes included
  including involve involving report reported reports according went goes going come came yield yielded put set
  carry carries contain contains covered amount amounted total number value rate roughly approximately nearly almost
  overall however because since der die das den dem des ein eine einen einem einer eines und oder aber doch ist sind
  war waren wird werden wurde wurden worden sein hat haben hatte hatten kann können nicht kein keine auch nur noch
  schon sich sie wir ihr ihre ihren seine seiner auf aus bei bis durch für gegen mit nach ohne unter über von vor
  zum zur als wie wenn dass weil dort hier sehr mehr weniger was wer betrug betrugen beträgt betragen liegt lag
  lagen etwa rund circa insgesamt dürfen darf höchstens mindestens maximal`).split(/\s+/));

/** @param {RegExp} words @param {string} text @returns {string} the first of them, or '' */
export const first = (words, text) => text.match(words)?.[0] ?? '';

/** A text without the "not" of "not only", "nicht-staatlich" and "no. 5". @param {string} text */
export const withoutFalseNot = (text) => text.replace(NOT_REALLY, ' ');

/** @param {string} text @returns {string} what is ruled out behind "but not", '' without that */
export const ruledOut = (text) =>
  /(?:(?<!\p{L})(?:but|and|aber|und|jedoch|yet)|,) (?:not|nicht|kein\p{L}{0,2}) ([^,.;:]+)/iu.exec(text)?.[1] ?? '';

const ALL_YEAR = anyOf('(?:all|every|each|jede\\w?) (?:year|month|week|day|night|jahr|monat|woche|tag)');
/** "20 goats for every sheep" is a ratio. */
const RATIO = /(?<=\d[^.;]{0,60}\s)(?:for (?:every|each)|auf jede\w?)(?!\p{L})/giu;
/** A text without "all year", where "all" says nothing about the thing. @param {string} text */
export const withoutTimes = (text) => text.replace(ALL_YEAR, ' ').replace(RATIO, ' ');

/** A text without the month May, which is no guess. @param {string} text */
export const withoutMay = (text) =>
  text.replace(/\bMay\b(?=\s\d|,?\s(?:and|to)\s\p{Lu})|(?<=\b(?:in|since|until|by|of|\d)\s)May\b/gu, ' ');

/** A text without what persons could do: "they could take photos" often tells what was allowed. @param {string} text */
export const withoutAbility = (text) =>
  text.replace(/(?<!\p{L})(they|he|she|we|you|who|people|anyone|everyone) could(?!\p{L})/giu, '$1');

/** @param {string} text @param {string} part @returns {boolean} false for an empty part */
export const has = (text, part) => part !== '' && fold(text).includes(fold(part));

/** Text without spaces between the words cannot be compared word by word. */
const IS_JOINED = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Thai}]/u;

/** @param {string} text @returns {Set<string>} the words that carry the meaning, folded */
export const contentOf = (text) => new Set((fold(text).match(/[\p{L}\d]+/gu) ?? [])
  .filter((word) => word.length > 2 && !/^\d+$/.test(word) && !SMALL_WORDS.has(word) && !IS_JOINED.test(word)));

/** Before the rest of a word these turn its meaning round: "decompression" is no kind of compression. */
const TURNS_ROUND = /^(?:de|dis|un|in|im|ir|il|non|anti|ent|miss?)$/;

/**
 * How well two words fit: 0 not at all, 1 one stands inside the other, 2 the same beginning, 3 the same word. The part
 * behind the point is the length of what they share, so that of two fits of one kind the longer one wins.
 * @param {string} said
 * @param {string} known may be shortened: "decompress."
 */
export function fitOf(said, known) {
  const stem = known.replace(/\.$/, '');
  if (said === stem) return 3;
  if (stem !== known && said.startsWith(stem)) return 2 + stem.length / 1000;
  const [short, long] = said.length < stem.length ? [said, stem] : [stem, said];
  if (short.length < 4) return 0;
  let same = 0;
  while (same < short.length && short[same] === long[same]) same++;
  if (same >= Math.max(4, short.length - 3)) return 2 + same / 1000;
  const at = short.length >= 6 ? long.indexOf(short) : -1;
  return at > 0 && !TURNS_ROUND.test(long.slice(0, at)) ? 1 + short.length / 1000 : 0;
}

/**
 * The same word in another form: "shortened" and "shortens", "Bauloses" and "Baulos".
 * @param {string} a
 * @param {string} b
 */
export const isAlike = (a, b) => fitOf(a, b) > 0;

/** @param {Iterable<string>} words @param {string} word */
export const hasWord = (words, word) => [...words].some((other) => isAlike(word, other));

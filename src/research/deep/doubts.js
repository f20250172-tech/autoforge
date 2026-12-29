// @ts-check
/**
 * What stands around a quotation and takes it back: "The tower is 99 metres high. That is wrong." Word for word such a
 * quotation is right, and what it says is false. Here is only what can be told without understanding: the call that
 * checks the claims sees the words around the quotation as well, and its answer goes before this.
 */

/** @typedef {import('./sentences.js').Unit} Unit */

const WRONG = '(?:wrong|false|untrue|incorrect|inaccurate|mistaken|not (?:true|correct|right|accurate|the case)'
  + '|(?:a|an|just a|only a) (?:\\p{L}+ )?(?:myth|mistake|error|misconception|legend|hoax|joke|rumou?r)'
  + '|falsch|unwahr|unzutreffend|irrig|nicht (?:wahr|richtig|korrekt)|(?:ein )?(?:irrtum|mythos|märchen|gerücht))';
/** "This is wrong", "That number is a mistake", "Das stimmt nicht": it can only speak of what stands before it. */
const TAKES_BACK = new RegExp(`^(?:(?:but|however|yet|in fact|doch|aber|allerdings),? )?(?:${[
  `(?:this|that|both|dies|das|diese|dieser|dieses)(?: \\p{L}+){0,2} (?:is|are|was|were|ist|sind|war|waren)`
    + `(?: (?!not |nicht |kein)\\p{L}+){0,2}? ${WRONG}(?!\\p{L}| (?:of|for|in|when|if|für|bei|wenn)(?!\\p{L}))`,
  '(?:das|dies) (?:stimmt|trifft) (?:so |aber |allerdings )?nicht',
].join('|')})`, 'iu');
/** "Myth: the tower is 99 metres high." */
const LABEL = /^\W*(?:myth|misconception|false|wrong|mythos|irrtum|falsch)(?: (?:no\.? |nr\.? )?\d+)?\s?:/iu;
/** A heading over what is not true. "Mistakes to avoid" and "Myths of the Greeks" are not meant. */
const HEADING = new RegExp('(?<!\\p{L})(?:(?:myths?|misconceptions?|fallac(?:y|ies)'
  + '|false (?:claims?|statements?|facts?)|wrong (?:things?|claims?|numbers?|statements?|figures?)'
  + '|common (?:mistakes|errors)|irrtümer|irrtum|mythen'
  + '|falsche (?:angaben|behauptungen|zahlen))(?! (?:of|to|der|des|aus)(?!\\p{L})))(?!\\p{L})', 'iu');
/** Under "Myths and facts" stands both. */
const BOTH = /(?<!\p{L})(?:facts?|truths?|fakten|wahrheit)(?!\p{L})/iu;
const MOST_AFTER = 240;

/**
 * @param {Unit[]} units of the page
 * @param {number[]} numbers of the sentences that are quoted
 * @returns {{ after: string, isTakenBack: boolean }} `after`: the sentence behind the quotation, '' without one
 */
export function doubtsAt(units, numbers) {
  const last = units[Math.max(...numbers) - 1];
  const next = units[last?.n ?? -1];
  const isNear = last !== undefined && next !== undefined && next.under === last.under
    && (next.kind === 'text' || next.kind === 'item');
  const after = isNear ? next.text : '';
  const quoted = numbers.flatMap((n) => units[n - 1] ?? []);
  const heading = last?.under ? units[last.under - 1].text.replace(/^#+ /, '') : '';
  return {
    after: after.length > MOST_AFTER ? `${after.slice(0, MOST_AFTER)} …` : after,
    isTakenBack: TAKES_BACK.test(after) || quoted.some(({ text }) => LABEL.test(text))
      || (HEADING.test(heading) && !BOTH.test(heading)),
  };
}

/**
 * The guard on pairs of a claim and its quote that were judged by hand.
 *
 * When each set was seen, so that nobody takes a number for more than it is. "At first sight" is the one run before the
 * guard was corrected with that set; "caught" are wrong claims, "refused" are right ones.
 * - Sets 1 to 3 (104 pairs) come from the trial before this code. The guard was tuned on them.
 * - Set 4 (44) was written before the guard was joined with facts.js. At first sight 15 of 22 caught and 7 of 22
 *   refused; then the guard was corrected with it.
 * - Set 5 (28) was written together with set 4 and kept back. At first sight, after the corrections from set 4: 6 of 14
 *   caught and 2 of 14 refused; then the guard was corrected with it as well.
 * - Set 6 (24) was written after that. At first sight 7 of 12 caught and 2 of 12 refused. The guard was not corrected
 *   with it; that it now catches 8 comes from rules made for set 7.
 * - Set 7 (50, half of it on sentences of Wikipedia) was written before the guard was changed again. At first sight 14
 *   of 25 caught and 7 of 25 refused; then the guard was corrected with it.
 * - Set 8 (20) was written after the last change of the guard and run once: 4 of 10 caught and 3 of 10 refused, where
 *   the guard before set 7 has 2 of 10 and 3 of 10. The guard was NOT corrected with it: only this set says how the guard
 *   does on claims in other words that it has not seen.
 *
 * Whoever corrects the guard with set 6 or 8 has to say so here, and needs a new set for the next honest number. One
 * author wrote the sets 4 to 6 and the guard of that time, another one the sets 7 and 8 and the changes since. Where a
 * set of the trial or a page spoke of something that the bot is measured with, the names and the facts were replaced by
 * made-up ones of the same form; no result changed by that.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { guard } from '../../../../src/research/deep/guard.js';

/**
 * @typedef {{ id: string, right: boolean, kind: string, lang: string, context: string, quote: string,
 *   claim: string }} Pair
 */

/** What is known to go wrong: right claims that are refused, and wrong ones without a hard problem. */
const KNOWN = Object.entries({
  1: ['W18'], // "in a tomb below the palace": only signs, because an unknown word can be another word for the same
  2: [],
  3: ['k2'], // "By then" is 1972, and neither the quote nor the context says so
  4: [],
  5: ['c10'], // "should take no more than 400 mg" and "the highest dose": the same only for somebody who understands it
  // Refused: "at most" behind the number, "not in any". Missed: a multiple of another thing, a range that became a
  // limit, "was flooded" for "after the flood of", "it does not protect" in a second clause, a bare year.
  6: ['e5', 'e9', 'f7', 'f8', 'f9', 'f10'],
  7: ['h3', 'h11'], // a year of the building before it, and a share of the time that became one of the people
  // Refused: "any more" as a word for all, "nein" in a table for "kein", "closed" in a list for "not open". Missed: two
  // styles that change places, "not just" that became "only", a joke told as a fact, "from the beginning" for "to its
  // first in 1979", the condition of another sentence, and "none of the nitrate" beside a share of something else.
  8: ['p2', 'p7', 'p8', 'q1', 'q2', 'q3', 'q4', 'q5', 'q9'],
});

for (const [set, known] of KNOWN) {
  const file = new URL(`../../../fixtures/research/pairs-${set}.json`, import.meta.url);
  /** @type {{ pairs: Pair[] }} */
  const { pairs } = JSON.parse(fs.readFileSync(file, 'utf8'));
  test(`set ${set}: right claims pass and wrong ones are refused, except ${known.join(', ') || 'none'}`, () => {
    const failed = pairs.filter(({ right, claim, quote, context, lang }) =>
      guard(claim, quote, { context, lang }).ok !== right);
    assert.deepEqual(failed.map(({ id }) => id), known);
  });
}

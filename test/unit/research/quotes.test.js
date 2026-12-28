import test from 'node:test';
import assert from 'node:assert/strict';
import { isQuoteFrom } from '../../../src/research/quotes.js';

const PAGE = `The new bridge carried 48,200 vehicles a day in the first year.

It was *not* closed in winter - the council’s “open road” rule forbids that. Costs rose by 1.5 percent, and the
temperature fell to -5 degrees. The \`busy_timeout\` pragma is set in 2024. Bees were seen on 17 plots.`;

for (const [what, quote] of [
  ['the same words', 'The new bridge carried 48,200 vehicles a day in the first year.'],
  ['other white space and capitals', 'the new  bridge\ncarried 48,200 VEHICLES a day'],
  ['a line break in the page', 'Costs rose by 1.5 percent, and the temperature fell'],
  ['other quotation marks and dashes', `closed in winter – the council's "open road" rule`],
  ['without the signs of emphasis', 'It was not closed in winter'],
  ['quotation marks around the quote', '"Bees were seen on 17 plots."'],
  ['a name with an underscore', 'The busy_timeout pragma is set in 2024'],
  ['a number with its sign', '-5 degrees'],
]) {
  test(`a quote is accepted: ${what}`, () => assert.equal(isQuoteFrom(quote, PAGE), true));
}

for (const [what, quote] of [
  ['a changed number', 'The new bridge carried 84,200 vehicles a day in the first year.'],
  ['a "not" that was put in', 'Bees were not seen on 17 plots.'],
  ['a "not" that was left out', 'It was closed in winter'],
  ['two sentences glued together', 'The new bridge carried 48,200 vehicles a day on 17 plots.'],
  ['an invented end', 'Costs rose by 1.5 percent, and the council praised the result.'],
  ['a number cut in its middle', '200 vehicles a day'],
  ['a decimal cut in its middle', '5 percent, and the temperature fell'],
  ['a decimal cut at its end', 'Costs rose by 1'],
  ['a number without its minus sign', '5 degrees'],
  ['a word cut in its middle', 'ridge carried'],
  ['the underscore left out', 'The busytimeout pragma'],
  ['no letter or digit', ' "…" '],
  ['nothing', ''],
]) {
  test(`a quote is refused: ${what}`, () => assert.equal(isQuoteFrom(quote, PAGE), false));
}

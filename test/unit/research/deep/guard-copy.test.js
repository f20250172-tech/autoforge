/** Claims that repeat the words of their quote, all or most of them, and what may change between them. */
import test from 'node:test';
import { passes, refuses } from './guard-cases.js';

test('a claim that repeats the quote and changes one thing between the same words', () => {
  const vote = 'Many doubted the plan, but this has not been shown to be wrong. It is not only cheap but also quick.';
  refuses('not', 'Many doubted the plan, but this has been shown to be wrong.', vote);
  passes('Many doubted the plan, but this has not been shown to be wrong.', vote);
  refuses('not', 'The mill is not driven by the river, but it has no wheel.',
    'The mill is driven by the river, but it has no wheel.');
  passes('No mill of that time is known.', 'The river was deep. No mill of that time is known.');
  passes('Halm and Norden have no lifts.', 'All stations except Halm and Norden have lifts.');
  const mills = 'The mill of Lohm was finished in 1835. The feast had 2,000 guests, and the hall of Varde burned '
    + 'in 1901.';
  refuses('subject', 'The mill of Lohm was finished in 1901.', mills);
  refuses('subject', 'The mill of Varde was finished in 1835.', mills);
  passes('The mill of Lohm was finished in 1835.', mills);
  refuses('subject', 'The shop sells less bread than cake.', 'The shop sells more bread than cake.');
  refuses('subject', 'Die Brücke wurde vor dem Turm gebaut.', 'Die Brücke wurde nach dem Turm gebaut.');
});

test('the same words are right when the rest of the claim points to the other number', () => {
  const yard = 'The yard had 12 workers in 1990 and 45 in 2010.';
  passes('In 2010 the yard had 45 workers.', yard);
  passes('In villages the price rose by 14%.', 'In towns the price rose by 8% and in villages by 14%.');
  passes('401 are built of brick today.', 'Of the houses 401 (44.0%) are built of brick today.');
});

test('a sentence of the quote is right as it stands, whatever stands beside it', () => {
  const pairs = [
    ['Seventy percent of the moor, and 91% of the land drained since 1970, is used for sheep.',
      'Between 1991 and 2000 the moor lost 415 to 587 square kilometres.'],
    ['The club won with 24 points and has four Red Bowl players.', 'The Red Bowl player Kern led with 11 points.'],
    ['Before this vote the office was led by Tolm, who took over after the exit of Brenn in February 2015.',
      'Anna Lind has led the office since the vote on 8 October 2015.'],
    ['They even gave their castle a name.', 'The trade with Lohm may be linked to it.'],
    ['Many of these schools were closed, though some are still run today.', 'They were founded in 1970.'],
    ['Es wurde in fünf Phasen gebaut; zwei Erweiterungen wurden 1991 und 2002 fertig.',
      'Das Netz deckt die Region ab.'],
  ];
  for (const [sentence, neighbour] of pairs) {
    passes(sentence, `${sentence} ${neighbour}`);
    passes(sentence, `${neighbour} ${sentence}`);
  }
});

test('"not", "possibly" and a group count only for the words that they stand with', () => {
  const mill = 'The mill is built of brick and has no roof. Seed reached Lohm in 1901 and possibly the towns behind '
    + 'it.';
  passes('The mill is built of brick.', mill);
  passes('Seed reached Lohm in 1901.', mill);
  refuses('maybe', 'Seed reached the towns behind Lohm.', mill);
  refuses('not', 'The mill has a roof.', mill);
  passes('The schools are free to choose their books.', 'The schools are free to choose their books and take fees from '
    + 'their students.');
  refuses('group', 'The drug lowers the risk.', 'The drug lowers the risk in children.');
});

test('a translation may say the same without the "not", the "except" and the digits', () => {
  passes('Die Probe ohne Strom begann am Morgen.', 'The plugs-out test began in the morning.');
  passes('Die nicht-staatlichen Schulen sind frei.', 'The private schools are free.');
  refuses('not', 'Die Probe begann nicht am Morgen.', 'The test began in the morning.');
  passes('Jede Zahl hat eine Zerlegung.', 'Any number can be written as a product other than itself.');
  passes('Die Burg stammt aus dem 19. Jahrhundert.', 'The castle dates from the nineteenth century.');
  passes('Winde bis zu 70 Meilen pro Stunde (113 km/h) kamen.', 'Winds of up to 70 miles per hour (113 km/h) came.');
});

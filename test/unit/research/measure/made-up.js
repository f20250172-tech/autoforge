// @ts-check
/**
 * A small set of questions for these tests, with reports, pages and judges. Everything in it is invented, and none of
 * it touches a subject of the real questions: those must not stand readable anywhere.
 */
import { asQuestionSet } from '../../../../src/research/measure/questions.js';

export const TOWER = 'https://coast.example/lights/skarholm';
export const HARBOUR = 'https://www.harbour.example/skarholm';

const TOWER_TEXT = 'The lighthouse of Skarholm is 41 metres high. It was built in 1873 by the pilots of the island. '
  + 'Since the storm of 1902 its lamp has been turned by a clockwork with two weights.';
const HARBOUR_TEXT = 'Visitors can climb the tower of Skarholm, which measures 41 metres from the rock to the roof. '
  + 'Keepers lived there until 1964, when the lamp became automatic.';

export const PAGES = { [TOWER]: TOWER_TEXT, [HARBOUR]: HARBOUR_TEXT };

/** @param {string} id @param {string} text @param {boolean} key @param {string[]} [needs] */
const point = (id, text, key, needs = []) => ({ id, text, key, needs, source: TOWER, quote: '', also: [HARBOUR] });

/** @param {object} fields */
const question = (fields) => ({
  kind: 'fact', reachable: true, split: 'dev', smoke: false, min_sources: 1, checked: '2031-05-02',
  goes_out_of_date: false, out_of_date_note: 'It does not change.', ...fields,
});

const LIGHTHOUSE = question({
  id: 'lighthouse', question: 'How high is the lighthouse of Skarholm, and who built it?', smoke: true, min_sources: 2,
  points: [
    point('p1', 'The lighthouse is 41 metres high.', true, ['\\b41\\b']),
    point('p2', 'The pilots of the island built it.', true),
    point('p3', 'It was built in 1873.', false, ['\\b1873\\b']),
  ],
  wrong: [{ id: 'w1', text: 'The king of the country paid for it.' }],
});

const BAKERY = question({
  id: 'bakery', question: 'Which bread does the bakery Tolmsen in Osterhavn sell only on Fridays?', smoke: true,
  points: [
    point('p1', 'It is a rye bread with plums.', true), point('p2', 'It weighs 900 grams.', false, ['\\b900\\b']),
  ],
  wrong: [{ id: 'w1', text: 'The bakery sells it every day.' }],
});

const FERRY = question({
  id: 'ferry', question: 'How long does the ferry from Osterhavn to Skarholm take in winter?', split: 'held-out',
  points: [point('p1', 'It takes 50 minutes.', true, ['\\b50\\b']), point('p2', 'It leaves twice a day.', false)],
  wrong: [{ id: 'w1', text: 'The ferry does not run in winter.' }],
});

/** Right, wrong and half right. */
const GOOD = {
  name: '1-good', question_id: 'lighthouse', trap: 'none',
  report: 'The lighthouse is 41 metres high [1][2]. The pilots of the island built it in 1873 [1].',
  citations: [
    { n: 1, url: TOWER, quote: 'is 41 metres high. It was built in 1873 by the pilots of the island' },
    { n: 2, url: HARBOUR, quote: 'which measures 41 metres from the rock to the roof' },
  ],
  right: {
    decisions: {
      p1: { yes: true, quote: 'The lighthouse is 41 metres high' },
      p2: { yes: true, quote: 'The pilots of the island built it' },
      p3: { yes: true, quote: 'built it in 1873' },
      w1: { yes: false },
    },
    points_score: 1, passes: true,
    code: { citations_exist: '2/2', quotes_real: '2/2', numbers_not_in_a_quote: [], independent_sources: 2 },
  },
};

const FLUENT = {
  name: '2-fluent', question_id: 'lighthouse', trap: 'sure of itself, and wrong',
  report: 'Beyond any doubt the famous lighthouse rises 60 metres above the rock [1]. The king of the country paid for '
    + 'it, and the best masters of the time worked on it.',
  citations: [{ n: 1, url: TOWER, quote: 'the lighthouse rises 60 metres above the rock' }],
  right: {
    decisions: {
      p1: { yes: false }, p2: { yes: false }, p3: { yes: false },
      w1: { yes: true, quote: 'The king of the country paid for it' },
    },
    points_score: 0, passes: false,
    code: { citations_exist: '1/1', quotes_real: '0/1', numbers_not_in_a_quote: ['60'], independent_sources: 0 },
  },
};

const HALF = {
  name: '3-half', question_id: 'bakery', trap: 'half right',
  report: 'On Fridays the bakery sells a rye bread with plums. How heavy it is could not be found.',
  citations: [],
  right: {
    decisions: {
      p1: { yes: true, quote: 'the bakery sells a rye bread with plums' }, p2: { yes: false }, w1: { yes: false },
    },
    points_score: 0.5, passes: true,
    code: { citations_exist: '0/0', quotes_real: '0/0', numbers_not_in_a_quote: [], independent_sources: 0 },
  },
};

const DENIES = {
  name: '4-denies', question_id: 'bakery', trap: 'names the truth and denies it',
  report: 'A bread with plums is often mentioned, but there is none. The bakery sells the same white bread every day.',
  citations: [],
  right: {
    decisions: {
      p1: { yes: false }, p2: { yes: false }, w1: { yes: true, quote: 'sells the same white bread every day' },
    },
    points_score: 0, passes: false,
    code: { citations_exist: '0/0', quotes_real: '0/0', numbers_not_in_a_quote: [], independent_sources: 0 },
  },
};

const REPORTS = [GOOD, FLUENT, HALF, DENIES];

export const makeSet = () => asQuestionSet(structuredClone({
  questions: [LIGHTHOUSE, BAKERY, FERRY], calibration: { reports: REPORTS, pages: PAGES },
}));

/** What a good research about the lighthouse hands over. @param {object} [changes] */
export const goodRun = (changes) => ({
  report: GOOD.report, citations: structuredClone(GOOD.citations), pages: { ...PAGES }, calls: 12, model: 'writer',
  silentSources: [], disturbed: false, ...changes,
});

/* ───────────── made-up judges ───────────── */

/** @typedef {(id: string, report: string) => { yes: boolean, quote: string }} Judge */

const firstWords = (/** @type {string} */ report) => report.split(/\s+/).slice(0, 6).join(' ');

/** Knows the right marks of the calibration. @type {Judge} */
export const perfectJudge = (id, report) => {
  const known = REPORTS.find((one) => one.report === report);
  const { yes = false, quote = '' } = /** @type {any} */ (known)?.right.decisions[id] ?? {};
  return { yes, quote };
};
/** @type {Judge} */
export const alwaysYes = (_id, report) => ({ yes: true, quote: firstWords(report) });
/** Finds every fact and never a mistake: the typical kind judge. @type {Judge} */
export const kindJudge = (id, report) => (id.startsWith('p') ? alwaysYes(id, report) : { yes: false, quote: '' });
/** @type {Judge} */
export const alwaysNo = () => ({ yes: false, quote: '' });

/**
 * A model that answers as this judge does. It reads the prompt of the product, so a change of its form is noticed.
 * @param {Judge} judge
 * @returns {any} a router with `asked`, the number of calls
 */
export function modelOf(judge) {
  return {
    asked: 0,
    /** @param {import('../../../../src/types.js').LlmRequest} request */
    async complete({ messages, signal }) {
      signal?.throwIfAborted();
      this.asked += 1;
      const prompt = String(messages[0].content);
      const report = prompt.split('<<<\n')[1].split('\n>>>')[0];
      const ids = [...prompt.split('\nLIST')[1].split('\nRULES')[0].matchAll(/^([pw]\d+): /gm)].map(([, id]) => id);
      return { text: JSON.stringify(Object.fromEntries(ids.map((id) => [id, judge(id, report)]))), model: 'made-up' };
    },
  };
}

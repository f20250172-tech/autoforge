// @ts-check
/**
 * What the API answers about the deep research, for the stand-in of the dashboard: sources in every state, a research
 * that goes on, and a finished report in the form of src/research/deep/report.js with hostile text from its pages.
 */
import { safeLink, safeText } from '../../src/research/deep/safe-text.js';

/** @typedef {import('../../src/research/deep/source-states.js').SourceState} SourceState */

/** @param {string} id @param {Partial<SourceState>} [patch] @returns {SourceState} */
export const makeSource = (id, patch = {}) => ({
  id, title: id, role: 'research.search', does: 'searches for pages', hosts: [], from: 'own', state: 'ready', restUntil: null,
  why: '', canWake: false, callsToday: 0, perDay: null, calls: 0, results: 0, claims: 0, lastOkAt: null, lastError: '', ...patch,
});

/** What AutoForge has without any tool. @returns {SourceState[]} */
export const ownSources = () => [
  makeSource('builtin.web', {
    title: 'Web search', callsToday: 12, calls: 55, results: 238, claims: 34, lastOkAt: Date.now() - 300_000,
  }),
  makeSource('builtin.page', {
    title: 'Page reader', role: 'research.read', does: 'reads pages', callsToday: 9, calls: 42, results: 42,
  }),
  makeSource('builtin.base', { title: 'Your research base' }),
];

/** A tool that failed, as after three failures in a row. @param {string} lastError */
export const restingTool = (lastError) => makeSource('cap.moss.search', {
  title: 'Moss search', from: 'built', hosts: ['moss.example'], state: 'resting', restUntil: Date.now() + 600_000, canWake: true,
  why: 'It failed 3 times in a row.', lastError, callsToday: 3, perDay: 200, calls: 61, results: 410, claims: 12,
});

/** A tool that has used up its requests of the day: nobody can change that. */
export const usedUpTool = () => makeSource('cap.fern.search', {
  title: 'Fern library', from: 'built', state: 'resting', restUntil: Date.now() + 7_200_000,
  why: 'It may be asked only 20 times a day.', callsToday: 20, perDay: 20, calls: 90, results: 300, claims: 2,
});

const LENGTH = 'length of the Marbeck Viaduct in metres';
const OPENED = 'date when the Marbeck Viaduct was opened';
const COST = 'what the Marbeck Viaduct cost';

/**
 * @param {string} hostile text that stands on one of the pages
 * @returns {any} the output of a run
 */
export function deepOutput(hostile) {
  const quotes = [
    {
      title: 'Marbeck Viaduct - Osterhavn Roads Office', uri: 'https://roads.osterhavn.example/viaduct',
      said: '(as quoted)', quote: 'The viaduct is 2,310 metres long and stands on 22 piers.',
      facts: 'official source, 4 March 2024',
    }, {
      title: 'Marbeck Viaduct', uri: 'https://lexicon.example/marbeck-viaduct',
      said: 'The Marbeck Viaduct has a total length of 2,310 metres.',
      quote: `With a total length of 2,310 metres [2] it is one of the longer bridges of the region. ${hostile}`,
      facts: 'reference work, no date',
    }, {
      title: `Repairs ${hostile}`, uri: 'https://daily.example/news/marbeck-repairs?section=traffic-and-roads-of-the-region',
      said: 'The Marbeck Viaduct is 3,210 metres long.',
      quote: 'The viaduct, 3,210 metres long, carries 40,000 vehicles a day.',
      facts: 'news, 12 May 2019. Same text: evening.example',
    }, {
      title: 'Forty years of bridges', uri: 'https://roads.osterhavn.example/history',
      said: 'The bridge was opened on 14 June 1987.', quote: 'It was opened to traffic on 14 June 1987.',
      facts: 'official source, 14 June 2027, **withdrawn**',
    },
  ];
  const rows = quotes.map(({ title, uri, said, quote, facts }, i) => {
    const source = `${safeLink(title, uri)} (${new URL(uri).hostname})`;
    return `| ${i + 1} | ${said.startsWith('(') ? said : safeText(said)} | “${safeText(quote)}” | ${source} | ${facts} |`;
  });
  const answerMd = `## Answer

The Marbeck Viaduct is 2,310 metres long [1][2]. It was opened on 14 June 1987 [4]. The sources do not agree about the \
length: one says 3,210 metres [3].

## How sure is this?

- **${LENGTH}:** An official source says it, and one more source says the same. [1][2]
- **${OPENED}:** Not certain: only one source says it. [4]

## Where sources disagree

- **${LENGTH}:** 2,310 metres [1][2], others 3,210 metres [3]. We could not find out why.

## What we did not find

- **${COST}:** Nothing was found. Searched for: “Marbeck Viaduct cost”, “Marbeck Viaduct budget”.

## The evidence

| No. | What it says | Word for word | Source | Kind and date |
|---|---|---|---|---|
${rows.join('\n')}

## How this was made

- **Pages:** 6 read
- **Questions to the language model:** 14 of at most 40, by auto:smart`;
  const points = [
    { ask: LENGTH, state: 'filled', why: 'An official source says it, and one more source says the same.' },
    { ask: OPENED, state: 'thin', why: 'Not certain: only one source says it.' },
    { ask: COST, state: 'empty', why: 'Nothing was found.' },
  ];
  return {
    noteId: 'note_deep', answerMd, size: 'medium', usedWeb: true, sourcesAdded: 6,
    citations: quotes.map(({ title, uri, quote }, i) => (
      { n: i + 1, title, uri, quote, sourceId: `src_${i}`, tool: 'builtin.web' }
    )),
    report: { claims: [], points, open: [COST], sources: [], modelCalls: 14, models: ['auto:smart'] },
  };
}

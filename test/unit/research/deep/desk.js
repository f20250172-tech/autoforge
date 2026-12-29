/** A run without an engine, for tests of single stages: steps are done at once, the model says what is given. */
import { createFakeClock } from '../../../../src/core/clock.js';
import { createResearchBase } from '../../../../src/research/kb.js';
import { newDesk } from '../../../../src/research/deep/model.js';
import { splitSentences } from '../../../../src/research/deep/sentences.js';
import { newStudy } from '../../../../src/research/deep/study.js';
import { createTestDb } from '../../../helpers/db.js';
import { factsFor, isLastLook, pairsIn } from './world.js';

export const slot = (id, ask, more = {}) =>
  ({ id, ask, kind: 'explanation', key: true, maxAgeMonths: null, ...more });

/** @param {string} question @param {object[]} slots @param {object} [more] */
export const briefFor = (question, slots, more = {}) => /** @type {any} */ ({
  question, kind: 'fact', today: '2026-11-03', ...more,
  parts: [
    { id: 'S0', question, fields: ['general'], slots: [] },
    { id: 'S1', question, fields: ['general'], slots },
  ],
});

/**
 * @param {import('node:test').TestContext} t
 * @param {{ size?: 'small' | 'medium' | 'large', answers?: any[], brief?: object, sources?: object[],
 *   judge?: (claim: string, quote: string) => boolean }} [options]
 *   `answers`: what the model says, one after the other; an Error is thrown, anything but a text becomes JSON;
 *   `judge`: answers every checking call, which then takes none of the `answers`
 */
export function createDesk(t, { size = 'medium', answers = [], brief, sources = [], judge } = {}) {
  const clock = createFakeClock(Date.UTC(2026, 10, 3, 12));
  const db = createTestDb(clock);
  t.after(() => db.close());
  /** @type {Array<{ purpose: string, prompt: string, maxTokens: number }>} */
  const asked = [];
  /** @type {string[]} */
  const said = [];
  /** What a person who watches sees. @type {string[]} */
  const shown = [];
  /** @type {string[]} */
  const steps = [];
  const llm = {
    async complete({ purpose, messages, maxTokens }) {
      asked.push({ purpose, prompt: messages.map(({ content }) => content).join('\n'), maxTokens });
      const verdicts = () => ({ pairs: pairsIn(messages[1].content).map(({ pair, claim, quote }) => {
        const covered = Boolean(judge?.(claim, quote));
        return { pair, covered, notCovered: covered ? [] : [claim],
          ...(isLastLook(messages[0].content) && { facts: factsFor({ claim, quote }, covered) }) };
      }) });
      const answer = judge && purpose === 'research.deep.check' ? verdicts() : answers.shift();
      if (answer instanceof Error) throw answer;
      const text = typeof answer === 'string' ? answer : JSON.stringify(answer ?? null);
      return { text, finishReason: 'stop', model: 'stand-in' };
    },
  };
  const research = createResearchBase({ db, clock, web: /** @type {any} */ ({}) });
  const ctx = /** @type {any} */ ({
    runId: 'run', signal: new AbortController().signal, services: { db, clock, llm, research },
    step: async (key, fn) => { steps.push(key); return JSON.parse(JSON.stringify(await fn())); },
    progress: ({ phase }) => shown.push(phase), log: (_level, text) => said.push(text), checkpoint: () => {},
  });
  const desk = newDesk(ctx, size);
  const study = newStudy({
    desk, brief: brief ?? briefFor('What is it?', [slot('S1.1', 'what it is')]), sources, collection: 'general',
  });
  return { desk, study, asked, said, shown, steps, research, db, clock };
}

/** @param {string} id @param {string} text @param {object} [page] @returns {any} */
export const documentOf = (id, text, page = {}) => ({
  text, units: splitSentences(text), queries: [], readFor: new Set(),
  page: {
    id, url: `https://${id.toLowerCase()}.example/`, title: `Page ${id}`, tool: 'builtin.web', kind: '',
    class: 'unknown', date: null, dateFrom: '', origin: id, warning: '', sourceId: `source-${id}`, doi: '', live: false,
    ...page,
  },
});

/** @param {string} id @param {string} page @param {string} text @param {object} [more] @returns {any} */
export const claimOf = (id, page, text, more = {}) => ({
  id, slot: 'S1.1', page, text, sentences: [1], quote: text, context: `Page ${page}`, signs: [], lang: 'en',
  isQuote: false, support: 'not asked', ...more,
});

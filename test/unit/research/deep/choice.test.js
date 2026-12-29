/** With all tools of the roadmap installed: which of them get a question, as their real manifests say it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { firstQueries, searchAll } from '../../../../src/research/deep/search.js';
import { SIZES } from '../../../../src/research/deep/shapes.js';
import { listSources } from '../../../../src/research/deep/sources.js';
import { ROOT } from '../../../helpers/kits.js';
import { briefFor, createDesk, slot } from './desk.js';

const KITS = join(ROOT, 'roadmaps', 'deep-research');
const manifests = readdirSync(KITS).map((name) => join(KITS, name, 'item.json'))
  .filter((file) => existsSync(file)) // the folders for all kits together have none
  .map((file) => JSON.parse(readFileSync(file, 'utf8')).manifest);
const KNOWN = 'What is known about Mossy and Kelp?';
const SIZE_NAMES = /** @type {const} */ (['small', 'medium', 'large']);

/**
 * One round of a question in `parts` parts with two queries each. Nobody finds anything, so that nothing depends on it.
 * @param {import('node:test').TestContext} t
 * @param {{ size: 'small' | 'medium' | 'large', fields: string[], packages?: object[], leads?: object[],
 *   kind?: string, question?: string }} asking
 */
async function round(t, { size, fields, packages = [], leads = [], kind, question = KNOWN }) {
  /** @type {Map<string, string[]>} */
  const asked = new Map();
  const { study, db } = createDesk(t, { size });
  const note = (name, query) => { asked.set(name, [...(asked.get(name) ?? []), query]); };
  const sources = listSources(/** @type {any} */ ({
    db, settings: { get: () => ({ webEnabled: true }) }, research: { search: () => [] },
    web: { search: async (query) => { note('web', query); return []; } },
    capabilities: {
      list: () => manifests.map((manifest) => ({ name: manifest.name, status: 'active', manifest, origin: {} })),
      invokeTool: async (name, _tool, { query }) => { note(name, query); return { results: [] }; },
    },
  }));
  // The pauses are tested elsewhere.
  study.sources = sources.map((source) => ({ ...source, limits: { ...source.limits, pauseMs: 0 } }));
  study.brief = briefFor(question, [], kind ? { kind } : {});
  const { parts, queries } = SIZES[size];
  study.brief.parts = ['S0', ...Array.from({ length: parts }, (_, i) => `S${i + 1}`)].map((id, i) => ({
    id, question: i === 0 ? study.brief.question : `part ${id}`, fields: [...fields, 'general'],
    slots: i === 0 ? [] : [slot(`${id}.1`, `point ${id}`)],
  }));
  study.packages = packages;
  study.leads = leads;
  const planned = ['origin', 'price', 'colour', 'weight', 'height'].slice(0, parts).flatMap((word, i) =>
    ['Mossy', 'Kelp'].map((name) => ({ query: `${name} ${word}`, slots: [`S${i + 1}.1`] })));
  await searchAll(study, firstQueries(study, planned, queries), 1);
  return { asked, tools: [...asked.keys()].filter((name) => name !== 'web'), study };
}

test('medicine: Europe PMC and OpenAlex, and the reference work for the whole question', async (t) => {
  for (const size of SIZE_NAMES) {
    const { asked } = await round(t, { size, fields: ['medicine'] });
    for (const name of ['europepmc-search', 'openalex-search', 'wikipedia-search']) {
      assert.ok(asked.has(name), `${size} ${name}`);
    }
    assert.equal(asked.get('wikipedia-search')?.[0], 'What is known about Mossy and Kelp', size);
    for (const name of ['github-search', 'owid-search', 'npm-facts']) assert.ok(!asked.has(name), `${size} ${name}`);
  }
});

test('software: GitHub, Stack Exchange, Hacker News and the register of the package', async (t) => {
  for (const size of SIZE_NAMES) {
    const { asked } = await round(t, { size, fields: ['software'],
      packages: [{ name: 'mossy', version: '5', place: 'npm' }, { name: 'kelp', version: '', place: 'PyPI' }] });
    for (const name of ['github-search', 'github-issues', 'stackexchange-search', 'hackernews-search',
      'wikipedia-search']) {
      assert.ok(asked.has(name), `${size} ${name}`);
    }
    assert.deepEqual([asked.get('npm-facts'), asked.get('pypi-facts')], [['mossy 5'], ['kelp']], size);
    assert.ok(!asked.has('europepmc-search'), size);
  }
});

test('a system goes to the list of ends of support, also with a space in its name', async (t) => {
  for (const size of SIZE_NAMES) {
    const { asked } = await round(t, { size, fields: ['software'], packages: [
      { name: 'ubuntu', version: '22.04', place: 'endoflife.date' },
      { name: 'Windows Server', version: '2019', place: 'endoflife.date' }] });
    assert.deepEqual(asked.get('endoflife-facts'), ['ubuntu 22.04', 'Windows Server 2019'], size);
    assert.ok(!asked.has('npm-facts') && !asked.has('pypi-facts'), size);
  }
});

test('names that the model remembers go to their register and to the site for code, one by one', async (t) => {
  for (const size of SIZE_NAMES) {
    const { asked } = await round(t, { size, fields: ['software'],
      leads: [{ name: 'tide-pot', place: 'npm' }, { name: 'dune', place: 'PyPI' }, { name: 'Shore', place: '' }] });
    assert.deepEqual([asked.get('npm-facts'), asked.get('pypi-facts')], [['tide-pot'], ['dune']], size);
    assert.deepEqual(asked.get('github-search')?.slice(0, 3), ['tide-pot', 'dune', 'Shore'], size);
    assert.ok(!asked.get('github-issues')?.some((query) => /tide|dune|shore/i.test(query)), 'it holds no programs');
    assert.ok(!asked.has('endoflife-facts'), size);
  }
});

test('problem reports are not asked which programs there are, only which trouble they make', async (t) => {
  const list = (question) => ({ size: 'medium', fields: ['software'], kind: 'list', question });
  assert.ok(!(await round(t, list('Which programs do what Mossy does?'))).asked.has('github-issues'));
  assert.ok((await round(t, list('Which of the programs have known problems?'))).asked.has('github-issues'));
});

test('numbers, science and general questions', async (t) => {
  for (const size of SIZE_NAMES) {
    assert.ok((await round(t, { size, fields: ['numbers'] })).asked.has('owid-search'), size);
    const science = await round(t, { size, fields: ['science'] });
    for (const name of ['arxiv-search', 'openalex-search']) assert.ok(science.asked.has(name), `${size} ${name}`);
    // Nobody knows the field: the reference work gets every query, and the others take turns.
    const general = await round(t, { size, fields: [] });
    assert.equal(general.asked.get('wikipedia-search')?.length, general.study.searches.length, size);
    assert.ok(general.tools.length > SIZES[size].tools - 1, `${size}: ${general.tools.join()}`);
  }
});

test('several fields share the queries, and no query goes to everybody', async (t) => {
  const fields = ['software', 'science', 'medicine'];
  const special = ['arxiv-search', 'europepmc-search', 'github-search', 'hackernews-search', 'openalex-search',
    'stackexchange-search'];
  for (const size of SIZE_NAMES) {
    const { asked, study } = await round(t, { size, fields });
    for (const name of special) assert.ok(asked.has(name), `${size} ${name}`);
    const calls = [...asked].filter(([name]) => name !== 'web').reduce((sum, [, queries]) => sum + queries.length, 0);
    // A source that needs few words may be asked a second time for one query.
    assert.ok(calls <= 2 * study.searches.length * (SIZES[size].tools - 1), `${size}: ${calls}`);
  }
});

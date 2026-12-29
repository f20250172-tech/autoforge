// @ts-check
/**
 * A whole run of the bot with real tools: the right programs of the kits, installed as capabilities, each in its own
 * process. Only their way to the internet is changed: it ends at recorded answers in the form of the real sources, and
 * a request that a source would not understand is an error there. The packages and all that is said about them are made
 * up.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createBlueprintLibrary } from '../../src/capabilities/blueprints.js';
import { createCapabilityRegistry } from '../../src/capabilities/registry.js';
import { ForgeError } from '../../src/core/errors.js';
import { createLogger } from '../../src/core/log.js';
import { ensureDirs, resolvePaths } from '../../src/core/paths.js';
import { createToolRegistry } from '../../src/tools/registry.js';
import { kitFixtures, kitProject } from '../helpers/kits.js';
import { useTempDir } from '../helpers/tmp.js';
import { createWorld } from '../unit/research/deep/world.js';

/**
 * @typedef {{ url: string, query?: Record<string, unknown>, body: unknown }} Answer of a source to one request
 * @typedef {object} Recorded
 * @property {Answer[]} answers
 * @property {{ words: string, body: unknown }} [nothing] what the source says when it has nothing for other words;
 *   `words`: the parameter that holds them
 */

/* ───────────── what the sources know ───────────── */

const REPOSITORY = {
  id: 9101, name: 'harbor-queue', full_name: 'example-org/harbor-queue', private: false,
  html_url: 'https://github.com/example-org/harbor-queue', fork: false,
  description: 'Job queue for Node.js that writes every waiting job to the disk &amp; finds it again after a crash',
  created_at: '2019-02-03T04:05:06Z', updated_at: '2026-10-20T10:00:00Z', pushed_at: '2026-10-19T08:09:10Z',
  stargazers_count: 4321, language: 'TypeScript', archived: false, license: { key: 'mit', spdx_id: 'MIT' },
};
const QUESTION = {
  tags: ['example'], owner: { user_id: 200, display_name: 'Someone Who Asks' }, is_answered: true, answer_count: 3,
  score: 15, creation_date: 1_741_000_000, last_activity_date: 1_741_100_000, question_id: 9_100_004,
  accepted_answer_id: 9_200_004, link: 'https://stackoverflow.com/questions/9100004/quaytasks-loses-jobs',
  title: 'quaytasks loses jobs after a crash',
};
const COMMENT = {
  created_at: '2026-05-04T20:12:06Z', objectID: '90000001', story_id: 90_000_000,
  story_title: 'Queues without a server',
  comment_text: 'We pulled the plug of a machine with harbor-queue.'
    + '<p>All 1,200 waiting jobs of harbor-queue were there after the restart.',
};
const STORY = {
  created_at: '2026-04-02T09:00:00Z', objectID: '90000002', points: 88, num_comments: 40,
  title: 'A crash test of quaytasks', url: 'https://notes.example/crash-test',
};
const COPY = 'https://web.archive.org/web/20260405101112/https://notes.example/crash-test';

/** @type {Record<string, Recorded>} */
const SOURCES = {
  'npm-facts': { answers: [{ url: 'https://registry.npmjs.org/harbor-queue', body: {
    name: 'harbor-queue', 'dist-tags': { latest: '4.3.1' }, description: 'Job queue for Node.js', license: 'MIT',
    versions: {
      '4.2.0': { name: 'harbor-queue', version: '4.2.0', license: 'MIT', engines: { node: '>=20' } },
      '4.3.1': { name: 'harbor-queue', version: '4.3.1', license: 'MIT', engines: { node: '>=22' } },
    },
    time: {
      created: '2019-02-04T10:00:00.000Z', modified: '2026-09-02T10:00:00.000Z',
      '4.2.0': '2026-03-09T10:00:00.000Z', '4.3.1': '2026-09-01T10:00:00.000Z',
    },
  } }] },
  'pypi-facts': { answers: [{ url: 'https://pypi.org/pypi/quaytasks/json', body: {
    info: {
      name: 'quaytasks', version: '2.1.0', license_expression: 'MPL-2.0', summary: 'Background jobs for Python',
      requires_python: '>=3.11', project_urls: { Source: 'https://code.example/quaytasks' }, classifiers: [],
    },
    releases: {
      '2.1.0': [{ upload_time_iso_8601: '2026-02-11T08:00:00.000000Z', yanked: false, yanked_reason: null }],
    },
  } }] },
  'github-search': {
    answers: [{
      url: 'https://api.github.com/search/repositories', query: { q: 'harbor-queue', per_page: 8 },
      body: { total_count: 1, incomplete_results: false, items: [REPOSITORY] },
    }],
    nothing: { words: 'q', body: { total_count: 0, incomplete_results: false, items: [] } },
  },
  'stackexchange-search': {
    answers: [{
      url: 'https://api.stackexchange.com/2.3/search/advanced',
      query: { q: 'quaytasks jobs', site: 'stackoverflow', sort: 'relevance', order: 'desc', pagesize: 8 },
      body: { items: [QUESTION], has_more: false, quota_max: 300, quota_remaining: 299 },
    }, {
      url: 'https://api.stackexchange.com/2.3/answers/9200004', query: { site: 'stackoverflow', filter: 'withbody' },
      body: { items: [{
        owner: { user_id: 39, display_name: 'J&#246;rn Example' }, is_accepted: true, score: 22, answer_id: 9_200_004,
        question_id: 9_100_004, creation_date: 1_741_050_000,
        body: '<p>The waiting jobs of quaytasks survive a crash only when a store is set. '
          + 'Without one they live in memory.</p>',
      }] },
    }],
    nothing: { words: 'q', body: { items: [], has_more: false, quota_max: 300, quota_remaining: 298 } },
  },
  'hackernews-search': {
    answers: [['harbor-queue waiting', COMMENT], ['quaytasks jobs', STORY]].map(([query, hit]) => ({
      url: 'https://hn.algolia.com/api/v1/search', query: { query, tags: '(story,comment)', hitsPerPage: 8 },
      body: { hits: [hit], nbHits: 1, page: 0, nbPages: 1, hitsPerPage: 8 },
    })),
    nothing: { words: 'query', body: { hits: [], nbHits: 0, page: 0, nbPages: 0, hitsPerPage: 8 } },
  },
  'wikipedia-search': {
    answers: [],
    nothing: { words: 'srsearch', body: { query: { search: [{
      ns: 0, title: 'Job queue', pageid: 9_300_001, timestamp: '2026-08-01T11:20:05Z',
      snippet: 'A <span class="searchmatch">job</span> queue holds jobs that wait for their turn.',
    }] } } },
  },
  'wayback-copy': { answers: [{
    url: 'https://archive.org/wayback/available', query: { url: STORY.url },
    body: {
      url: STORY.url,
      archived_snapshots: { closest: { status: '200', available: true, url: COPY, timestamp: '20260405101112' } },
    },
  }] },
};
/** The other parameters of a word search, for the requests that find nothing. */
const FORM = {
  'wikipedia-search': {
    url: 'https://en.wikipedia.org/w/api.php',
    query: { action: 'query', list: 'search', srlimit: 8, format: 'json', formatversion: 2 },
  },
};

/** @type {import('../unit/research/deep/world.js').Story} */
const QUEUES = {
  question: 'When was version 4.2.0 of the npm package harbor-queue published, which licence does the Python package '
    + 'quaytasks have, and do waiting jobs survive a crash with both of them?',
  plan: {
    kind: 'comparison', takenForGranted: [], fields: ['software'],
    packages: [
      { name: 'harbor-queue', version: '4.2.0', place: 'npm' }, { name: 'quaytasks', version: '', place: 'PyPI' },
      { name: 'dockworker', version: '', place: 'npm' }, // nobody spoke of this one
    ],
    parts: [{
      part: 'Release of harbor-queue 4.2.0', queries: ['harbor-queue 4.2.0 release date'],
      slots: [{
        slot: 'published', want: 'date when version 4.2.0 of harbor-queue was published', form: 'date',
        enough: 'one primary source',
      }],
    }, {
      part: 'Licence of quaytasks', queries: ['quaytasks licence'],
      slots: [{ slot: 'licence', want: 'licence of quaytasks', form: 'text', enough: 'one primary source' }],
    }, {
      part: 'Waiting jobs after a crash', queries: ['harbor-queue waiting jobs crash', 'quaytasks jobs crash'],
      slots: [
        {
          slot: 'harbor', want: 'whether the jobs of harbor-queue survive a crash', form: 'yes or no',
          enough: 'two independent sources',
        },
        {
          slot: 'quay', want: 'whether the jobs of quaytasks survive a crash', form: 'yes or no',
          enough: 'two independent sources',
        },
      ],
    }],
  },
  finds: () => [], // the web search knows nothing: all comes from the tools
  pages: {
    'https://en.wikipedia.org/wiki/Job_queue': {
      title: 'Job queue - Wikipedia',
      text: 'A job queue holds jobs that wait for their turn. A queue that is written to a disk is called persistent. '
        + 'The jobs of harbor-queue and of other persistent queues survive a crash of the program. '
        + 'A queue in memory is faster, and it is empty after a restart.',
    },
    [STORY.url]: new ForgeError('answered HTTP 404 instead of a page.',
      { code: 'E_FETCH_STATUS', details: { status: 404 } }),
    [COPY.replace('20260405101112', '20260405101112id_')]: {
      title: 'A crash test of quaytasks',
      text: 'I wanted to know what is left after the power fails. I started 500 jobs and pulled the plug. '
        + 'With a store on the disk, the waiting jobs of quaytasks were all there after the crash. '
        + 'Without a store, quaytasks started with an empty queue.',
    },
  },
  facts: [
    { says: 'Version 4.2.0 of harbor-queue was published', asked: /was published/,
      claim: 'Version 4.2.0 of harbor-queue was published on npm on 2026-03-09.', value: '2026-03-09' },
    { says: 'The licence of quaytasks 2.1.0', asked: /licence/,
      claim: 'The licence of quaytasks 2.1.0 is MPL-2.0.', value: 'MPL-2.0' },
    { says: 'The description of example-org/harbor-queue', asked: /harbor-queue survive/,
      claim: 'The description of example-org/harbor-queue says that it writes every waiting job to the disk.' },
    { says: 'waiting jobs of harbor-queue were there', asked: /harbor-queue survive/,
      claim: 'All 1,200 waiting jobs of harbor-queue were there after the restart.' },
    { says: 'The jobs of harbor-queue and of other persistent', asked: /harbor-queue survive/,
      claim: 'The jobs of harbor-queue survive a crash of the program.' },
    { says: 'survive a crash only when a store is set', asked: /quaytasks survive/,
      claim: 'The waiting jobs of quaytasks survive a crash only when a store is set.' },
    { says: 'With a store on the disk', asked: /quaytasks survive/,
      claim: 'With a store on the disk, the waiting jobs of quaytasks were all there after the crash.' },
  ],
};

/* ───────────── the tools ───────────── */

/**
 * What stands in front of the entry of an installed tool. It runs in the process of the tool.
 * @param {Recorded & { form?: { url: string, query: object } }} recorded
 */
const withoutInternet = ({ answers, nothing, form }) => `import { createReplay } from './lib/replay.js';
const exchanges = ${JSON.stringify(
    answers.map(({ url, query, body }) => ({ request: { url, query }, response: { body } })),
  )};
const nothing = ${JSON.stringify(nothing ?? null)};
const form = ${JSON.stringify(form ?? null)} ?? exchanges[0].request;
globalThis.fetch = (address, init) => {
  const words = nothing && new URL(address).searchParams.get(nothing.words);
  const isKnown = !words || exchanges.some(({ request }) => request.query[nothing.words] === words);
  const empty = () => ({
    request: { url: form.url, query: { ...form.query, [nothing.words]: words } }, response: { body: nothing.body },
  });
  return createReplay(isKnown ? exchanges : [empty()]).fetch(address, init);
};
`;

/**
 * The world of a story with the real registry in it, and in that the right program of every kit in SOURCES.
 * @param {import('node:test').TestContext} t @param {import('../unit/research/deep/world.js').Story} story
 */
async function worldWithTools(t, story) {
  const world = createWorld(t, story);
  const root = useTempDir(t);
  const paths = {
    ...resolvePaths({ root, home: path.join(root, 'home'), env: {} }),
    builtinCapabilitiesDir: path.join(root, 'builtin'),
  };
  ensureDirs(paths);
  const logger = createLogger({ scope: 'test', level: 'error', stream: { write: () => {} } });
  const services = /** @type {any} */ ({
    db: world.db, settings: world.settings, tools: createToolRegistry(), blueprints: createBlueprintLibrary({ logger }),
  });
  const registry = createCapabilityRegistry({
    db: world.db, clock: world.clock, paths, logger, getServices: () => services,
  });
  for (const [key, recorded] of Object.entries(SOURCES)) {
    const dir = path.join(root, 'projects', key);
    fs.mkdirSync(dir, { recursive: true });
    kitProject(`deep-research/${key}`, kitFixtures(key)[0].code, dir);
    const file = path.join(dir, 'capability.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.tools[0].offers.limits.pauseMs = 1; // how long the bot waits is tested in sources.test.js
    fs.writeFileSync(file, JSON.stringify(manifest));
    const { dir: installed } = await registry.installFromDir(dir, { origin: { projectId: key } });
    const entry = path.join(installed, 'index.js');
    const form = FORM[/** @type {keyof typeof FORM} */ (key)];
    fs.writeFileSync(entry, withoutInternet({ ...recorded, form }) + fs.readFileSync(entry, 'utf8'));
  }
  /** @type {Array<{ name: string, input: any }>} */
  const asked = [];
  Object.assign(world.capabilities, {
    list: registry.list,
    /** @type {typeof registry.invokeTool} */
    invokeTool: (name, tool, input, options) => {
      asked.push({ name, input });
      return registry.invokeTool(name, tool, input, options);
    },
  });
  const questionsTo = (/** @type {string} */ name) => asked.filter((one) => one.name === name)
    .map(({ input }) => input.query ?? input.url);
  return { ...world, asked, questionsTo };
}

/** The page that each tool brought into the report. */
const BROUGHT = {
  'npm-facts': 'https://www.npmjs.com/package/harbor-queue/v/4.2.0',
  'pypi-facts': 'https://pypi.org/project/quaytasks/',
  'github-search': REPOSITORY.html_url,
  'stackexchange-search': QUESTION.link,
  'hackernews-search': 'https://news.ycombinator.com/item?id=90000001',
  'wikipedia-search': 'https://en.wikipedia.org/wiki/Job_queue',
  'wayback-copy': COPY,
};

test('seven real tools give one report: each is asked in the way it needs', { timeout: 180_000 }, async (t) => {
  const { run, questionsTo, web } = await worldWithTools(t, QUEUES);
  const { answerMd, citations, report } = await run({ size: 'medium' });

  assert.deepEqual(citations.map((/** @type {any} */ { uri }) => uri).sort(), Object.values(BROUGHT).sort());
  for (const { tool, problem } of report.sources) assert.equal(problem, '', tool);

  // A register is asked for names, each once and only where it belongs; one that nobody spoke of is not asked for.
  assert.deepEqual([questionsTo('npm-facts'), questionsTo('pypi-facts')], [['harbor-queue 4.2.0'], ['quaytasks']]);
  // Sources that find only what has every word get few, and when that finds nothing still fewer.
  for (const name of ['github-search', 'stackexchange-search', 'hackernews-search']) {
    for (const question of questionsTo(name)) assert.ok(question.split(' ').length <= 2, `${name}: ${question}`);
  }
  const words = questionsTo('github-search');
  assert.deepEqual(words.slice(0, 2), ['harbor-queue 4.2.0', 'harbor-queue']);
  assert.ok(questionsTo('wikipedia-search')[0].split(' ').length > 9, 'the whole question');

  assert.deepEqual(questionsTo('wayback-copy'), [STORY.url]);
  assert.ok(web.fetches.includes(STORY.url));
  const ofCopy = answerMd.split('\n').find((line) => line.startsWith('| 6 |')) ?? '';
  assert.match(ofCopy, /crash test of quaytasks/);
  assert.ok(ofCopy.includes(
    '**read in a stored copy of 5 April 2026, because the page itself could not be opened**'), ofCopy);
});

// @ts-check
/** The kits in roadmaps/: every one can be used, and a mistake in one is named. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { all, parseXml, textIn } from '../../../roadmaps/deep-research/base/lib/xml.js';
import { MAX_FACTS_CHARS, listKits, loadKit, readKit } from '../../../src/builder/kits.js';
import { describeStacks, getStack, listStacks } from '../../../src/builder/stacks.js';
import { writeRoadmap } from '../../helpers/roadmap.js';
import { ROOT, kitFixtures } from '../../helpers/kits.js';
import { useTempDir } from '../../helpers/tmp.js';

const ROADMAPS = path.join(ROOT, 'roadmaps');
const NAMES = fs.readdirSync(ROADMAPS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
const KITS = NAMES.flatMap((roadmap) => listKits(ROOT, roadmap).map((kit) => ({ ...kit, roadmap, id: `${roadmap}/${kit.key}` })));
const readJson = (/** @type {string} */ file) => JSON.parse(fs.readFileSync(path.join(ROADMAPS, file), 'utf8'));

test('a roadmap lists its kits, all of them and no other', () => {
  for (const roadmap of NAMES) {
    assert.deepEqual([...readJson(`${roadmap}/roadmap.json`).items].sort(), listKits(ROOT, roadmap).map(({ key }) => key));
  }
});

test('all code of the shared bases passes the type check', { timeout: 120_000 }, () => {
  execFileSync(process.execPath, [path.join(ROOT, 'node_modules/typescript/bin/tsc'), '-p', path.join(ROADMAPS, 'tsconfig.json')], { cwd: ROOT });
});

/** @typedef {[need: string, isThere: (cases: any[]) => boolean]} Need what a set of cases must have */
/** A source can be broken while its answer looks good. @type {Need[]} */
const ASKS_A_SOURCE = [
  ['an error inside a good answer, and a good answer without its list', (cases) => cases.filter(({ expectError, exchanges }) =>
    expectError === 'SourceError' && exchanges.every((/** @type {any} */ { response }) => (response.status ?? 200) === 200)).length >= 2],
];
/** Without a source nothing can be refused or missing, but the page that is read can be anything. @type {Need[]} */
const READS_A_PAGE = [
  ['a page without any day, for which the answer is null', (cases) => cases.some(({ input, expect }) => input.html && expect.date === null)],
  ['a page whose data for search engines cannot be read', (cases) => cases.some(({ input: { html } }) =>
    html.split('<script type="application/ld+json">').slice(1).some((/** @type {string} */ rest) => !isJson(rest.split('</script>')[0])))],
  ['a page with tags that are only text: in a comment, in a script or a title, and in an attribute', (cases) => cases.some(({ input: { html } }) =>
    [/<!--[^>]*<(?:meta|time)\b/i, /<(?:script|style|title|textarea)>[^<]*<(?:meta|time)\b/i, /=(?:'[^']*|"[^"]*)<(?:meta|time)\b/i]
      .every((place) => place.test(html)))],
];
const needsOf = (/** @type {string} */ form) => (form === 'date' ? READS_A_PAGE : ASKS_A_SOURCE);
const isJson = (/** @type {string} */ text) => { try { return Boolean(JSON.parse(text)); } catch { return false; } };

for (const { id, roadmap, key, capability } of KITS) {
  test(`${id}: can be used, and is complete`, () => {
    const stack = loadKit(ROOT, `kit:${id}`);
    const files = stack.scaffold({ name: key, slug: key, spec: /** @type {any} */ (null) });
    const [visible, hidden] = ['recorded', 'held-back'].map((file) => readJson(`${id}/${file}.json`).cases);

    const both = [...visible, ...hidden].map((/** @type {any} */ { input }) => JSON.stringify(input));
    assert.equal(new Set(both).size, both.length, 'every input stands in one case only');
    const all = JSON.stringify(files) + stack.conventions + JSON.stringify(stack.fixed);
    for (const { input } of hidden) for (const value of Object.values(input)) {
      if (typeof value === 'string' && value.length > 3) assert.ok(!all.includes(JSON.stringify(value).slice(1, -1)), `"${value}" is only asked for in the answers that are kept back`);
    }
    for (const [name, cases] of Object.entries({ visible, hidden })) {
      for (const [need, isThere] of needsOf(readJson(`${id}/item.json`).form)) {
        assert.ok(isThere(cases), `the ${name} answers need ${need}`);
      }
    }
    // Names of persons and their addresses are not needed to build a tool. "git@" is no person, but part of an address of code.
    assert.doesNotMatch(JSON.stringify([visible, hidden]), /\b(?!git@)[\w.+-]+@[\w-]+\.[a-z]{2,}|"(?:email|avatar_url|gravatar_id|orcid)":/i);
    assert.equal(JSON.parse(files['capability.json']).name, capability);
    assert.ok(roadmap && kitFixtures(key).filter(({ name }) => name !== 'right').length >= 5, 'at least five broken programs show what is caught');
  });
}

test('a tool says how it wants to be asked when a whole search phrase would find nothing', () => {
  /** @param {string} key */
  const asksOf = (key) => readJson(`deep-research/${key}/item.json`).manifest.tools[0].offers.asks ?? 'words';
  // Registers know one name. The others find only what has every word. A new kit need not stand here.
  const expected = {
    'npm-facts': 'name', 'pypi-facts': 'name', 'arxiv-search': 'few words', 'github-search': 'few words',
    'hackernews-search': 'few words', 'stackexchange-search': 'few words', 'wikipedia-search': 'words',
    'europepmc-search': 'words', 'openalex-search': 'words', 'owid-search': 'words',
    'github-issues': 'few words', 'endoflife-facts': 'name',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, asksOf(key)])), expected);
});

test('a kit is a stack that only a build which names it gets', () => {
  const stack = getStack('kit:deep-research/wikipedia-search', { dir: path.join(ROOT, 'starters') });
  assert.deepEqual([stack?.foundation, stack?.needsTests, stack?.fixed?.spec.stack], [true, false, 'kit:deep-research/wikipedia-search']);
  assert.equal(getStack('kit:deep-research/wikipedia-search')?.title, stack?.title);
  assert.ok(!listStacks().some(({ id }) => id.startsWith('kit:')));
  assert.doesNotMatch(describeStacks(), /kit:/);
  assert.doesNotMatch(JSON.stringify(stack), /held-back/, 'what is written of a stack holds no answer that is kept back');
  assert.match(stack?.conventions ?? '', /never a result[\s\S]*The function returns `\{ results[\s\S]*FACTS ABOUT THE SOURCE\nThe search of Wikipedia/);
});

test('a kit that does not exist', () => {
  for (const id of ['deep-research/nothing', 'nothing/wikipedia-search', 'deep-research/../deep-research/wikipedia-search', '../roadmaps/deep-research', 'deep-research', '']) {
    assert.throws(() => loadKit(ROOT, `kit:${id}`), { code: 'E_NOT_FOUND', message: /^Not found: kit ".*"\. A build can only use a kit that has/ }, id);
  }
  assert.deepEqual(listKits(ROOT, 'nothing'), []);
  assert.deepEqual(listKits(ROOT, '../roadmaps'), []);
});

test('a list of kits needs only their names', (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { name: 'tools', items: ['one'] });
  assert.deepEqual(listKits(root, 'tools'), [{ key: 'one', title: 'ONE', capability: 'one-tool' }]);
  assert.equal(readKit(root, 'tools', 'one').item.manifest.description, 'Finds one.');
  assert.throws(() => loadKit(root, 'kit:tools/one'), { code: 'E_VALIDATION' });
  fs.writeFileSync(path.join(root, 'roadmaps/tools/one/item.json'), '{');
  assert.throws(() => listKits(root, 'tools'), { code: 'E_VALIDATION', message: /item\.json cannot be read/ });
});

test('a mistake in a kit is named before anything is built from it', (t) => {
  const root = useTempDir(t);
  const from = path.join(ROADMAPS, 'deep-research');
  const to = path.join(root, 'roadmaps/deep-research');
  for (const part of ['base', 'rules', 'crossref-check']) fs.cpSync(path.join(from, part), path.join(to, part), { recursive: true });
  const kit = path.join(to, 'crossref-check');
  /** @param {string} file @param {(value: any) => void} change */
  const edit = (file, change) => {
    const value = JSON.parse(fs.readFileSync(path.join(from, 'crossref-check', file), 'utf8'));
    change(value);
    fs.writeFileSync(path.join(kit, file), JSON.stringify(value));
  };
  for (const [file, change, message] of /** @type {[string, (value: any) => void, RegExp][]} */ ([
    ['item.json', (item) => { item.facts = 'x'.repeat(MAX_FACTS_CHARS + 1); }, /facts/],
    ['item.json', (item) => { item.form = 'poem'; }, /has the form "poem", but there is no .*poem\.md/],
    ['item.json', (item) => { item.note = 'x'; }, /note/],
    ['item.json', (item) => { item.manifest.version = 'one'; }, /The manifest in .* is wrong/],
    ['item.json', (item) => { item.manifest.entry = 'main.js'; }, /must have the entry "index\.js"/],
    ['item.json', (item) => { item.manifest.tools.push({ ...item.manifest.tools[0], name: 'second' }); }, /exactly one tool/],
    ['item.json', (item) => { delete item.manifest.tools[0].offers; }, /what its tool offers/],
    ['item.json', (item) => { item.plan.files[0].path = 'src/other.js'; }, /must have the file src\/check\.js/],
    ['item.json', (item) => { item.plan.files[0].path = '../check.js'; }, /plan/],
    ['recorded.json', (recorded) => { recorded.cases.length = 4; }, /recorded\.json has 4 recorded cases/],
    ['held-back.json', (heldBack) => { delete heldBack.cases[0].exchanges; }, /held-back\.json are not complete/],
    ['held-back.json', (heldBack) => { heldBack.cases[0].exchanges[0].request.url = 'https://other.example/works'; }, /asks other\.example, which is not among the hosts/],
    ['held-back.json', (heldBack) => { heldBack.cases[0].input = { doi: '10.1000/182' }; }, /the input for/],
  ])) {
    for (const name of ['item.json', 'recorded.json', 'held-back.json']) edit(name, () => {});
    assert.doesNotThrow(() => loadKit(root, 'kit:deep-research/crossref-check'));
    edit(file, change);
    assert.throws(() => loadKit(root, 'kit:deep-research/crossref-check'), { code: 'E_VALIDATION', message }, String(message));
  }
});

test('the rules explain how XML is read, and their example gives what they say', () => {
  const rules = fs.readFileSync(path.join(ROOT, 'roadmaps/deep-research/rules/common.md'), 'utf8');
  const [, xml] = /`(<shop>.*<\/shop>)`/.exec(rules) ?? [];
  const [, code, result] = /`const shop = parseXml\(await getText\(url\)\); (.+?)` gives `(.+?)`/.exec(rules) ?? [];
  assert.ok(xml && code && result, 'the rules need an example for XML');
  const run = new Function('shop', 'all', 'textIn', `return [${code}, ${result}]`);
  const [got, said] = run(parseXml(xml), all, textIn);
  assert.deepEqual(got, said);
});

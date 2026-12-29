/** Names for the registers of software packages: where they come from, and which register is asked for them. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ForgeError } from '../../../../src/core/errors.js';
import { gatherPages } from '../../../../src/research/deep/pages.js';
import {
  decides, homesOf, isForRegister, isNameOf, namesToAsk, ownNameOf, packageOf, packagesAskedFor, packagesOf,
  registersIn, saysNothing,
} from '../../../../src/research/deep/names.js';
import { searchAll } from '../../../../src/research/deep/search.js';
import { briefFor, claimOf, createDesk, documentOf, slot } from './desk.js';

/** @param {string} id @param {string} host @param {Function} [call] @param {object} [more] */
const register = (id, host, call = () => ({ results: [] }), more = {}) => ({
  id, role: 'research.search', title: id, goodFor: ['software'], asks: 'name', hosts: [host], schema: null,
  limits: { pauseMs: 0, perDay: null }, timeoutMs: 1_000, built: false, call: async (input) => call(input), ...more,
});
const NPM = register('cap.npm', 'registry.npmjs.org');
const PYPI = register('cap.pypi', 'pypi.org');
const REGISTERS = registersIn([NPM, PYPI]);

const packagesIn = (known, ...packages) => packagesOf({ packages }, { registers: REGISTERS, known })
  .map(({ name, version, place }) => [name, version, place].join('|'));
const thing = (name, place, version = '') => ({ name, version, place });

test('registers: what each one holds is known by its address, another one is called by it', () => {
  assert.deepEqual(REGISTERS.map(({ place, holds }) => [place, holds]),
    [['npm', 'JavaScript and Node.js'], ['PyPI', 'Python']]);
  const other = [register('cap.gems', 'gems.example'), { ...NPM, asks: 'words' }, { ...NPM, id: 'x', asks: undefined }];
  assert.deepEqual(registersIn(other).map(({ place }) => place), ['gems.example']);
  assert.equal(registersIn([NPM, { ...NPM, id: 'cap.npm2' }]).length, 1, 'one of two for the same register');
});

test('only names and versions that stand in the question or in what was read', () => {
  const known = 'Does Mossy 5 still run on Node.js 18, and what about @fern/tea-pot?';
  assert.deepEqual(packagesIn(known, thing('mossy', 'npm', '5'), thing('@fern/tea-pot', 'npm'), thing('kelp', 'npm')),
    ['mossy|5|npm', '@fern/tea-pot||npm']);
  // A model writes what it remembers: the version that was asked for is the one in the question.
  assert.deepEqual(packagesIn(known, thing('mossy', 'npm', '5.0.0')), ['mossy|5|npm']);
  assert.deepEqual(packagesIn('Is mossy any good?', thing('mossy', 'npm', '4.2.1')), ['mossy||npm']);
  assert.deepEqual(packagesIn('What is new in fern-py v2.1?', thing('fern-py', 'PyPI', 'v2.1')), ['fern-py|2.1|PyPI']);
  assert.deepEqual(packagesOf({ packages: 'mossy' }, { registers: REGISTERS, known }), []);
  assert.deepEqual(packagesOf(null, { registers: REGISTERS, known }), []);
});

test('a name goes to the register where it belongs', () => {
  // "tidal" is a package of both. The question speaks of one language, whatever the model says.
  assert.deepEqual(packagesIn('Is tidal for Python still kept up?', thing('tidal', 'npm')), ['tidal||PyPI']);
  assert.deepEqual(packagesIn('Is tidal for Node.js still kept up?', thing('tidal', 'PyPI')), ['tidal||npm']);
  // With both or none the model has to know it.
  assert.deepEqual(packagesIn('tidal in Python or in JavaScript?', thing('tidal', 'PyPI'), thing('tidal', 'npm')),
    ['tidal||PyPI', 'tidal||npm']);
  assert.deepEqual(packagesIn('Is tidal still kept up?', thing('tidal', 'pypi'), thing('tidal', 'somewhere')),
    ['tidal||PyPI']);
  // The register of that language is not installed: then nobody is asked.
  assert.deepEqual(packagesOf({ packages: [thing('tidal', 'npm')] },
    { registers: registersIn([NPM]), known: 'tidal for Python' }), []);
});

test('a list that holds no packages says what it holds, and there a name can have spaces', () => {
  const [ends] = registersIn([register('cap.ends', 'endoflife.date')]);
  assert.match(ends.holds, /languages, databases, systems/);
  const known = 'How long does Window Garden 2030 get support?';
  const made = (place) => packagesOf({ packages: [thing('"Window Garden"', place, '2030')] },
    { registers: [...REGISTERS, ends], known }).map(({ name }) => name);
  assert.deepEqual(made('endoflife.date'), ['Window Garden']);
  // A package has none: what the model writes with one is still a try to spell it.
  assert.deepEqual(packagesIn('What is new in tea-pot?', thing('tea- pot', 'npm')), ['tea-pot||npm']);
});

test('the same package once; two versions of it are two questions', () => {
  const known = 'What changed between mossy 4 and mossy 5?';
  assert.deepEqual(packagesIn(known, thing('mossy', 'npm', '4'), thing('Mossy', 'npm', '5'), thing('mossy', 'npm'),
    thing('mossy', 'npm', '4')), ['mossy|4|npm', 'Mossy|5|npm']);
});

const READ = `Many use kelp. Type "npm install --save-dev kelp@2" or read https://www.npmjs.com/package/%40fern%2Fpot.
For Python there is pip install -r requirements.txt, pip install shore and https://pypi.org/project/dune/#files.`;

test('later rounds: names that a page gives with their register, when a statement speaks of them', (t) => {
  const { study } = createDesk(t, { sources: [NPM, PYPI] });
  study.documents.push(documentOf('P1', READ));
  assert.deepEqual(namesToAsk(study), [], 'a name that stands only in a command is nothing that was asked');
  study.claims.push(claimOf('C1', 'P1', 'Kelp is quick.'), claimOf('C2', 'P1', 'Kelp and shore are alike.'),
    claimOf('C3', 'P1', 'Dune is old.', { support: 'no' }), claimOf('C4', 'P1', 'It needs requirements.txt.'));
  assert.deepEqual(namesToAsk(study).map(({ place, question }) => `${place} ${question}`), ['npm kelp', 'PyPI shore']);
});

/** @param {string} first */
const long = (first) => `${first} ${'It is small, green and easy to keep. '.repeat(3)}`;

test('each name is asked once in a run, few of them, and before anything else', async (t) => {
  const asked = [];
  const call = ({ query }) => {
    asked.push(query);
    if (query === 'fern') throw new ForgeError('down');
    return { results: query === 'none' ? [] : [{
      url: `https://www.npmjs.com/package/${query.replace(' ', '/v/')}`, title: query, snippet: '', kind: 'package',
      text: long(`The newest version of ${query} is 9.8.7.`),
    }] };
  };
  const words = register('cap.words', '', () => ({ results: [1, 2, 3, 4].map((n) => (
    { url: `https://w${n}.example/`, title: 'mossy', snippet: 'mossy', text: long(`Page ${n} is on mossy.`) })) }),
  { asks: 'words', hosts: [] });
  const brief = briefFor('What does mossy need?', [slot('S1.1', 'version')]);
  const npm = register('cap.npm', 'registry.npmjs.org', call);
  const { study, steps, shown } = createDesk(t, { brief, sources: [words, npm] });
  study.packages = ['mossy 5', 'fern', 'mossy 4', 'none', 'more'].map((name) => {
    const [first, version = ''] = name.split(' ');
    return { name: first, version, place: 'npm' };
  });
  await searchAll(study, [{ query: 'mossy needs', slots: ['S1.1'] }], 1);
  assert.deepEqual(asked, ['mossy 5', 'fern', 'mossy 4', 'none'], 'at most four in a run of this size');
  assert.equal(shown[0], 'Looking up mossy 5 on npm');
  // Its entries are read first, also when they stand on one site.
  const urls = (await gatherPages(study, 1, 3)).map(({ page }) => page.url);
  assert.deepEqual(urls, ['https://www.npmjs.com/package/mossy/v/5', 'https://www.npmjs.com/package/mossy/v/4',
    'https://w1.example/']);
  // In the next round nothing is asked again, also not what failed or what is known with a version.
  study.packages.push({ name: 'mossy', version: '', place: 'npm' });
  await searchAll(study, [{ query: 'mossy leaves', slots: ['S1.1'] }], 2);
  assert.equal(asked.length, 4);
  assert.equal(new Set(steps).size, steps.length);
});

test('without a register nobody asks for names', async (t) => {
  const { study } = createDesk(t);
  study.packages = [{ name: 'mossy', version: '', place: 'npm' }];
  assert.deepEqual([namesToAsk(study), await searchAll(study, [], 1)], [[], false]);
});

test('an entry about another thing says nothing about the version or licence of a package', () => {
  const packages = [{ name: 'mossy', version: '', place: 'npm' }, { name: '@fern/kelp', version: '', place: 'npm' }];
  const homes = new Map([['mossy', '']]);
  const isUseless = (title, ask, more = {}) =>
    saysNothing({ title, kind: 'repository', ...more }, ask, { packages, homes });
  for (const ask of ['licence of mossy', 'whether mossy is still maintained']) {
    assert.ok(isUseless('someone/mossy-parser', ask), ask);
    for (const title of ['moss/mossy', 'moss/mossy.js', 'moss/node-mossy']) assert.ok(!isUseless(title, ask), title);
  }
  assert.ok(isUseless('fern/tools', 'licence of @fern/kelp') && !isUseless('fern/kelp', 'licence of @fern/kelp'));
  assert.ok(isUseless('mossy 5.1.0', 'licence of @fern/kelp', { kind: 'package' }));
  assert.ok(!isUseless('@fern/kelp 1.0.0', 'newest version of @fern/kelp', { kind: 'package' }));
  // When its code was changed is not when a version was published, and only the register knows that.
  const ofRegister = ['newest version of mossy', 'date when mossy 5 was published', 'Node.js version that mossy needs'];
  for (const ask of ofRegister) assert.ok(isUseless('moss/mossy', ask), ask);
  // A register that has no entry for the name leaves the question to those who have the code.
  assert.ok(!isUseless('fern/kelp', 'newest version of @fern/kelp'));
  // Whoever looks for others wants others, and a page is about more than its title says.
  assert.ok(!isUseless('someone/algae', 'alternatives to mossy that are still maintained'));
  assert.ok(!isUseless('someone/algae', 'how mossy keeps its jobs'));
  assert.ok(!isUseless('someone/algae', 'licence of the most used library'));
  assert.ok(!isUseless('A test of mossy-parser', 'licence of mossy', { kind: 'page' }));
});

test('one source is enough where it is the place that decides: the register, the project, its own site', () => {
  const entry = { kind: 'package', title: 'mossy 4.2.0', class: 'data', url: 'https://www.npmjs.com/package/mossy' };
  const code = { kind: 'repository', title: 'moss/mossy.js', class: 'maker', url: 'https://github.com/moss/mossy.js' };
  const page = { kind: '', title: 'Changelog', class: 'maker', url: 'https://mossy.example/changelog' };
  for (const [from, ask, who] of [
    [entry, 'newest version of mossy', 'register'], [entry, 'day of publication of mossy 4.2.0', 'register'],
    [entry, 'licence of mossy', 'register'], [entry, 'number of stars of mossy', ''], [entry, 'licence of ferny', ''],
    [entry, 'what is new in version 4 of mossy', ''], [entry, 'known bugs in version 4 of mossy', ''],
    [entry, 'packages like mossy with the same licence', ''],
    [code, 'licence of mossy', 'project'], [code, 'whether mossy had code changes in 2026', 'project'],
    [code, 'newest version of mossy', ''], [code, 'licence of ferny', ''],
    [page, 'release date of mossy 4', 'project'], [page, 'release date of ferny 4', ''],
    [{ ...page, class: 'press' }, 'release date of mossy 4', ''],
  ]) assert.equal(decides(from, ask, ask), who, `${from.title}: ${ask}`);
  // In a list the question names no program. There the row says whose fact it is.
  assert.equal(decides(code, 'licence of the program', 'moss/mossy.js'), 'project');
});

test('of several repositories with the name of a package only the one its register names is its own', async (t) => {
  const entry = (title, licence) => ({
    title, kind: 'repository', url: `https://github.com/${title}`, snippet: 'mossy',
    text: `The licence of ${title} is ${licence}. The repository ${title} has ${title.length} stars on GitHub.`,
  });
  const ofRegister = {
    title: 'mossy 5.1.0', kind: 'package', snippet: '', url: 'https://www.npmjs.com/package/mossy',
    text: 'The licence of mossy 5.1.0 is ISC. '
      + 'The address https://github.com/Moss/mossy.js.git holds the source code of mossy.',
  };
  const npm = register('cap.npm', 'registry.npmjs.org', () => ({ results: [ofRegister] }));
  const code = { ...register('cap.code', 'code.example', () => ({ results: [entry('someone/mossy', 'MIT'),
    entry('moss/mossy.js', 'ISC'), entry('someone/mossy-tea', 'MIT')] })), asks: 'few words' };
  const licence = slot('S1.1', 'licence of mossy');
  const { study } = createDesk(t, { sources: [npm, code], brief: briefFor('Which licence has mossy?', [licence]) });
  study.packages = [{ name: 'mossy', version: '', place: 'npm' }];
  await searchAll(study, [{ query: 'mossy licence', slots: ['S1.1'] }], 1);
  assert.deepEqual([...homesOf(study)], [['mossy', 'moss/mossy.js']]);
  // Nobody searches for "mossy" there any more, because the project is found by its address. Another search does.
  assert.deepEqual([...study.candidates.values()].map(({ title }) => title), ['mossy 5.1.0', 'moss/mossy.js']);
  await searchAll(study, [{ query: 'tea timer', slots: ['S1.1'] }], 1);
  assert.deepEqual((await gatherPages(study, 1, 5)).map(({ page }) => page.title), ['mossy 5.1.0', 'moss/mossy.js']);
  // With another open point the others are read, but not for the licence.
  study.brief = briefFor('Which licence has mossy, and what is like it?', [licence, slot('S1.2', 'programs like it')]);
  assert.deepEqual((await gatherPages(study, 2, 5)).map(({ page, readFor }) => [page.title, ...readFor]),
    [['someone/mossy-tea', 'S1.1'], ['someone/mossy', 'S1.1']]);
});

test('a repository can have another name than its package, and only the register says so', () => {
  const homes = new Map([['kelp-worker', 'kelp/worker'], ['mossy', 'moss/mossy.js'], ['fern', '']]);
  const code = (title, more = {}) => ({ kind: 'repository', title, ...more });
  assert.deepEqual(['kelp/worker', 'Kelp/Worker', 'moss/mossy.js', 'other/worker'].map((title) =>
    packageOf(code(title), homes)), ['kelp-worker', 'kelp-worker', '', '']);
  // Several packages in one repository: then nobody can tell of which of them it speaks.
  assert.equal(packageOf(code('kelp/worker'), new Map([...homes, ['kelp-cli', 'kelp/worker']])), '');
  assert.equal(packageOf({ kind: 'package', title: 'kelp/worker' }, homes), '');
  const page = code('kelp/worker', { about: 'kelp-worker' });
  assert.equal(ownNameOf(page), 'kelp-worker');
  for (const name of ['kelp/worker', 'kelp-worker', 'worker']) assert.ok(isNameOf(name, page), name);
  for (const name of ['kelp', '', 'mossy']) assert.ok(!isNameOf(name, page), name);
});

test('an entry of a register says nothing about another package whose name is alike', () => {
  const packages = ['mossy', 'fern_pot'].map((name) => thing(name));
  const says = (title, ask) => !saysNothing({ kind: 'package', title }, ask, { packages });
  assert.ok(says('mossy 5.1.0', 'licence of mossy') && says('Fern-Pot 1.0.0', 'licence of fern_pot'));
  assert.ok(!says('node-mossy 1.0.0', 'licence of mossy') && !says('mossy.js 1.0.0', 'newest version of mossy'));
});

test('of a list: when a thing was published is told by its register, and when it was changed by the project', () => {
  const homes = new Map([['mossy', 'moss/mossy.js']]);
  const isLeft = (ask, title = 'moss/mossy.js', kind = 'repository') => isForRegister({ kind, title }, ask, homes);
  assert.ok(isLeft('date when the package was last published'));
  assert.ok(isLeft('newest version') && isLeft('Tag der letzten Veröffentlichung'));
  assert.ok(!isLeft('day of the last change or of the newest version') && !isLeft('licence it is published under'));
  assert.ok(!isLeft('newest version', 'fern/fern'), 'no register has it, so its project may know');
  assert.ok(!isLeft('newest version', 'mossy 5.1.0', 'package'));
  // The entry of a project tells only when its code was changed, whatever its maker writes about it.
  const changed = 'The description of fern/fern on GitHub is "The latest version of Fern". '
    + 'The code of fern/fern was last changed on 2026-12-26.';
  const ofFern = (ask, text) => isForRegister({ kind: 'repository', title: 'fern/fern', text }, ask, homes);
  assert.ok(ofFern('date when the package was last published', changed) && ofFern('newest version', changed));
  assert.ok(!ofFern('day of the last change', changed) && !ofFern('licence', changed));
  assert.ok(!ofFern('newest version', `${changed} The newest release of fern/fern is 2.1.`));
});

test('a question for packages names one register, and one for programs or for two languages names none', () => {
  for (const [question, place] of [
    ['Which npm packages draw tides?', 'npm'], ['Welche Python-Pakete zeichnen Gezeiten?', 'PyPI'],
    ['Which programs for Node.js draw tides?', ''], ['Which packages draw tides?', ''],
    ['Which npm packages and which Python packages draw tides?', ''], ['Which Python tools make a packaged app?', ''],
  ]) assert.equal(packagesAskedFor(question), place, question);
});

test('where the code of a package lies is known also when nobody named the package', () => {
  const entry = (name, home) => [name, { kind: 'package', title: `${name} 1.0.0`,
    text: `The address https://github.com/${home} holds the source code of ${name}.` }];
  const candidates = new Map([entry('mossy', 'Moss/mossy.js'), entry('fern', 'fern/fern')]);
  const homes = homesOf({ candidates, packages: [{ name: 'Mossy', version: '', place: 'npm' }], leads: [] });
  assert.deepEqual([...homes], [['Mossy', 'moss/mossy.js'], ['fern', 'fern/fern']]);
});

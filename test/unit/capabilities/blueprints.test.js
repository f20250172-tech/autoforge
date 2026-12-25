// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createBlueprintLibrary, loadBuiltinBlueprints } from '../../../src/capabilities/blueprints.js';
import { resolvePaths } from '../../../src/core/paths.js';
import { useTempDir } from '../../helpers/tmp.js';

function recordingLogger() {
  /** @type {string[]} */
  const lines = [];
  /** @type {import('../../../src/types.js').Logger} */
  const logger = {
    debug() {},
    info: (m) => void lines.push(`info ${m}`),
    warn: (m) => void lines.push(`warn ${m}`),
    error: (m) => void lines.push(`error ${m}`),
    child: () => logger,
  };
  return { logger, lines };
}

/** @param {string} dir @param {Record<string, unknown>} [overrides] */
function writeBlueprint(dir, overrides = {}) {
  fs.mkdirSync(path.join(dir, 'template'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'blueprint.json'), JSON.stringify({
    name: 'shop',
    version: '1.0.0',
    title: 'Shop',
    description: 'A shop',
    keywords: ['shop', 'online store', 'cart'],
    templateDir: 'template',
    configFile: 'c.json',
    configSchema: { type: 'object' },
    customization: { guidance: 'g' },
    verify: [{ name: 't', cmd: 'node', args: [] }],
    run: { cmd: 'node', args: [], portEnv: 'PORT', defaultPort: 1, healthPath: '/' },
    ...overrides,
  }));
  return dir;
}

test('registers, replaces from the same source, refuses another source', (t) => {
  const root = useTempDir(t);
  const library = createBlueprintLibrary(recordingLogger());
  const dir = writeBlueprint(path.join(root, 'a'));
  const record = library.register(dir, 'builtin');
  assert.equal(record.dir, dir);
  assert.equal(library.get('shop'), record);
  writeBlueprint(dir, { version: '1.1.0' });
  assert.equal(library.register(dir, 'builtin').manifest.version, '1.1.0');
  assert.equal(library.list().length, 1);
  assert.throws(() => library.register(dir, 'capability:x'), { code: 'E_CONFLICT' });
  library.unregister('shop');
  assert.equal(library.get('shop'), undefined);
});

test('errors name the file and the problems', (t) => {
  const root = useTempDir(t);
  const library = createBlueprintLibrary(recordingLogger());
  /** @param {string} name @param {RegExp} problem */
  const fails = (name, problem) => {
    assert.throws(() => library.register(path.join(root, name), 'x'), (/** @type {any} */ err) => {
      assert.equal(err.code, 'E_VALIDATION');
      assert.ok(err.message.includes(path.join(root, name, 'blueprint.json')), err.message);
      assert.match(err.message, problem);
      return true;
    });
  };
  fails('missing', /does not exist/);
  fs.mkdirSync(path.join(root, 'broken'));
  fs.writeFileSync(path.join(root, 'broken', 'blueprint.json'), '{ nope');
  fails('broken', /JSON/);
  writeBlueprint(path.join(root, 'invalid'), { verify: [], version: 'x' });
  fails('invalid', /verify: must have at least 1 item/);
  writeBlueprint(path.join(root, 'untemplated'), { templateDir: 'nowhere' });
  fails('untemplated', /"nowhere" does not exist/);
  writeBlueprint(path.join(root, 'file'), { templateDir: 'blueprint.json' });
  fails('file', /not a folder/);
  assert.deepEqual(library.list(), []);
});

test('matching needs two distinct keywords and whole words', (t) => {
  const root = useTempDir(t);
  const library = createBlueprintLibrary(recordingLogger());
  library.register(writeBlueprint(path.join(root, 'a')), 'builtin');

  const hit = library.match('Build an ONLINE-STORE with a cart!');
  assert.equal(hit?.blueprint.manifest.name, 'shop');
  assert.deepEqual(hit?.matched, ['online store', 'cart']);
  assert.equal(hit?.score, 3 / 4);
  assert.equal(library.match('shop with online store and cart')?.score, 1);

  assert.equal(library.match('shop shop shop'), null, 'a repeated keyword counts once');
  assert.equal(library.match('shopping cartography online stores'), null, 'parts of words do not count');
  assert.equal(library.match('online cart'), null, 'half a phrase does not count');
  assert.equal(library.match(''), null);
});

test('the best blueprint wins, and two weak words are not enough in a long list', (t) => {
  const root = useTempDir(t);
  const library = createBlueprintLibrary(recordingLogger());
  const filler = Array.from({ length: 30 }, (_, i) => `word${i}`);
  library.register(writeBlueprint(path.join(root, 'a'), {
    name: 'support', keywords: ['customer', 'order', 'live chat', 'Café', ...filler],
  }), 'builtin');
  assert.equal(library.match('import customer and order rows from csv'), null);
  const hit = library.match('a CAFÉ with live chat for every customer');
  assert.deepEqual(hit?.matched, ['customer', 'live chat', 'café']);
  assert.ok(hit && hit.score > 0.15 && hit.score <= 1);

  library.register(writeBlueprint(path.join(root, 'b')), 'builtin');
  assert.equal(library.match('customer order live chat shop cart online store')?.blueprint.manifest.name, 'shop');
});

test('loading built-ins logs invalid ones and never throws', (t) => {
  const root = useTempDir(t);
  const { logger, lines } = recordingLogger();
  const library = createBlueprintLibrary({ logger });
  writeBlueprint(path.join(root, 'good'));
  writeBlueprint(path.join(root, 'bad'), { name: 'BAD' });
  fs.mkdirSync(path.join(root, 'empty'));
  fs.writeFileSync(path.join(root, 'README.txt'), '');
  assert.deepEqual(loadBuiltinBlueprints(library, root).map((r) => r.manifest.name), ['shop']);
  assert.deepEqual(library.list().map((r) => r.source), ['builtin']);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^error Blueprint bad is not usable: .*name: must be/);
  assert.deepEqual(loadBuiltinBlueprints(library, path.join(root, 'nowhere')), []);
  assert.match(lines[1], /^warn/);
});

test('the shipped blueprints are valid and matched by typical requests only', () => {
  const { logger, lines } = recordingLogger();
  const library = createBlueprintLibrary({ logger });
  loadBuiltinBlueprints(library, resolvePaths({ env: {} }).blueprintsDir);
  assert.deepEqual(lines, []);
  assert.ok(library.get('support-site'));
  const request = 'Build a website for my furniture business with WhatsApp chat and customer support';
  assert.equal(library.match(request)?.blueprint.manifest.name, 'support-site');
  for (const other of ['a CLI that renames photos by date', 'a snake game in the browser', 'a todo app']) {
    assert.equal(library.match(other), null, other);
  }
});

// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { UsageError, closest, editDistance, parseArgs, splitCommand } from '../../../src/cli/args.js';

/** @type {import('../../../src/cli/args.js').FlagSpecs} */
const FLAGS = {
  name: { type: 'string', help: '' },
  wait: { type: 'boolean', negated: true, help: '' },
  priority: { type: 'integer', help: '' },
  limit: { type: 'integer', min: 1, max: 10, help: '' },
  mode: { type: 'string', choices: ['auto', 'blueprint', 'scratch'], help: '' },
  gate: { type: 'string', list: true, choices: ['spec', 'plan', 'release'], help: '' },
  follow: { type: 'boolean', short: 'f', help: '' },
};
const REST = [{ name: 'request', required: true, rest: true }];

/** @param {string[]} tokens @param {any} [spec] */
const parse = (tokens, spec = { flags: FLAGS, positionals: REST }) => parseArgs(tokens, spec);

/** @param {string[]} tokens @param {RegExp} message @param {any} [spec] */
const rejects = (tokens, message, spec) => assert.throws(() => parse(tokens, spec), (err) => {
  assert.ok(err instanceof UsageError);
  assert.match(err.message, message);
  return true;
});

test('valid command lines', () => {
  /** @type {Array<[string[], Record<string, unknown>, string]>} */
  const cases = [
    [['a small app'], {}, 'a small app'],
    [['a', 'small', 'app'], {}, 'a small app'],
    [['app', '--name', 'My "best" app'], { name: 'My "best" app' }, 'app'],
    [['--name=a=b', 'app'], { name: 'a=b' }, 'app'],
    [['app', '--name='], { name: '' }, 'app'],
    [['app', '--name=--odd'], { name: '--odd' }, 'app'],
    [['app', '--no-wait'], { wait: false }, 'app'],
    [['app', '--wait', '-f'], { wait: true, follow: true }, 'app'],
    [['app', '--follow=false'], { follow: false }, 'app'],
    [['app', '--priority', '-5'], { priority: -5 }, 'app'],
    [['--gate', 'spec,plan', '--gate', 'plan,release', 'app'], { gate: ['spec', 'plan', 'release'] }, 'app'],
    [['app', '--', '--name', 'x'], {}, 'app --name x'],
    [['app', '-', '5', '-5'], {}, 'app - 5 -5'],
    [['a chat \u2014 with replies'], {}, 'a chat \u2014 with replies'],
    [['app', '\u2014', 'fast'], {}, 'app \u2014 fast'],
    [['-q', 'app', '--home', 'C:\\My Data'], { quiet: true, home: 'C:\\My Data' }, 'app'],
  ];
  for (const [tokens, flags, request] of cases) {
    assert.deepEqual(parse(tokens), { flags, args: { request } }, JSON.stringify(tokens));
  }
  assert.deepEqual(parse(['--help']).flags, { help: true }, 'help does not need the required arguments');
});

test('invalid command lines say what is wrong', () => {
  rejects(['app', '--nmae', 'x'], /Unknown option "--nmae"\. Did you mean "--name"\?/);
  rejects(['app', '--nowait'], /Did you mean "--no-wait"\?/);
  rejects(['app', '--no-name'], /Unknown option "--no-name"/);
  rejects(['app', '--constructor'], /Unknown option/);
  rejects(['app', '-x'], /Unknown option "-x"/);
  rejects(['app', '--name'], /--name needs a value/);
  rejects(['app', '--name', '--wait'], /--name needs a value/);
  rejects(['app', '--wait=maybe'], /does not take a value/);
  rejects(['app', '--priority', '1.5'], /whole number/);
  rejects(['app', '--priority='], /whole number/);
  rejects(['app', '--limit', '11'], /between 1 and 10/);
  rejects(['app', '--mode', 'scrach'], /does not accept "scrach".*Did you mean "scratch"\?/);
  rejects(['app', '--gate', 'spec,ship'], /does not accept "ship"/);
  rejects(['app', '--gate', ','], /does not accept ""/);
  rejects(['app', '\u2014name', 'x'], /long dash.*--name/);
  rejects([], /Missing <request>/);
  rejects(['  '], /Missing <request>/);
  rejects(['one', 'two'], /Unexpected argument "two"/, { positionals: [{ name: 'id', required: true }] });
});

test('a key on the command line is refused without repeating it', () => {
  for (const tokens of [['--key', 'sk-secret-123'], ['--api-key=sk-secret-123'], ['--token', 'sk-secret-123']]) {
    assert.throws(() => parse(tokens), (err) => {
      assert.match(err.message, /--key-env/);
      assert.doesNotMatch(err.message, /sk-secret/);
      return true;
    });
  }
  assert.throws(() => parse(['--ky=sk-secret-123']), (err) => !err.message.includes('sk-secret'));
});

test('--json with and without an answer', () => {
  /** @type {any} */
  const spec = { flags: { json: { type: 'json', help: '' } }, positionals: [{ name: 'id' }] };
  assert.equal(parse(['t1', '--json', '{"a":1}'], spec).flags.json, '{"a":1}');
  assert.equal(parse(['t1', '--json', '@answer.json'], spec).flags.json, '@answer.json');
  assert.deepEqual(parse(['--json', 't1'], spec), { flags: { json: true }, args: { id: 't1' } });
  assert.equal(parse(['t1', '--json', '{"a":1}', '--json'], spec).flags.json, '{"a":1}');
});

test('the command is found behind global options and in groups', () => {
  /** @param {string[]} words */
  const kindOf = (words) => {
    const name = words.join(' ');
    if (['build', 'cap list'].includes(name)) return 'command';
    return name === '' || name === 'cap' ? 'group' : 'none';
  };
  assert.deepEqual(
    splitCommand(['--home', 'x', 'build', '--name', 'y'], kindOf),
    { words: ['build'], rest: ['--name', 'y'], globals: { home: 'x' } },
  );
  assert.deepEqual(
    splitCommand(['cap', '--json', 'list'], kindOf),
    { words: ['cap', 'list'], rest: [], globals: { json: true } },
  );
  assert.deepEqual(splitCommand(['cap', 'lst', 'x'], kindOf), { words: ['cap'], rest: ['lst', 'x'], globals: {} });
  assert.throws(() => splitCommand(['--nmae', 'build'], kindOf), UsageError);
});

test('closest finds typos, not coincidences', () => {
  assert.equal(editDistance('biuld', 'build'), 1);
  assert.equal(closest('biuld', ['build', 'runs']), 'build');
  assert.equal(closest('proj', ['projects', 'runs']), 'projects');
  assert.equal(closest('zebra', ['build', 'runs']), undefined);
  assert.equal(closest('', ['a']), undefined);
  assert.equal(closest('x'.repeat(5000), ['build']), undefined);
});

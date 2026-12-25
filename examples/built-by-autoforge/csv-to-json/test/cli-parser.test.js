import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/cli-parser.js';

test('parseArgs parses positional input file argument', () => {
  const res = parseArgs(['input.csv']);
  assert.equal(res.inputFile, 'input.csv');
  assert.equal(res.help, false);
  assert.equal(res.version, false);
  assert.equal(res.pretty, false);
  assert.equal(res.outFile, null);
  assert.equal(res.parseError, null);
});

test('parseArgs parses single and multiple --filter arguments', () => {
  const res = parseArgs(['input.csv', '--filter', 'status=active', '--filter', 'age=30']);
  assert.equal(res.inputFile, 'input.csv');
  assert.equal(res.filters.length, 2);

  const first = res.filters[0];
  const second = res.filters[1];

  const col1 = first.column ?? first.col ?? first.key;
  const val1 = first.value ?? first.val;
  assert.equal(col1, 'status');
  assert.equal(val1, 'active');

  const col2 = second.column ?? second.col ?? second.key;
  const val2 = second.value ?? second.val;
  assert.equal(col2, 'age');
  assert.equal(val2, '30');
});

test('parseArgs parses --select option into array of columns', () => {
  const res = parseArgs(['--select', 'name,email,age', 'data.csv']);
  assert.equal(res.inputFile, 'data.csv');
  assert.deepEqual(res.selectCols, ['name', 'email', 'age']);
});

test('parseArgs parses --pretty and --out options', () => {
  const res = parseArgs(['data.csv', '--pretty', '--out', 'result.json']);
  assert.equal(res.inputFile, 'data.csv');
  assert.equal(res.pretty, true);
  assert.equal(res.outFile, 'result.json');
});

test('parseArgs parses --help and --version flags', () => {
  const resHelp = parseArgs(['--help']);
  assert.equal(resHelp.help, true);

  const resVersion = parseArgs(['--version']);
  assert.equal(resVersion.version, true);
});

test('parseArgs reports parseError when required values are missing', () => {
  const resOut = parseArgs(['--out']);
  assert.ok(resOut.parseError);

  const resFilter = parseArgs(['--filter']);
  assert.ok(resFilter.parseError);
});

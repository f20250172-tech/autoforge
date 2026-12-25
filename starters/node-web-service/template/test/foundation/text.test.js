// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createLog } from '../../lib/log.js';
import { csv, csvFile, escapeHtml, safeFileName } from '../../lib/service.js';
import { readEnvironment, readSettings } from '../../lib/settings.js';
import { tempDir } from './helper.js';

test('typed HTML is shown as text, in elements and in quoted attributes', () => {
  assert.equal(escapeHtml('<a title="x" id=\'y\'>Smith & Sons</a>'),
    '&lt;a title=&quot;x&quot; id=&#39;y&#39;&gt;Smith &amp; Sons&lt;/a&gt;');
  assert.deepEqual([escapeHtml(null), escapeHtml(undefined), escapeHtml(0)], ['', '', '0']);
});

test('a spreadsheet runs nothing that somebody typed', () => {
  const formulas = ['=1+1', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1', '\n=1', '\uff1d1+1', '-', '+44 =x'];
  const cells = csv(formulas.map((text) => [text])).slice(1);
  for (const line of cells.split('\r\n').slice(0, -1)) assert.match(line, /^"?'/, cells);
  assert.equal(cells.split('\r\n').length - 1, formulas.length);
});

test('typed text begins no formula in the middle either, where a program separates cells by something else', () => {
  /** @type {[string, string][]} */
  const cases = [
    ['hi;=1+1;', "hi;'=1+1;"], ['a\t@SUM(A1)', "a\t'@SUM(A1)"], ['a\r\n=1+1', "a\r\n'=1+1"], ['a,-2+3', "a,'-2+3"],
    ['x;"=1+1;', 'x;"\'=1+1;'], ['a;\uff1d1', "a;'\uff1d1"], ['a;;=1;=2', "a;;'=1;'=2"], ['a;-5+1', "a;'-5+1"],
    // A comma is a decimal sign where semicolons separate: the cell is not a number that ends before it.
    ['a;-2,3+cmd', "a;'-2,3+cmd"], ['a;-2,3+4;1', "a;'-2,3+4;1"], ['a\t+1,=x', "a\t'+1,'=x"], ['a;-5,x', "a;'-5,x"],
  ];
  for (const [typed, expected] of cases) {
    assert.equal(csv([[typed]]).slice(1).trimEnd().replace(/^"([\s\S]*)"$/, '$1').replaceAll('""', '"'), expected);
  }
});

test('lists of numbers, signs inside of words and ordinary sentences stay as they were typed', () => {
  for (const text of ['1;-5;+3,5', 'a, -b', 'Smith-Jones, a+b=c', 'Mon-Fri; 10-12', 'me@example.com,you@example.com',
    '1,-5\n-6', 'x;-2,3;+4', 'x;-2,3']) {
    assert.equal(csv([[text]]).slice(1), `"${text}"\r\n`.replace(/^"([^,;\n]*)"/, '$1'), text);
  }
});

test('names, phone numbers and amounts stay usable in a CSV file', () => {
  assert.equal(csv([['Name', 'Phone', 'Sum', 'Note'], ['Smith & Sons, "Ltd"', '+447911123456', '-5.20', 'a\nb'],
    ['O\'Brien', null, 3, true]]),
    '\ufeffName,Phone,Sum,Note\r\n"Smith & Sons, ""Ltd""",+447911123456,-5.20,"a\nb"\r\nO\'Brien,,3,true\r\n');
});

test('rows of the database become a table with headings', () => {
  assert.equal(csv([{ id: 1, name: 'Ada' }, { id: 2, name: 'Bob' }]), '\ufeffid,name\r\n1,Ada\r\n2,Bob\r\n');
  assert.equal(csv([]), '\ufeff');
});

test('the name of a download is harmless on every system', () => {
  for (const [name, expected] of [
    ['appointments.csv', 'appointments.csv'], ['../../etc/passwd', 'etc-passwd'],
    ['a"\r\nSet-Cookie: x', 'a-Set-Cookie-x'],
    ['Müller & Søn.csv', 'Muller-S-n.csv'], ['.htaccess', 'htaccess'], ['con.csv', 'file-con.csv'],
    ['', 'file-download'],
    ['李', 'file-download'],
  ]) assert.equal(safeFileName(name), expected, name);
  assert.equal(csvFile('x".csv', []).headers['Content-Disposition'], 'attachment; filename="x-.csv"');
});

test('log lines hide secrets, stay in one line, and never fail', () => {
  /** @type {string[]} */
  const lines = [];
  const log = createLog({ write: (line) => lines.push(line), now: () => 0 });
  log.info('Hello\n2026-01-01 ERROR forged', { password: 'hunter2', apiKey: 'abc', name: 'Ada\u001b[31m', big: 1n });
  assert.equal(lines[0].match(/\n/g)?.length, 1);
  assert.match(lines[0], /^1970-01-01T00:00:00\.000Z INFO {2}Hello\\u000a2026/);
  assert.doesNotMatch(lines[0], /hunter2|abc|\u001b/);
  const circle = {};
  Object.assign(circle, { circle });
  log.error('odd', { circle });
  createLog({ write() { throw new Error('disk full'); } }).error('x');
  log.error('failed', { err: new Error('why', { cause: new Error('deeper') }) });
  assert.match(String(lines.at(-1)), /Error: why[\s\S]*caused by: deeper/);
});

test('settings have safe defaults and empty values count as not set', () => {
  assert.deepEqual(readSettings({ PORT: '', HOST: ' ' }), {
    port: 3000, host: '127.0.0.1', dataDir: './data', trustProxy: false, publicUrl: '', adminPassword: '',
    defaultCountry: '',
  });
  const set = readSettings({ PORT: '0', TRUST_PROXY: 'Fly-Client-IP', PUBLIC_URL: 'https://a.example/',
    ADMIN_PASSWORD: ' 8 chars ' });
  assert.deepEqual([set.port, set.trustProxy, set.publicUrl, set.adminPassword],
    [0, 'fly-client-ip', 'https://a.example', ' 8 chars ']);
  assert.deepEqual(['1', '2', 'true', 'off'].map((v) => readSettings({ TRUST_PROXY: v }).trustProxy), [1, 2, 1, false]);
});

test('DEFAULT_COUNTRY is a calling code; the letters of a country stop the start', () => {
  for (const [typed, code] of [['49', '49'], ['+44', '44'], ['0049', '49'], [' 1 ', '1'], ['358', '358']]) {
    assert.equal(readSettings({ DEFAULT_COUNTRY: typed }).defaultCountry, code, typed);
  }
  for (const typed of ['DE', 'GB', '0', '1234', '+', '4 9']) {
    assert.throws(() => readSettings({ DEFAULT_COUNTRY: typed }), { message: 'Please correct these settings: '
      + `DEFAULT_COUNTRY must be a calling code such as 49 or 44, not ${typed}.` });
  }
});

test('all wrong settings are named at once, a secret without its value', () => {
  assert.throws(() => readSettings({ PORT: '80a', TRUST_PROXY: 'ture', PUBLIC_URL: 'example.com',
    ADMIN_PASSWORD: 'abc123' }),
    (/** @type {any} */ err) => {
      for (const name of ['PORT', 'TRUST_PROXY', 'PUBLIC_URL', 'ADMIN_PASSWORD']) assert.match(err.message,
          new RegExp(name));
      assert.doesNotMatch(err.message, /abc123/);
      return true;
    });
});

test('the file .env is read in the forms that editors write, and the environment wins', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(readEnvironment(dir, { PORT: '1' }), { PORT: '1' });
  const file = path.join(dir, '.env');
  const text = '# comment\r\nPORT=4000\r\nADMIN_PASSWORD="a # b"\r\n';
  for (const bytes of [Buffer.from(text), Buffer.from(`\ufeff${text}`), Buffer.from(`\ufeff${text}`, 'utf16le')]) {
    fs.writeFileSync(file, bytes);
    assert.deepEqual(readEnvironment(dir, { PORT: '5000' }), { PORT: '5000', ADMIN_PASSWORD: 'a # b' });
  }
});

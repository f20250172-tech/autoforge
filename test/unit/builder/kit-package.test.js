// @ts-check
/** The parts of the shared base for tools that look up one thing by its name: a package and its versions. */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { SourceError, findJson, getJson, partIn } from '../../../roadmaps/deep-research/base/lib/http.js';
import {
  codeAddress, codeAddressAmong, findVersion, licenceOf, packageAsked, packageResult, shortText,
} from '../../../roadmaps/deep-research/base/lib/package.js';

test('findJson: null only when the source itself says that it does not have the thing', async (t) => {
  const server = http.createServer((req, res) => {
    const [status, body] = /** @type {Record<string, [number, string]>} */ ({
      '/there': [200, '{"name":"x"}'], '/missing': [404, '{"error":"Not found"}'], '/page': [404, '<html>404</html>'],
      '/text': [404, 'Not found'], '/empty': [404, ''], '/gone': [410, '{"error":"gone"}'],
      '/refused': [403, '{"error":"no"}'],
    })[String(req.url)] ?? [500, '{"error":"broken"}'];
    res.writeHead(status).end(body);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(undefined)); });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  assert.deepEqual(await findJson(`${url}/there`), { name: 'x' });
  assert.equal(await findJson(`${url}/missing`), null);
  for (const [path, status] of /** @type {[string, number][]} */ ([
    ['page', 404], ['text', 404], ['empty', 404], ['gone', 410], ['refused', 403], ['broken', 500],
  ])) {
    const said = (/** @type {unknown} */ err) => err instanceof SourceError && err.status === status;
    await assert.rejects(findJson(`${url}/${path}`), said, path);
  }
  // For a search it stays an error.
  await assert.rejects(getJson(`${url}/missing`), /SourceError: the source answered HTTP 404: \{"error":"Not found"\}/);
});

test('partIn: an object of the answer, or an error with the words of the source', () => {
  assert.deepEqual(partIn({ query: { pages: {} } }, 'query.pages'), {});
  for (const [answer, said] of /** @type {[unknown, RegExp][]} */ ([
    [{ error: 'the index is away' }, /without the part versions: the index is away$/],
    [{ versions: null }, /without the part versions$/],
    [{ versions: [] }, /without the part/], [{ versions: 'text' }, /without the part/], [null, /without the part/],
  ])) assert.throws(() => partIn(answer, 'versions'), { name: 'SourceError', message: said }, JSON.stringify(answer));
});

test('packageAsked: the name and the version, in all the ways in which people write them', () => {
  for (const [text, name, version] of [
    ['fastify', 'fastify', ''], ['fastify 5.0.0', 'fastify', '5.0.0'], ['fastify@5.0.0', 'fastify', '5.0.0'],
    ['  React  v19 ', 'React', '19'], ['@types/node', '@types/node', ''],
    ['@types/node@20.1.0', '@types/node', '20.1.0'], ['@types/node 20', '@types/node', '20'],
    ['flask==2.31.0', 'flask', '2.31.0'], ['flask[async]>=2.31', 'flask', '2.31'],
    ['django version 4.2', 'django', '4.2'], ['vue 3.5.0-beta.1', 'vue', '3.5.0-beta.1'],
    ['torch 2.0.0.post1', 'torch', '2.0.0.post1'], ['next 13.x', 'next', '13'], ['fastify 5.0.0.', 'fastify', '5.0.0'],
    ['"fastify" 5.0.0?', 'fastify', '5.0.0'], ['fastify (5.0.0)', 'fastify', '5.0.0'],
    ['lodash.merge', 'lodash.merge', ''], ['base64-js', 'base64-js', ''], ['fastify release date', 'fastify', ''],
    ['7zip-bin 5', '7zip-bin', '5'], ['a&b#c?', 'a&b#c?', ''], ['zope.interface', 'zope.interface', ''],
    ['@', '@', ''],
  ]) assert.deepEqual(packageAsked(text), { name, version }, text);
});

test('findVersion: the one that is meant, and never one that is not there', () => {
  const versions = ['0.1.0', '5.0.0-beta.1', '5.0.10', '5.0.2', '5.1.0', '5.10.0', '19.0.0', '19.1.0', '4.2', '4.2.1',
    '2.0rc1', '3.0.0-rc.1'];
  for (const [wanted, found] of [
    ['19.1.0', '19.1.0'], ['19', '19.0.0'], ['v19', '19.0.0'], ['19.0', '19.0.0'], ['4.2.0', '4.2'], ['4.2', '4.2'],
    ['2.0RC1', '2.0rc1'], ['5', '5.0.2'], ['5.0', '5.0.2'], ['5.1', '5.1.0'], ['5.0.0', ''], ['5.0.1', ''], ['3', ''],
    ['20', ''], ['1', ''], ['', ''],
  ]) assert.equal(findVersion(versions, wanted), found, wanted);
});

test('codeAddress: every form in which npm holds a repository becomes the address that a person can open', () => {
  const kite = 'https://github.com/wind/kite';
  for (const [sent, address] of /** @type {[unknown, string][]} */ ([
    [{ type: 'git', url: 'git+https://github.com/wind/kite.git' }, kite],
    [{ type: 'git', url: 'git+ssh://git@github.com/wind/kite.git' }, kite], ['github:wind/kite', kite],
    [{ url: 'wind/kite', directory: 'packages/tail' }, kite], ['wind/kite#next', kite],
    ['git://github.com/wind/kite.git', kite],
    ['git@github.com:wind/kite.git', kite], ['git+ssh://git@github.com:wind/kite.git#v1.2', kite],
    ['git+https://github.com/wind/kite.git#main', kite], ['http://github.com/wind/kite/', kite],
    ['github.com/wind/kite', kite], [' https://github.com/wind/kite.git ', kite], ['GitHub:wind/kite', kite],
    // What stands before the "@" can be a password.
    ['https://mia:s3cret@github.com/wind/kite', kite], ['https://mia:12345@github.com/wind/kite', kite],
    ['git+https://s3cr@t@github.com/wind/kite.git', kite],
    ['gitlab:wind/tails/kite', 'https://gitlab.com/wind/tails/kite'],
    ['bitbucket:wind/kite', 'https://bitbucket.org/wind/kite'],
    ['gist:11081aaa281', 'https://gist.github.com/11081aaa281'],
    ['https://github.com/wind/kite/tree/main/packages/tail', `${kite}/tree/main/packages/tail`],
    // The port is that of git, but one of the web belongs to the address.
    ['ssh://git@code.kite.example:2222/wind/kite.git', 'https://code.kite.example/wind/kite'],
    ['https://code.kite.example:8443/wind/kite', 'https://code.kite.example:8443/wind/kite'],
    // Short names, but names all the same.
    ['wind/n', 'https://github.com/wind/n'], ['https://github.com/w/n', 'https://github.com/w/n'],
  ])) assert.equal(codeAddress(sent), address, JSON.stringify(sent));
});

test('codeAddress: what is no place on the web gives no address', () => {
  for (const sent of [
    undefined, null, '', ' ', 7, true, [], {}, { url: null }, { url: {} }, { type: 'git' }, 'none', 'see the readme',
    'kite', '../wind/kite', './wind/kite', '/home/mia/kite', 'C:\\wind\\kite', 'file:///home/mia/kite',
    'git+file:///home/mia/kite', 'javascript:alert(1)//wind/kite', 'data:text/html,<b>kite</b>', 'mia@kite.example',
    'https://', 'https://github.com', 'https://github.com/', 'github:', 'http://localhost/wind/kite',
    'http://localhost:3000/wind/kite', 'https://127.0.0.1/wind/kite', 'https://https://github.com/wind/kite',
    'https://github.com/wind/kite and more',
    // Words that are written with a "/", in the place where npm would take "owner/name" for a project on GitHub.
    'n/a', 'N/A', 'and/or', 'w/o', 'I/O', { url: 'n/a' },
    // These hosts answer git, but they show no page.
    'git@ssh.dev.azure.com:v3/wind/kites/kite', 'wind@vs-ssh.visualstudio.com:v3/wind/kites/kite',
    'ssh://git@ssh.github.com:443/wind/kite.git', 'ssh://git@altssh.gitlab.com:443/wind/kite.git',
  ]) assert.equal(codeAddress(sent), '', JSON.stringify(sent));
});

test('codeAddress: what is as long as a page is no address, and is not read as one', () => {
  for (const sent of [
    `https://github.com/wind/${'x'.repeat(100_000)}`, `wind/${'-'.repeat(100_000)}`, '@'.repeat(100_000),
    `git@${'a.'.repeat(50_000)}com:x/y`, `https://${'a@'.repeat(50_000)}kite.example/x`,
  ]) {
    const from = performance.now();
    assert.equal(codeAddress(sent), '', sent.slice(0, 40));
    assert.ok(performance.now() - from < 500, `${sent.slice(0, 40)} takes too long`);
  }
  const deep = `https://github.com/wind/kite/tree/main/${'packages/'.repeat(20)}tail`;
  assert.equal(codeAddress(deep), deep);
});

test('codeAddressAmong: the link with the name of the source code, and none that only has such a word in it', () => {
  const kite = 'https://github.com/wind/kite';
  for (const label of [
    'Source', 'source', 'Sources', 'Source Code', 'Source-Code', 'Repository', 'Code', 'CODE', 'GitHub', 'GitHub: repo',
  ]) {
    assert.equal(codeAddressAmong({ Homepage: 'https://kite.example/a', [label]: `git+${kite}.git` }), kite, label);
  }
  // All of these are names of links on PyPI, and none leads to the code.
  for (const label of ['CI: GitHub', 'CI: GitHub Actions', 'GitHub: issues', 'Code of Conduct', 'Coverage: codecov',
    'Funding-GitHub', 'Homepage', 'Download', 'Issues', 'Bug Tracker', 'Changelog', 'Source of the data', '']) {
    assert.equal(codeAddressAmong({ [label]: `${kite}/actions` }), '', label);
  }
  assert.equal(codeAddressAmong({
    'CI: GitHub': `${kite}/actions`, 'GitHub: issues': `${kite}/issues`, 'GitHub: repo': kite,
  }), kite);
  // The first one that leads somewhere.
  const several = { Code: 'UNKNOWN', Repository: null, Source: `${kite}/`, GitHub: 'https://b.example/c' };
  assert.equal(codeAddressAmong(several), kite);
  for (const none of [null, undefined, {}, '', [], { Source: 7 }]) {
    assert.equal(codeAddressAmong(none), '', JSON.stringify(none));
  }
});

const MIT = 'License :: OSI Approved :: MIT License';
const BSD = 'License :: OSI Approved :: BSD License';
/** The beginning of a licence, as many packages have it in one line. */
const WHOLE = 'Copyright 2010 The Kite Makers  Redistribution and use in source and binary forms, with or without '
  + 'modification, are permitted provided that the following conditions are met:  1.  Redistributions of source code '
  + 'must retain the above copyright notice, this list of conditions and the following disclaimer.';

test('licenceOf: the first of the three places of PyPI that names a licence', () => {
  for (const [expression, license, classifiers, licence] of /** @type {[unknown, unknown, unknown, string][]} */ ([
    ['MIT OR Apache-2.0', 'GPL', [BSD], 'MIT OR Apache-2.0'], [null, 'Apache 2.0', [BSD], 'Apache 2.0'],
    [undefined, undefined, ['Development Status :: 4 - Beta', BSD, 'Topic :: Software Development'], 'BSD License'],
    ['', ' MIT \n', [BSD], 'MIT'], [' ', 'Python (MIT style)', [], 'Python (MIT style)'],
    [null, 'Apache License, Version 2.0', null, 'Apache License, Version 2.0'],
    [null, 'BSD-like (http://kite.example/license.html)', [], 'BSD-like (http://kite.example/license.html)'],
    // PyPDF4, docker-py, suds and others: something stands there, but it names no licence.
    ...['', '  ', 'UNKNOWN', 'unknown', 'None', 'N/A', '(specified using classifiers)', 'See LICENSE', 'see the file',
      'LICENSE', 'LICENSE.txt', 'license.md', 'Please see LICENSE', 'LICENSE file', 'file: LICENSE', 'TBD', 'Todo',
      'not specified', '-', '# my-kite', 7, {}, []].map((text) => [null, text, [BSD], 'BSD License']),
    // The whole licence, with line breaks (scipy) and without them (Flask-WTF, luigi).
    [null, 'MIT License\n\nCopyright (c) 2020', [BSD], 'BSD License'],
    [null, 'MIT License\rCopyright', [BSD], 'BSD License'],
    [null, WHOLE, [BSD], 'BSD License'], [null, 'Copyright (c) 2020 The Kite Makers', [BSD], 'BSD License'],
    // reportlab writes the notice behind the name.
    [null, 'BSD license (see license.txt for details), Copyright (c) 2000-2025, Kite Inc.', [BSD],
      'BSD license (see license.txt for details)'],
    [null, 'MIT (Copyright 2020 Kite)', [], 'MIT'], [null, 'MIT, (c) 2020 Kite', [], 'MIT'],
    [null, 'MIT © Kite', [], 'MIT'],
    [null, 'Public domain, no copyright', [], 'Public domain, no copyright'],
    // Several, as CherryPy and docutils have them: what is approved comes first.
    [null, null, ['License :: Freely Distributable', BSD], 'BSD License, Freely Distributable'],
    [null, null, [BSD, 'License :: Public Domain', MIT, BSD], 'BSD License, MIT License, Public Domain'],
    [null, null, ['License :: OSI Approved', 'License :: Other/Proprietary License'], 'Other/Proprietary License'],
    [null, null, ['License :: OSI Approved'], ''], [null, '', [], ''], [null, 'UNKNOWN', null, ''],
    [null, WHOLE, [], ''],
    // The whole text, and nothing else to go by (desktop-ai-core, phorganize): most of them begin with their names.
    [null, 'MIT License\n\n    Copyright (c) 2020 Kite\n\nPermission is granted', [], 'MIT License'],
    [null, `The MIT License (MIT)  Copyright 2020 Kite ${'Permission is granted. '.repeat(20)}`, null, 'MIT License'],
    [null, 'Apache License\n        Version 2.0, January 2004', [], 'Apache License Version 2.0'],
    [null, 'GNU General Public License\n  Version 3, 29 June 2007', [], 'GNU General Public License Version 3'],
    [null, 'BSD 3-Clause License\n\nCopyright', [], 'BSD 3-Clause License'],
    [null, 'Copyright (c) 2020 Kite\n\nThis is like the MIT License.', [], ''],
  ])) {
    const info = { license_expression: expression, license, classifiers };
    assert.equal(licenceOf(info), licence, JSON.stringify(info));
  }
  assert.equal(licenceOf({}), '');
});

test('shortText: plain text, and a long one ends with a whole word', () => {
  assert.equal(shortText('Flies <b>high</b> &amp;\n far'), 'Flies high & far');
  for (const none of [null, undefined, '', 7, {}]) assert.equal(shortText(none), '');
  const exact = `${'wind '.repeat(99)}kites`;
  assert.equal(exact.length, 500);
  assert.equal(shortText(exact), exact);
  assert.equal(shortText(`${exact}s`), `${'wind '.repeat(99)}…`);
  // An address at the end goes as a whole. Without any space, or after a very early one, nothing can wait for a word.
  const address = `https://kite.example/${'a'.repeat(100)}`;
  assert.equal(shortText(`${'wind '.repeat(90)}${address}`), `${'wind '.repeat(90)}…`);
  for (const text of ['風'.repeat(70_000), `kite ${'風'.repeat(900)}`, '🪁'.repeat(900), `a${'🪁'.repeat(900)}`]) {
    const told = shortText(text);
    assert.ok(told.length <= 500 && told.length > 490, String(told.length));
    assert.ok(told.isWellFormed() && text.startsWith(told.slice(0, -2)) && told.endsWith(' …'), told.slice(-5));
  }
});

test('shortText: a text full of tags without an end does not hold up the tool', () => {
  const start = performance.now();
  for (const piece of ['<a ', '"<b ', '<!--', '&amp']) assert.ok(shortText(piece.repeat(200_000)).length <= 500);
  // Without a limit the first one alone takes more than twenty seconds.
  assert.ok(performance.now() - start < 5_000);
});

const KITE = {
  source: 'Hub', name: 'Kite', wanted: '', found: '', newest: '2.0', url: 'https://hub.example/kite',
  versions: ['1.0', '1.1', '2.0', '2.1b1', '3.0-rc.1', '1.2.post1', '1.3', '1.4', '0.9'],
  times: {
    '1.0': '2020-01-01T10:00:00Z', 1.1: '2020-01-01T12:00:00Z', '2.0': '2021-05-01T00:00:00Z',
    '2.1b1': '2022-01-01T00:00:00Z', '3.0-rc.1': '2022-01-02T00:00:00Z',
    '1.2.post1': '2020-03-01T00:00:00Z', 1.3: '2020-04-01T00:00:00Z', 1.4: '2020-05-01T00:00:00Z',
  },
};

test('packageResult: what is known in sentences, the last versions by their exact time, without trial versions', () => {
  assert.deepEqual(packageResult(KITE), {
    title: 'Kite 2.0', id: 'Kite@2.0', kind: 'package', url: 'https://hub.example/kite', date: '2021-05-01',
    warning: '',
    text: 'The newest version of Kite on Hub is 2.0, published on 2021-05-01. '
      + 'The first day of Kite on Hub was 2020-01-01. The number of versions of Kite on Hub is 9. '
      + 'The last versions of Kite on Hub: 2.0 (2021-05-01), 1.4 (2020-05-01), 1.3 (2020-04-01), '
      + '1.2.post1 (2020-03-01), 1.1 (2020-01-01).',
  });
});

test('packageResult: an asked version, texts with tags, and a day that nobody knows', () => {
  const { text, date, title, warning } = packageResult({
    ...KITE, wanted: '1.0', found: '1.0', first: '2019-12-31T23:00:00Z', licence: 'MIT', program: 'Python',
    range: '>=3.9', address: 'https://code.example/kite', description: 'Flies <b>high</b> &amp; far',
    warning: 'Slow &amp; <i>old</i>.',
  });
  assert.equal(title, 'Kite 1.0');
  assert.equal(date, '2020-01-01');
  assert.equal(warning, 'Slow & old.');
  for (const sentence of [
    'Version 1.0 of Kite was published on Hub on 2020-01-01.', 'The first day of Kite on Hub was 2019-12-31.',
    'The licence of Kite 2.0 is MIT.', 'Version 2.0 of Kite needs Python >=3.9.',
    'The address https://code.example/kite holds the source code of Kite.',
    'The description of Kite on Hub is "Flies high & far". Slow & old.',
  ]) assert.ok(text.includes(sentence), sentence);

  const unknown = packageResult({ ...KITE, wanted: '0.9', found: '0.9', licence: null, range: undefined });
  assert.equal(unknown.date, undefined);
  assert.doesNotMatch(unknown.text, /Version 0\.9|There is no version|licence|needs|undefined|null/);
  const missing = packageResult({ ...KITE, wanted: '7' }).text;
  assert.match(missing, /^There is no version 7 of Kite on Hub\. The newest version/);
});

test('packageResult: "1.5-2" is a correction for Python and a trial version for npm', () => {
  const known = { ...KITE, versions: ['1.0', '1.5-2', '1.6-beta-3'], times: {
    '1.0': '2020-01-01T10:00:00Z', '1.5-2': '2020-02-01T10:00:00Z', '1.6-beta-3': '2020-03-01T10:00:00Z', '2.0': '',
  } };
  assert.match(packageResult({ ...known, program: 'Python' }).text, /: 1\.5-2 \(2020-02-01\), 1\.0 \(2020-01-01\)\./);
  assert.match(packageResult({ ...known, program: 'Node.js' }).text, / on Hub: 1\.0 \(2020-01-01\)\./);
});

test('packageResult: a description as long as a book does not push out what stands behind it', () => {
  const { text } = packageResult({
    ...KITE, licence: 'MIT', program: 'Node.js', range: `>=18 ${'|| >=20 '.repeat(9_000)}`,
    description: 'It flies very high. '.repeat(4_000), keywords: ['wind', 'air'], warning: 'Kite is old.',
  });
  assert.ok(text.length < 2_000, String(text.length));
  assert.match(text, / The description of Kite on Hub is "It flies [^"]+ …"\. The makers of Kite gave it the /);
  assert.ok(text.endsWith(' the keywords "wind, air". Kite is old.'), text.slice(-80));
});

test('packageResult: the sentence about the licence has one full stop at its end', () => {
  for (const [licence, told] of /** @type {[any, string][]} */ ([
    ['MIT.', 'MIT'], ['Kite Terms v2 ...', 'Kite Terms v2'], ['Kite\n  License', 'Kite License'],
    ['(Apache-2.0 OR WTFPL)', '(Apache-2.0 OR WTFPL)'], [['MIT', 'BSD'], 'MIT,BSD'],
  ])) {
    const { text } = packageResult({ ...KITE, licence, program: 'Python', range: '>=3.9' });
    assert.ok(text.endsWith(`). The licence of Kite 2.0 is ${told}. Version 2.0 of Kite needs Python >=3.9.`), text);
  }
  const whole = packageResult({ ...KITE, licence: 'Permission is granted. '.repeat(3_000) }).text;
  assert.match(whole, /is Permission is granted\. .* …\.$/);
  assert.ok(whole.length < 1_000);
  // npm writes "SEE LICENSE IN terms.md" when the licence has no name: that is a place, and nobody knows what is allowed.
  for (const none of ['', ' ', '.', null, undefined, 'SEE LICENSE IN terms.md', 'UNKNOWN', '# Kite']) {
    assert.doesNotMatch(packageResult({ ...KITE, licence: none }).text, /licence/i);
  }
});

/** The keywords as they are told. @param {unknown} keywords */
const toldOf = (keywords) => {
  const { text } = packageResult({ ...KITE, versions: ['2.0'], keywords });
  const told = /\. The makers of Kite gave it the keywords "([^"]+)"\.$/.exec(text)?.[1];
  return told ?? text.split('. ').slice(3).join('. ');
};

test('packageResult: the keywords of the makers, in one sentence between the description and the warning', () => {
  const { text } = packageResult({
    ...KITE, address: 'https://code.example/kite', description: 'The Awesome Wind Factory',
    keywords: ['html', 'css', 'pdf'], warning: 'Kite is old.',
  });
  assert.ok(text.endsWith('The address https://code.example/kite holds the source code of Kite. '
    + 'The description of Kite on Hub is "The Awesome Wind Factory". '
    + 'The makers of Kite gave it the keywords "html, css, pdf". Kite is old.'), text);
});

test('packageResult: keywords in every form in which registers send them', () => {
  const twenty = Array.from({ length: 20 }, (_none, i) => `word${i}`);
  for (const [sent, told] of /** @type {[unknown, string][]} */ ([
    // PyPI has one text, and every maker writes it differently.
    ['html, css, pdf, converter', 'html, css, pdf, converter'], ['pdf,unicode,,png', 'pdf, unicode, png'],
    ['pdf;excel; data  tables;', 'pdf, excel, data tables'], ['pdf lib\n  python', 'pdf, lib, python'],
    ['Imaging', 'Imaging'],
    // A word of an array can be two words, and somebody has written several into one.
    [['data validation', 'xls'], 'data validation, xls'], [['pdf, html', 'css'], 'pdf, html, css'],
    [twenty, twenty.slice(0, 12).join(', ')], [twenty.join(' '), twenty.slice(0, 12).join(', ')],
    [['redis', 'Queue', 'redis', 'queue', 'job'], 'redis, Queue, job'],
    // Nothing may end the sentence, or the quotation, before its time.
    [['a "wind"', '“kite”', 'fly.', 'vue.js', 'node.js!', '.net', 'c++', 'c#'],
      'a wind, kite, fly, vue.js, node.js, .net, c++, c#'],
    [['<b>wind</b>', 'r&amp;d', 'a\nb'], 'wind, r&d, a b'],
    [['wind', 7, null, {}, '', ' ', '--', 'https://kite.example', `${'very '.repeat(12)}long`], 'wind'],
  ])) assert.equal(toldOf(sent), told, JSON.stringify(sent));
});

test('packageResult: no sentence without keywords', () => {
  for (const sent of [undefined, null, '', ' ', ',;', [], [''], [null], {}, 7, false]) {
    assert.equal(toldOf(sent), 'The last versions of Kite on Hub: 2.0 (2021-05-01).', JSON.stringify(sent));
  }
});

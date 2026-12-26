// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { resolvePublicPath } from '../../lib/files.js';
import { start, tempDir } from './helper.js';

/**
 * A service whose public folder has a few files and a neighbour that must stay private.
 * @param {import('node:test').TestContext} t
 */
async function site(t) {
  const dir = tempDir(t);
  const publicDir = path.join(dir, 'public');
  fs.mkdirSync(path.join(publicDir, 'admin'), { recursive: true });
  fs.mkdirSync(path.join(publicDir, 'empty'));
  fs.mkdirSync(path.join(dir, 'public-secret'));
  for (const [name, text] of Object.entries({
    'public/index.html': '<h1>Hello</h1>', 'public/admin/index.html': '<h1>Admin</h1>', 'public/page.js': 'let a;',
    'public/name with spaces é.txt': 'spaces', 'public/.env': 'PRIVATE', 'public/data.bin': '',
    'secret.txt': 'PRIVATE', 'public-secret/secret.txt': 'PRIVATE',
  })) fs.writeFileSync(path.join(dir, name), text);
  return { publicDir, service: await start(t, undefined, { publicDir }) };
}

test('pages and scripts are served with their type, the first page at "/"', async (t) => {
  const { service } = await site(t);
  const page = await service.request('GET', '/');
  assert.deepEqual([page.status, page.text, page.headers['content-type']],
    [200, '<h1>Hello</h1>', 'text/html; charset=utf-8']);
  assert.match(String(page.headers['content-security-policy']), /script-src 'self'/);
  assert.equal((await service.request('GET', '/page.js')).headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal((await service.request('GET', '/name%20with%20spaces%20%C3%A9.txt')).text, 'spaces');
  assert.equal((await service.request('GET', '/data.bin')).status, 200, 'an empty file');
});

test('nothing outside the folder is served, in no spelling', async (t) => {
  const { service } = await site(t);
  for (const address of [
    '/../secret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/admin/../../secret.txt',
    '/..%5csecret.txt', '/..\\secret.txt', '/%252e%252e/secret.txt', '/../public-secret/secret.txt', '//secret.txt',
    '/./../secret.txt', '/....//secret.txt', '/.env', '/%2eenv', '/admin/..', '/secret.txt%00.html', '/C:/secret.txt',
    '/file:///etc/passwd', '/index.html/../../secret.txt', '/index.html/',
  ]) {
    const res = await service.request('GET', address);
    assert.equal(res.status, 404, address);
    assert.doesNotMatch(res.text, /PRIVATE|root:/, address);
  }
});

test('names that Windows reads differently are refused everywhere', () => {
  const root = path.resolve('public');
  for (const address of ['/con', '/NUL.txt', '/com1.html', '/a./b', '/a /b', '/file.txt::$DATA', '/a|b', '/a%0ab']) {
    assert.equal(resolvePublicPath(root, address), null, address);
  }
  assert.equal(resolvePublicPath(root, '/console.html'), path.join(root, 'console.html'));
});

if (process.platform !== 'win32') { // Windows allows links only to administrators
  test('a link that leads out of the folder is not followed', async (t) => {
    const { service, publicDir } = await site(t);
    fs.symlinkSync('../secret.txt', path.join(publicDir, 'link.txt'));
    fs.symlinkSync('page.js', path.join(publicDir, 'inside.js'));
    assert.equal((await service.request('GET', '/link.txt')).status, 404);
    assert.equal((await service.request('GET', '/inside.js')).status, 200);
  });
}

test('a folder with a page is opened with a slash at the end, and never leads to another host', async (t) => {
  const { service } = await site(t);
  const res = await service.request('GET', '/admin');
  assert.deepEqual([res.status, res.headers.location], [308, '/admin/']);
  assert.equal((await service.request('GET', '/admin/')).text, '<h1>Admin</h1>');
  for (const address of ['//evil.example', '/%2fevil.example', '/\\evil.example', '/empty', '/empty/']) {
    const other = await service.request('GET', address);
    assert.deepEqual([other.status, other.headers.location], [404, undefined], address);
  }
});

test('an unchanged file is not sent again, a changed one is', async (t) => {
  const { service, publicDir } = await site(t);
  const first = await service.request('GET', '/page.js');
  assert.equal(first.headers['cache-control'], 'no-cache');
  const headers = { 'if-none-match': String(first.headers.etag) };
  const second = await service.request('GET', '/page.js', { headers });
  assert.deepEqual([second.status, second.text], [304, '']);
  fs.writeFileSync(path.join(publicDir, 'page.js'), 'let a = 1;');
  assert.equal((await service.request('GET', '/page.js', { headers })).text, 'let a = 1;');
  const versioned = await service.request('GET', '/page.js?v=2');
  assert.match(String(versioned.headers['cache-control']), /immutable/);
});

test('files can be read and nothing else', async (t) => {
  const { service } = await site(t);
  const res = await service.request('POST', '/index.html');
  assert.deepEqual([res.status, res.headers.allow], [405, 'GET, HEAD']);
  const head = await service.request('HEAD', '/index.html');
  assert.deepEqual([head.status, head.text, head.headers['content-length']], [200, '', '14']);
});

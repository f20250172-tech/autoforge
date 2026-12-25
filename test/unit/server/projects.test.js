// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { ForgeError } from '../../../src/core/errors.js';
import { rawRequest, startWorld, until } from './helpers.js';

const SERVER = `
import http from 'node:http';
http.createServer((req, res) => res.end('shop')).listen(process.env.PORT, process.env.HOST);
`;
const RUN = { cmd: 'node', args: ['server.mjs'], portEnv: 'PORT', healthPath: '/' };

/**
 * Read a ZIP archive from its central directory, checking sizes and checksums like an extractor does.
 * @param {Buffer} zip
 * @returns {Record<string, string>} content by name
 */
function unzip(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  assert.ok(end >= 0, 'no end-of-archive record');
  /** @type {Record<string, string>} */
  const files = {};
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const body = zip.subarray(start, start + zip.readUInt32LE(at + 20));
    const data = zip.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(body) : body;
    assert.equal(data.length, zip.readUInt32LE(at + 24));
    assert.equal(zlib.crc32(data), zip.readUInt32LE(at + 16));
    files[name] = data.toString('utf8');
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

test('projects are listed with their files', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const project = addProject({
    'README.md': '# Shop', 'src/app.js': '1', 'src/data/prices.js': '2', 'dist/index.html': '3',
    'data/shop.db': '4', 'node_modules/x/index.js': '5', '.git/config': '6',
  });
  assert.deepEqual((await api('GET', '/api/projects')).json.projects, [{ ...project, running: null }]);
  services.engine.createRun({ kind: 'build', title: 'Build', projectId: project.id });
  const { json } = await api('GET', `/api/projects/${project.id}`);
  assert.deepEqual(json.project, project);
  assert.deepEqual(json.files, ['README.md', 'dist/index.html', 'src/app.js', 'src/data/prices.js']);
  assert.deepEqual(json.process, { running: false });
  assert.equal(json.runs.length, 1);
  assert.equal((await api('GET', '/api/projects/nope')).status, 404);

  for (let i = 0; i < 2_001; i++) fs.writeFileSync(path.join(project.dir, `f${i}.txt`), '');
  assert.equal((await api('GET', `/api/projects/${project.id}`)).json.files.length, 2_000);
});

test('text files can be read, others and outside paths cannot', async (t) => {
  const { api, home, addProject } = await startWorld(t);
  const project = addProject({
    'src/app.js': 'const grüße = 1;\n', 'logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]), 'empty.txt': '',
    'exact.txt': 'a'.repeat(400_000), 'long.txt': `${'a'.repeat(399_999)}ü and more`,
  });
  const read = (/** @type {string} */ file) =>
    api('GET', `/api/projects/${project.id}/file?path=${encodeURIComponent(file)}`);

  assert.deepEqual((await read('src/app.js')).json, {
    path: 'src/app.js', content: 'const grüße = 1;\n', truncated: false,
  });
  assert.equal((await read('./src//app.js')).json.path, 'src/app.js');
  assert.deepEqual((await read('empty.txt')).json, { path: 'empty.txt', content: '', truncated: false });
  const exact = (await read('exact.txt')).json;
  assert.deepEqual([exact.content.length, exact.truncated], [400_000, false]);
  const long = (await read('long.txt')).json;
  assert.deepEqual([long.content, long.truncated], ['a'.repeat(399_999), true], 'no half character at the cut');

  fs.writeFileSync(path.join(home, 'secret.txt'), 'top secret');
  const attempts = [
    '../../secret.txt', '..\\..\\secret.txt', 'src/../../../secret.txt', path.join(home, 'secret.txt'), '/etc/passwd',
    'C:\\Windows\\win.ini', '\\\\server\\share', 'src/app.js\0.png', '..', '.../x', '', '   ', 'src', 'logo.png', '.',
  ];
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(home, 'secret.txt'), path.join(project.dir, 'link.txt'));
    fs.symlinkSync(home, path.join(project.dir, 'home'));
    attempts.push('link.txt', 'home/secret.txt');
  }
  for (const file of attempts) {
    const reply = await read(file);
    assert.equal(reply.status, 400, JSON.stringify(file));
    assert.doesNotMatch(reply.text, /top secret/);
  }
  assert.equal((await read('nope.js')).status, 404);
  assert.equal((await read('src/app.js/x')).status, 404);
  assert.equal((await api('GET', `/api/projects/${project.id}/file`)).status, 400);
  assert.equal((await api('GET', '/api/projects/nope/file?path=a')).status, 404);
});

test('a download is a complete ZIP archive and leaves nothing behind', async (t) => {
  const { port, token, api, services, addProject } = await startWorld(t);
  const project = addProject({
    'README.md': '# Shop', 'src/data/prices.js': 'export const a = "ü";', 'dist/index.html': 'x',
    'big.bin': Buffer.alloc(3e6, 7),
    'data/customers.db': 'private', 'node_modules/x/index.js': '5', 'src/node_modules/y.js': '6',
  });
  const reply = await api('GET', `/api/projects/${project.id}/download`);
  assert.equal(reply.status, 200);
  assert.equal(reply.headers['content-type'], 'application/zip');
  assert.equal(reply.headers['content-disposition'], 'attachment; filename="shop-page.zip"');
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.equal(Number(reply.headers['content-length']), reply.buffer.length);
  const files = unzip(reply.buffer);
  assert.deepEqual(Object.keys(files).sort(), ['README.md', 'big.bin', 'dist/index.html', 'src/data/prices.js']);
  assert.equal(files['src/data/prices.js'], 'export const a = "ü";');

  const tmpIsEmpty = () => fs.readdirSync(services.paths.tmpDir).length === 0;
  await until(tmpIsEmpty, 'the temporary files to be deleted');
  // The same when the browser gives up in the middle.
  fs.writeFileSync(path.join(project.dir, 'noise.bin'), randomBytes(4e6));
  await new Promise((resolve, reject) => {
    const headers = { Authorization: `Bearer ${token}` };
    const target = `/api/projects/${project.id}/download`;
    http.get({ host: '127.0.0.1', port, path: target, headers, agent: false }, (res) => {
      res.on('error', () => {});
      res.once('data', () => res.destroy());
      res.on('close', resolve);
    }).on('error', reject);
  });
  await until(tmpIsEmpty, 'the temporary files of an aborted download to be deleted');

  fs.rmSync(project.dir, { recursive: true });
  assert.equal((await api('GET', `/api/projects/${project.id}/download`)).status, 404);
  assert.deepEqual((await api('GET', `/api/projects/${project.id}`)).json.files, []);
  assert.equal((await api('GET', '/api/projects/nope/download')).status, 404);
});

test('a download never contains real settings or databases', async (t) => {
  const { api, addProject } = await startWorld(t);
  const project = addProject({
    'server.js': '1', '.env': 'ADMIN_PASSWORD=x', '.env.local': 'x', 'conf/.env.production': 'x', '.env.example': 'ADMIN_PASSWORD=',
    'shop.db': 'x', 'src/cache.db-wal': 'x', 'src/cache.db-shm': 'x', 'src/data/prices.js': '2', 'data/x': '1',
  });
  const delivered = ['.env.example', 'server.js', 'src/data/prices.js'];
  const { buffer } = await api('GET', `/api/projects/${project.id}/download`);
  assert.deepEqual(Object.keys(unzip(buffer)).sort(), delivered);
  const detail = (await api('GET', `/api/projects/${project.id}`)).json;
  assert.deepEqual(detail.files, delivered, 'the list shows the same files');
  assert.deepEqual(detail.leftOut, ['.env', '.env.local', 'conf/.env.production', 'data', 'shop.db', 'src/cache.db-shm', 'src/cache.db-wal'], 'nothing disappears in silence');
});

test('projects can be started, stopped and deleted', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const project = addProject({ 'server.mjs': SERVER }, { run: RUN });
  const started = await api('POST', `/api/projects/${project.id}/start`);
  assert.equal(started.status, 200, started.text);
  assert.deepEqual(Object.keys(started.json).sort(), ['pid', 'port', 'url']);
  const { port, url } = started.json;
  assert.equal((await rawRequest(port)).text, 'shop');
  assert.deepEqual((await api('GET', '/api/projects')).json.projects[0].running, { port, url });
  const detail = (await api('GET', `/api/projects/${project.id}`)).json.process;
  assert.deepEqual([detail.running, detail.port], [true, port]);
  assert.equal((await api('POST', `/api/projects/${project.id}/start`)).status, 409);
  assert.deepEqual((await api('POST', `/api/projects/${project.id}/stop`)).json, { ok: true });
  await assert.rejects(rawRequest(port));

  const again = (await api('POST', `/api/projects/${project.id}/start`)).json;
  assert.deepEqual((await api('DELETE', `/api/projects/${project.id}?files=1`)).json, {
    ok: true, filesDeleted: true, dir: project.dir, message: 'Its files were deleted.',
  });
  await assert.rejects(rawRequest(again.port), undefined, 'deleting stops the program');
  assert.equal(fs.existsSync(project.dir), false);
  assert.equal(services.projects.get(project.id)?.status, 'archived');
  assert.deepEqual((await api('GET', '/api/projects')).json.projects, []);

  const kept = addProject({ 'a.txt': 'a' });
  const { filesDeleted, message } = (await api('DELETE', `/api/projects/${kept.id}`)).json;
  assert.equal(filesDeleted, false);
  assert.ok(message.includes(kept.dir), 'says where the files are');
  assert.equal(fs.existsSync(path.join(kept.dir, 'a.txt')), true);

  // Built by an earlier version somewhere else: whoever ticked "delete the files" has to learn that they are still there.
  const outside = addProject({ '.env': 'ADMIN_PASSWORD=real' });
  const elsewhere = `${outside.dir}-elsewhere`;
  fs.renameSync(outside.dir, elsewhere);
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  services.db.run('UPDATE projects SET dir = ? WHERE id = ?', [path.join(services.paths.projectsDir, '..', '..', 'gone'), outside.id]);
  assert.equal((await api('DELETE', `/api/projects/${outside.id}?files=1`)).json.message, 'Its files were already gone.');
  for (const [method, target] of [['POST', '/start'], ['POST', '/stop'], ['POST', '/incorporate'], ['DELETE', '']]) {
    assert.equal((await api(method, `/api/projects/nope${target}`)).status, 404);
  }
});

test('a project that is being worked on is not deleted: the answer names the run', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const project = addProject({ 'a.txt': 'a' });
  const { id: runId } = services.engine.createRun({ kind: 'build', title: 'Shop', input: { request: 'x' } });
  services.db.run('UPDATE runs SET project_id = ? WHERE id = ?', [project.id, runId]);
  for (const status of ['running', 'paused', 'waiting_human', 'waiting_quota']) {
    services.db.run('UPDATE runs SET status = ? WHERE id = ?', [status, runId]);
    const refused = await api('DELETE', `/api/projects/${project.id}?files=1`);
    assert.equal(refused.status, 409, status);
    assert.equal(refused.json.error.details.runId, runId);
    assert.match(refused.json.error.message, /still being worked on/);
  }
  assert.equal(fs.existsSync(path.join(project.dir, 'a.txt')), true);
  assert.notEqual(services.projects.get(project.id)?.status, 'archived');
  services.db.run("UPDATE runs SET status = 'cancelled' WHERE id = ?", [runId]);
  assert.equal((await api('DELETE', `/api/projects/${project.id}?files=1`)).json.filesDeleted, true);
});

test('a project that does not start explains why', async (t) => {
  const { api, addProject } = await startWorld(t);
  const broken = addProject({ 'server.mjs': 'console.log("no database"); process.exit(3);' }, { run: RUN });
  const reply = await api('POST', `/api/projects/${broken.id}/start`);
  assert.equal(reply.status, 409);
  assert.equal(reply.json.error.code, 'E_PROCESS_START');
  assert.match(reply.json.error.message, /exit code 3[^]*no database/);
  assert.equal((await api('POST', `/api/projects/${addProject({}).id}/start`)).status, 400); // no run command
});

test('a capability project can be incorporated', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const refused = await api('POST', `/api/projects/${addProject({}).id}/incorporate`);
  assert.equal(refused.status, 400);
  assert.match(refused.json.error.message, /not built as a capability/);

  const manifest = {
    name: 'shout', version: '1.0.0', kind: 'tool', description: 'Writes text in capitals.', entry: 'index.js',
    tools: [{
      name: 'run', description: 'Shout',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    }],
    test: { cmd: 'node', args: ['--check', 'index.js'] },
    selfcheck: [{ tool: 'run', input: { text: 'a' }, expect: { const: 'A' } }],
  };
  const files = {
    'capability.json': JSON.stringify(manifest),
    'package.json': '{"type":"module"}',
    'index.js': 'export const tools = { run: async ({ text }) => text.toUpperCase() };',
  };
  const project = addProject(files);
  const reply = await api('POST', `/api/projects/${project.id}/incorporate`);
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual([reply.json.capability.name, reply.json.capability.status], ['shout', 'active']);
  assert.deepEqual(reply.json.capability.origin, { projectId: project.id });

  const listed = (await api('GET', '/api/capabilities')).json;
  assert.equal(listed.capabilities[0].name, 'shout');
  assert.deepEqual(listed.tools.find((/** @type {any} */ tool) => tool.name === 'cap.shout.run'), {
    name: 'cap.shout.run', description: services.tools.get('cap.shout.run')?.description,
    risk: services.tools.get('cap.shout.run')?.risk, source: 'capability:shout',
  });
  assert.deepEqual(Object.keys(listed.blueprints[0]).sort(), ['description', 'name', 'source', 'title', 'version']);

  assert.equal((await api('POST', '/api/capabilities/shout/disable')).json.capability.status, 'disabled');
  assert.equal(services.tools.get('cap.shout.run'), undefined);
  assert.equal((await api('POST', '/api/capabilities/shout/enable')).json.capability.status, 'active');
  assert.equal((await api('POST', '/api/capabilities/shout/rollback')).status, 409);
  assert.deepEqual((await api('DELETE', '/api/capabilities/shout')).json, { ok: true });
  assert.equal((await api('DELETE', '/api/capabilities/shout')).status, 404);
  for (const action of ['enable', 'disable', 'rollback']) {
    assert.equal((await api('POST', `/api/capabilities/nope/${action}`)).status, 404, action);
  }

  const failing = addProject({ ...files, 'index.js': 'export const tools = { run: async () => "wrong" };' });
  const report = await api('POST', `/api/projects/${failing.id}/incorporate`);
  assert.equal(report.status, 400);
  assert.equal(report.json.error.details.report.ok, false);
});

test('a capability from another project is replaced only after an explicit yes', async (t) => {
  const { api, addProject } = await startWorld(t);
  /** @param {string} answer what the tool returns */
  const capabilityFiles = (answer) => ({
    'capability.json': JSON.stringify({
      name: 'shout', version: '1.0.0', kind: 'tool', description: 'Writes text in capitals.', entry: 'index.js',
      tools: [{ name: 'run', description: 'Shout', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
      test: { cmd: 'node', args: ['--check', 'index.js'] },
      selfcheck: [{ tool: 'run', input: { text: 'a' }, expect: { const: answer } }],
    }),
    'package.json': '{"type":"module"}',
    'index.js': `export const tools = { run: async () => ${JSON.stringify(answer)} };`,
  });
  const first = addProject(capabilityFiles('A'));
  const second = addProject(capabilityFiles('B'));
  assert.equal((await api('POST', `/api/projects/${first.id}/incorporate`)).status, 200);

  const conflict = await api('POST', `/api/projects/${second.id}/incorporate`);
  assert.equal(conflict.status, 409, conflict.text);
  assert.equal(conflict.json.error.details.replaceable, true, 'the dashboard asks a second time when it sees this');
  assert.deepEqual((await api('GET', '/api/capabilities')).json.capabilities[0].origin, { projectId: first.id });

  assert.equal((await api('POST', `/api/projects/${second.id}/incorporate`, { replace: 'yes' })).status, 400);
  assert.equal((await api('POST', `/api/projects/${second.id}/incorporate`, { replace: true, force: true })).status, 400);
  const replaced = await api('POST', `/api/projects/${second.id}/incorporate`, { replace: true });
  assert.equal(replaced.status, 200, replaced.text);
  assert.equal(replaced.json.capability.origin.projectId, second.id);
});

test('the research base can be filled and searched', async (t) => {
  const { api, services } = await startWorld(t);
  const source = (await api('POST', '/api/research/sources', {
    title: 'SQLite', text: 'WAL mode lets readers continue while someone writes.', collection: 'db',
  })).json.source;
  assert.deepEqual([source.title, source.collection, source.kind], ['SQLite', 'db', 'text']);
  /** @type {any} */ (services.web).fetchPage = async (/** @type {string} */ url) => {
    if (url.includes('down')) throw new ForgeError(`Cannot read ${url}: refused`, { code: 'E_FETCH' });
    return { url, title: 'Page', text: 'A page about bread.', contentType: 'text/html', bytes: 10 };
  };
  const page = await api('POST', '/api/research/sources', { url: 'https://example.com/a' });
  assert.deepEqual([page.json.source.kind, page.json.source.uri], ['url', 'https://example.com/a']);
  const down = await api('POST', '/api/research/sources', { url: 'https://down.example' });
  assert.equal(down.status, 502);
  assert.match(down.json.error.message, /Cannot read https:\/\/down\.example/);
  for (const body of [
    {}, { title: 'a' }, { title: 'a', text: '' }, { text: 'a' }, { url: '' },
    { url: 'https://a.example', text: 'b', title: 'c' },
  ]) assert.equal((await api('POST', '/api/research/sources', body)).status, 400, JSON.stringify(body));

  const listed = (await api('GET', '/api/research/sources?limit=1')).json;
  assert.equal(listed.sources.length, 1);
  // The research base also holds a copy of every active lesson; the list and its count are about the person's own.
  assert.equal(listed.stats.sources, 2);
  assert.ok(listed.stats.lessons > 50);
  const all = (await api('GET', '/api/research/sources?limit=500')).json.sources;
  assert.equal(all.length, 2);
  const next = (await api('GET', '/api/research/sources?limit=1&offset=1')).json.sources;
  assert.deepEqual([listed.sources[0].id, next[0].id], all.map((/** @type {any} */ s) => s.id));
  assert.deepEqual((await api('GET', '/api/research/search?q=customer')).json.hits, []);
  assert.ok((await api('GET', '/api/research/search?q=customer&collection=lessons')).json.hits.length > 0);
  assert.equal((await api('GET', '/api/research/search?q=readers')).json.hits[0].sourceId, source.id);
  assert.deepEqual((await api('GET', '/api/research/search?q=readers&collection=x')).json.hits, []);
  assert.deepEqual((await api('GET', '/api/research/search?q=')).json.hits, []);
  assert.equal((await api('GET', `/api/research/search?q=${encodeURIComponent('" OR * NEAR( title:')}`)).status, 200);
  services.research.saveNote({
    topic: 't', question: 'q', answerMd: 'a', citations: [], collection: 'db', runId: null,
  });
  assert.equal((await api('GET', '/api/research/notes')).json.notes[0].answerMd, 'a');
  assert.deepEqual((await api('DELETE', `/api/research/sources/${source.id}`)).json, { ok: true });
  assert.equal((await api('DELETE', `/api/research/sources/${source.id}`)).status, 404);
});

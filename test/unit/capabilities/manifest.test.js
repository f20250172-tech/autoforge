// @ts-check
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  compareVersions, validateBlueprintManifest, validateCapabilityManifest,
} from '../../../src/capabilities/manifest.js';

/** @returns {any} */
const toolManifest = () => ({
  name: 'word-count',
  version: '1.2.3',
  kind: 'tool',
  description: 'Counts words',
  entry: 'src/index.js',
  tools: [{ name: 'count', description: 'Count', inputSchema: { type: 'object' }, risk: 'safe' }],
  test: { cmd: 'node', args: ['--test'] },
  selfcheck: [{ tool: 'count', input: { text: 'a' }, expect: { type: 'object' } }],
});

/** @returns {any} */
const blueprintManifest = () => ({
  name: 'shop',
  version: '1.0.0',
  title: 'Shop',
  description: 'A shop',
  keywords: ['shop'],
  templateDir: 'template',
  configFile: 'site.config.json',
  configSchema: { type: 'object', properties: { phone: { type: 'string' } } },
  customization: {
    guidance: 'Fill it in', editableFiles: ['public/a.css'], noInvent: ['business.phone', 'items.*.price'],
  },
  verify: [{ name: 'tests', cmd: 'node', args: ['--test'] }],
  run: { cmd: 'node', args: ['server.js'], portEnv: 'PORT', defaultPort: 3000, healthPath: '/health' },
});

/**
 * @param {() => any} make @param {(m: any) => import('../../../src/types.js').ValidationResult} validate
 * @param {Array<[string, (m: any) => void]>} cases path of the expected error, mutation that causes it
 */
function rejects(make, validate, cases) {
  for (const [path, mutate] of cases) {
    const manifest = make();
    mutate(manifest);
    const { ok, errors } = validate(manifest);
    assert.equal(ok, false, `${path}: ${mutate}`);
    assert.ok(errors.some((e) => e.path === path), `${path} not in ${JSON.stringify(errors)}`);
  }
}

describe('capability manifest', () => {
  test('accepts each kind', () => {
    assert.deepEqual(validateCapabilityManifest(toolManifest()), { ok: true, errors: [] });
    const base = { name: 'x1', version: '0.0.1', description: 'd' };
    assert.equal(validateCapabilityManifest({ ...base, kind: 'workflow', workflows: ['a/w.json'] }).ok, true);
    assert.equal(validateCapabilityManifest({ ...base, kind: 'blueprint', blueprint: 'bp/blueprint.json' }).ok, true);
  });

  test('never throws for anything that is not a manifest', () => {
    for (const value of [null, undefined, [], 'x', 1, {}, { kind: 'tool' }, { ...toolManifest(), tools: [null] }]) {
      assert.equal(validateCapabilityManifest(value).ok, false);
      assert.equal(validateBlueprintManifest(value).ok, false);
    }
  });

  test('names the offending property', () => {
    rejects(toolManifest, validateCapabilityManifest, [
      ['name', (m) => { m.name = 'Word'; }],
      ['name', (m) => { m.name = 'a'; }],
      ['name', (m) => { m.name = 'a'.repeat(41); }],
      ['name', (m) => { m.name = '-ab'; }],
      ['name', (m) => { m.name = '../x'; }],
      ['name', (m) => { m.name = 'con'; }],
      ['version', (m) => { m.version = '1.0'; }],
      ['version', (m) => { m.version = '1.0.0-beta'; }],
      ['version', (m) => { m.version = '01.0.0'; }],
      ['kind', (m) => { m.kind = 'plugin'; }],
      ['description', (m) => { m.description = ' '; }],
      ['entry', (m) => { delete m.entry; }],
      ['entry', (m) => { m.entry = '../x.js'; }],
      ['entry', (m) => { m.entry = '/x.js'; }],
      ['entry', (m) => { m.entry = 'C:/x.js'; }],
      ['entry', (m) => { m.entry = 'a\\x.js'; }],
      ['entry', (m) => { m.entry = 'x.py'; }],
      ['tools', (m) => { delete m.tools; }],
      ['tools', (m) => { m.tools = []; }],
      ['tools.1.name', (m) => { m.tools.push({ ...m.tools[0] }); }],
      ['tools.0.name', (m) => { m.tools[0].name = 'Count'; }],
      ['tools.0.name', (m) => { m.tools[0].name = 'a..b'; }],
      ['tools.0.inputSchema.type', (m) => { m.tools[0].inputSchema = { type: 'text' }; }],
      ['tools.0.inputSchema.properties.a.pattern', (m) => {
        m.tools[0].inputSchema = { properties: { a: { pattern: '(' } } };
      }],
      ['tools.0.inputSchema.items', (m) => { m.tools[0].inputSchema = { items: 'x' }; }],
      ['selfcheck.0.tool', (m) => { m.selfcheck[0].tool = 'other'; }],
      ['selfchecks', (m) => { m.selfchecks = m.selfcheck; }],
      ['test.cmd', (m) => { m.test.cmd = 'bash'; }],
      ['workflows', (m) => { m.workflows = ['w.json']; }],
      ['blueprint', (m) => { m.blueprint = 'blueprint.json'; }],
      ['workflows', (m) => { m.kind = 'workflow'; }],
      ['blueprint', (m) => { m.kind = 'blueprint'; }],
    ]);
  });
});

describe('blueprint manifest', () => {
  test('accepts a complete one', () => {
    assert.deepEqual(validateBlueprintManifest(blueprintManifest()), { ok: true, errors: [] });
  });

  test('names the offending property', () => {
    rejects(blueprintManifest, validateBlueprintManifest, [
      ['keywords', (m) => { m.keywords = []; }],
      ['templateDir', (m) => { m.templateDir = '../other'; }],
      ['configFile', (m) => { m.configFile = '/etc/x.json'; }],
      ['configSchema.properties.phone.type', (m) => { m.configSchema.properties.phone.type = 'phone'; }],
      ['customization.editableFiles.0', (m) => { m.customization.editableFiles = ['a/../../b']; }],
      ['customization.noInvent.0', (m) => { m.customization.noInvent = ['business..phone']; }],
      ['customization.noInvent.0', (m) => { m.customization.noInvent = ['business phone']; }],
      ['customization.noInvent.0', (m) => { m.customization.noInvent = ['items.a*']; }],
      ['customization.noinvent', (m) => { m.customization.noinvent = ['a']; }],
      ['verify', (m) => { m.verify = []; }],
      ['verify.0.cmd', (m) => { m.verify[0].cmd = 'make'; }],
      ['run.portEnv', (m) => { m.run.portEnv = 'MY-PORT'; }],
      ['run.defaultPort', (m) => { m.run.defaultPort = 70_000; }],
      ['run.healthPath', (m) => { m.run.healthPath = 'health'; }],
      ['docs.0', (m) => { m.docs = ['../README.md']; }],
    ]);
  });
});

test('versions are ordered numerically', () => {
  const sorted = ['1.10.0', '1.9.9', '0.0.1', '2.0.0', '1.9.10'].sort(compareVersions);
  assert.deepEqual(sorted, ['0.0.1', '1.9.9', '1.9.10', '1.10.0', '2.0.0']);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  const copies = ['1.0.0', '1.0.0+2', '1.0.1+1', '1.0.0+10', '0.9.0'].sort(compareVersions);
  assert.deepEqual(copies, ['0.9.0', '1.0.0+2', '1.0.0+10', '1.0.0', '1.0.1+1'], 'replaced files are older');
});

test('patterns that could freeze AutoForge are refused, wherever they are in a schema', () => {
  /** @param {any} inputSchema */
  const check = (inputSchema) => validateCapabilityManifest({
    ...toolManifest(), tools: [{ name: 'count', description: 'Count', inputSchema }],
  }).errors;
  const slow = { type: 'string', pattern: '^(\\w+\\s?)*$' };
  const [error] = check({ type: 'object', properties: { x: { type: 'array', items: { anyOf: [slow] } } } });
  assert.equal(error.path, 'tools.0.inputSchema.properties.x.items.anyOf.0.pattern');
  assert.match(error.message, /repeats a group .*"\(a\+\)\+"/);
  assert.match(check({ additionalProperties: { pattern: '.*.*.*x' } })[0].message, /one after another/);
  assert.match(check({ pattern: `^${'a'.repeat(500)}$` })[0].message, /longer than 500 characters/);
  assert.deepEqual(check({ properties: { slug: { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' } } }), []);
});

/** @returns {any} */
const roleManifest = () => ({
  ...toolManifest(), selfcheck: undefined,
  tools: [{
    name: 'search', description: 'Search', risk: 'network', timeoutMs: 30_000,
    inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
    offers: {
      role: 'research.search', goodFor: ['science', 'medicine'], hosts: ['api.example.org', 'xn--bcher-kva.example'], contract: 'test/contract.json',
      limits: { pauseMs: 1_000, perDay: 100 },
    },
  }],
});

describe('a tool with a role', () => {
  test('is accepted when it says what it may reach', () => {
    assert.deepEqual(validateCapabilityManifest(roleManifest()), { ok: true, errors: [] });
    /** @type {Array<(tool: any) => void>} */
    const right = [
      (tool) => { delete tool.offers.limits; delete tool.timeoutMs; delete tool.inputSchema.required; },
      (tool) => { tool.offers.hosts = []; tool.risk = 'safe'; },
      (tool) => { tool.offers.asks = 'words'; },
      (tool) => { tool.offers.asks = 'few words'; },
      (tool) => { tool.offers.asks = 'name'; },
      (tool) => { tool.offers.role = 'research.check'; tool.inputSchema.required = ['id']; },
      (tool) => { tool.offers.role = 'research.date'; tool.inputSchema.required = ['url', 'html']; },
      (tool) => { tool.offers.hosts = ['a-b.example.co.uk', 'export.arxiv.org', 'r2.example', '1a.example', 'internal.example.org']; },
    ];
    for (const change of right) {
      const manifest = roleManifest();
      change(manifest.tools[0]);
      assert.deepEqual(validateCapabilityManifest(manifest), { ok: true, errors: [] }, String(change));
    }
  });

  test('is refused with the place that is wrong', () => {
    /** @type {(change: (tool: any) => void) => (m: any) => void} */
    const tool = (change) => (m) => change(m.tools[0]);
    rejects(roleManifest, validateCapabilityManifest, [
      ['tools.0.offers.role', tool((x) => { x.offers.role = 'research.guess'; })],
      ['tools.0.offers.goodFor', tool((x) => { x.offers.goodFor = []; })],
      ['tools.0.offers.goodFor.0', tool((x) => { x.offers.goodFor = ['cooking']; })],
      ['tools.0.offers.hosts', tool((x) => { delete x.offers.hosts; })],
      ['tools.0.offers.keys', tool((x) => { x.offers.keys = ['API_KEY']; })],
      ['tools.0.offers.asks', tool((x) => { x.offers.asks = 'names'; })],
      ['tools.0.offers.asks', tool((x) => { Object.assign(x.offers, { role: 'research.check', asks: 'name' }); x.inputSchema.required = ['id']; })],
      ['tools.0.offers.contract', tool((x) => { x.offers.contract = '../contract.json'; })],
      ['tools.0.offers.contract', tool((x) => { x.offers.contract = '/etc/contract.json'; })],
      ['tools.0.offers.contract', tool((x) => { x.offers.contract = 'test/contract.js'; })],
      ['tools.0.offers.limits.pauseMs', tool((x) => { x.offers.limits.pauseMs = -1; })],
      ['tools.0.offers.limits.perDay', tool((x) => { x.offers.limits.perDay = 0; })],
      ['tools.0.risk', tool((x) => { x.risk = 'exec'; })],
      ['tools.0.risk', tool((x) => { x.risk = 'write'; })],
      ['tools.0.risk', tool((x) => { delete x.risk; })],
      ['tools.0.risk', tool((x) => { x.risk = 'safe'; })],
      ['tools.0.risk', tool((x) => { x.offers.hosts = []; })],
      ['tools.0.timeoutMs', tool((x) => { x.timeoutMs = 30_001; })],
      ['tools.0.inputSchema.required', tool((x) => { x.inputSchema.required = ['query', 'limit']; })],
      ['tools.0.inputSchema.required', tool((x) => { x.offers.role = 'research.check'; })],
    ]);
    rejects(roleManifest, validateCapabilityManifest, [
      'https://api.example.org', 'api.example.org/v1', 'api.example.org:443', '*.example.org', 'API.example.org', 'example.org.', '.example.org', 'a..example',
      'localhost', 'intranet', 'printer.local', 'db.internal', 'nas.home.arpa', '127.0.0.1', '8.8.8.8', '[::1]', '0x7f.1', '-a.example', 'a_b.example',
      'user@example.org', 'bücher.example', 'a.example b.example',
    ].map((host) => ['tools.0.offers.hosts.0', tool((x) => { x.offers.hosts[0] = host; })]));
  });
});

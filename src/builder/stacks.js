// @ts-check
/**
 * Stack templates for from-scratch builds. A stack fixes the things models are bad at deciding consistently:
 * layout, entry points, how the project is tested and started. Everything else is generated.
 *
 * The stacks in this file are built in. `listStacks` and `getStack` add the installed starters (`starters.js`):
 * stacks that also bring a tested foundation, whose files are part of every project and are never generated. A kit
 * (`kits.js`) is a stack as well, for one program; no list offers it, only a build that names it gets it.
 *
 * All stacks are zero-dependency (Node.js built-ins only). Package hallucination is one of the most common
 * failures of unattended code generation, so third-party imports are rejected mechanically and `npm install`
 * is never run on generated code.
 */
import path from 'node:path';
import { resolvePaths } from '../core/paths.js';
import { KIT_PREFIX, loadKit } from './kits.js';
import { PROJECT_GITIGNORE } from './projects.js';
import { loadStarters } from './starters.js';

/**
 * @typedef {import('../types.js').Logger} Logger
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('../types.js').Plan} Plan
 */

/**
 * @typedef {object} Stack
 * @property {string} id
 * @property {string} title
 * @property {string} whenToUse shown to the model that picks the stack
 * @property {string} conventions rules given to the planner and to every generation call
 * @property {boolean} zeroDependency
 * @property {string[]} entryFiles files allowed to do work when executed (skipped by the import smoke gate)
 * @property {Array<{ path: string, purpose: string }>} requiredFiles files every plan for this stack must contain
 * @property {string[]} scaffolded files written by `scaffold` (the plan must not contain them)
 * @property {(input: { name: string, slug: string, spec: Spec }) => Record<string, string>} scaffold path → content
 * @property {{ cmd: string, args: string[], portEnv: string, defaultPort: number, healthPath: string } | null} run
 * @property {Array<{ path: string, expectStatus?: number, expectText?: string }>} probes HTTP checks for the smoke gate
 * @property {{ args: string[], expectText: string } | null} cliSmoke command-line smoke check (CLI stacks)
 * @property {boolean} needsTests whether the plan must contain model-written test files
 * @property {boolean} [foundation] a starter: `scaffolded` is tested code that no model may change
 * @property {'web' | 'cli'} [kind] kind of software (starters only; see `kindOfStack` in lessons.js)
 * @property {string[]} [implementsLessons] ids of the lessons that the foundation was built with
 * @property {boolean} [staged] built in steps, one feature at a time, each kept only when every check is green
 * @property {string | null} [describe] file of the foundation that prints what a project has, as JSON
 * @property {{ spec: Spec, plan: Plan }} [fixed] a kit: no model is asked for a specification or a plan
 * @property {import('./kits.js').HeldBack} [heldBack] a kit: the answers that the project never sees
 * @property {string} [specRules] what a specification on this stack may and may not ask for
 */

/** @param {string} slug @param {string} description @param {Record<string, string>} scripts @param {Record<string, unknown>} [extra] */
function packageJson(slug, description, scripts, extra = {}) {
  return `${JSON.stringify(
    { name: slug, version: '1.0.0', description: description.slice(0, 200), type: 'module', private: true, engines: { node: '^22.16.0 || >=24' }, scripts, ...extra },
    null,
    2,
  )}\n`;
}

const STATIC_SERVER = `// Tiny static file server for local preview. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};

export function createServer() {
  return http.createServer((req, res) => {
    let pathname = '/';
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    if (pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
      return;
    }
    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.normalize(path.join(ROOT, pathname));
    if (!file.startsWith(ROOT + path.sep) || pathname.includes('\\0')) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream' }).end(data);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  const server = createServer().listen(port, host, () => console.log(\`Serving http://\${host}:\${port}\`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
}
`;

const STATIC_SITE_TEST = `// Structural checks for the static site: pages exist and every local link, script, style and image resolves.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

function htmlFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...htmlFiles(full));
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

test('index.html exists and is a complete document', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /<title>[^<]+<\\/title>/i);
  assert.match(html, /<meta[^>]+name=["']viewport["']/i);
});

test('every local reference in every page resolves to a file', () => {
  const pages = htmlFiles(ROOT);
  assert.ok(pages.length > 0);
  for (const page of pages) {
    const html = fs.readFileSync(page, 'utf8');
    const refs = [...html.matchAll(/(?:href|src)\\s*=\\s*["']([^"'#?]+)[^"']*["']/gi)].map((m) => m[1]);
    for (const ref of refs) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\\/\\/)/i.test(ref)) continue; // absolute URL, mailto:, tel:, data:
      const target = ref.startsWith('/') ? path.join(ROOT, ref) : path.join(path.dirname(page), ref);
      const file = ref.endsWith('/') ? path.join(target, 'index.html') : target;
      assert.ok(fs.existsSync(file), \`\${path.relative(ROOT, page)} references missing file "\${ref}"\`);
    }
  }
});
`;

const COMMON_RULES = `- Node.js 22 or newer, ES modules ("type": "module" is already set in package.json).
- ZERO third-party packages. Import only Node.js built-ins with the "node:" prefix (node:http, node:fs, node:path,
  node:crypto, node:sqlite, node:test, node:assert/strict …) and relative project files ("./x.js", with the extension).
- Named exports only. A module must not do any work when it is imported (no listening, no timers, no file writes at
  top level); only the entry file starts things.
- Never call process.exit() outside the entry file, and never in tests: it would end the test run. Return, throw an
  Error, or set process.exitCode.
- The top-level folder data/ holds runtime data and is not part of the project. Files the code needs go to src/ or public/.
- Never write passwords, API keys or tokens into a file: read them from process.env.
- Keep every file under 200 lines. Small functions, clear names, input validation at the edges, errors handled.
- package.json and .gitignore already exist. Do not plan or write them.`;

/** The built-in stacks, without starters. @type {readonly Stack[]} */
export const STACKS = Object.freeze([
  {
    id: 'node-web',
    title: 'Web application (Node.js server + browser front end)',
    whenToUse:
      'Anything with a web page and server-side logic or storage: dashboards, forms, CRUD apps, small sites with an API, tools used in the browser.',
    conventions: `${COMMON_RULES}
- server.js (entry): imports { createApp } from "./src/app.js", reads PORT (default 3000) and HOST (default
  "127.0.0.1") and DATA_DIR (default "./data") from process.env, calls createApp({ dataDir }).listen(port, host),
  logs the URL, and closes the server on SIGINT/SIGTERM. It contains no other logic.
- src/app.js exports createApp({ dataDir }) which returns a node:http Server that is NOT yet listening, so tests can
  call .listen(0). All routes are wired there; put logic into other src/ modules.
- GET /healthz answers 200 with JSON {"ok":true}.
- JSON API lives under /api/. Request bodies are JSON (reject bodies over 100 kB), responses are JSON, errors are
  {"error":"message"} with a fitting status code (400, 404, 405, 500).
- Browser files live in public/ and are served by the app: public/index.html at "/", other files by their path.
  Protect static serving against path traversal. Front-end JavaScript uses fetch() against /api/ and no frameworks.
  A front-end file lists the server module whose API it calls in dependsOn.
- Storage, when needed: node:sqlite (import { DatabaseSync } from "node:sqlite") with a database file inside dataDir,
  or a JSON file inside dataDir. Create dataDir if it is missing.
- Tests: test/<name>.test.js using node:test and node:assert/strict. Tests create a temporary dataDir with
  fs.mkdtempSync(path.join(os.tmpdir(), "t-")), start the app with createApp({ dataDir }).listen(0), call it with the
  global fetch, and close the server (and remove the temp dir) in t.after(). No fixed ports, no network.`,
    zeroDependency: true,
    entryFiles: ['server.js'],
    requiredFiles: [
      { path: 'server.js', purpose: 'entry point: start the HTTP server' },
      { path: 'src/app.js', purpose: 'createApp({ dataDir }) → http.Server with all routes' },
      { path: 'public/index.html', purpose: 'main page' },
    ],
    scaffolded: ['package.json', '.gitignore'],
    scaffold: ({ slug, spec }) => ({
      'package.json': packageJson(slug, spec.summary, { start: 'node server.js', test: 'node --test "test/*.test.js"' }),
      '.gitignore': PROJECT_GITIGNORE,
    }),
    run: { cmd: 'node', args: ['server.js'], portEnv: 'PORT', defaultPort: 3000, healthPath: '/healthz' },
    probes: [
      { path: '/healthz', expectStatus: 200, expectText: '"ok"' },
      { path: '/', expectStatus: 200, expectText: '<' },
    ],
    cliSmoke: null,
    needsTests: true,
  },
  {
    id: 'node-cli',
    title: 'Command-line tool (Node.js)',
    whenToUse: 'Scripts, converters, generators, file processors and other tools run from a terminal with arguments.',
    conventions: `${COMMON_RULES}
- bin/cli.js (entry): starts with "#!/usr/bin/env node", imports { main } from "../src/main.js", runs
  main(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, cwd: process.cwd(), env: process.env })
  and sets process.exitCode to the number it resolves to. It contains no other logic.
- src/main.js exports async main(argv, io) → exit code (0 = success). It parses arguments by hand, supports --help
  (prints usage that contains the word "Usage" and returns 0) and --version, writes results to io.stdout and
  problems to io.stderr, and never calls process.exit. Put real work into other src/ modules.
- Tests: test/<name>.test.js using node:test and node:assert/strict. Tests call main() with fake io objects that
  collect output ({ write(s) { … } }) and use temporary directories for files. No network.`,
    zeroDependency: true,
    entryFiles: ['bin/cli.js'],
    requiredFiles: [
      { path: 'bin/cli.js', purpose: 'entry point: run main() with the real process streams' },
      { path: 'src/main.js', purpose: 'main(argv, io) → exit code: argument parsing and command dispatch' },
    ],
    scaffolded: ['package.json', '.gitignore'],
    scaffold: ({ slug, spec }) => ({
      'package.json': packageJson(slug, spec.summary, { start: 'node bin/cli.js', test: 'node --test "test/*.test.js"' }, { bin: { [slug]: 'bin/cli.js' } }),
      '.gitignore': PROJECT_GITIGNORE,
    }),
    run: null,
    probes: [],
    cliSmoke: { args: ['bin/cli.js', '--help'], expectText: 'usage' },
    needsTests: true,
  },
  {
    id: 'static-site',
    title: 'Static website (HTML, CSS, browser JavaScript)',
    whenToUse: 'Landing pages, portfolios, documentation and other sites with no server-side logic and no stored data.',
    conventions: `- Plain HTML, CSS and browser JavaScript in public/. No frameworks, no build step, no external CDNs, fonts or
  scripts: everything the pages load must be a file in public/.
- public/index.html is the home page. Every page is a complete document (doctype, lang, title, viewport meta) and
  links only to files that exist in the plan. Shared styles go in public/css/, scripts in public/js/.
- Responsive layout (works from 320 px), semantic HTML, labelled form controls, sufficient colour contrast.
- Keep every file under 250 lines.
- server.js (local preview server), package.json, .gitignore and test/site.test.js already exist. Do not plan or
  write them, and do not plan other test files.`,
    zeroDependency: true,
    entryFiles: ['server.js'],
    requiredFiles: [{ path: 'public/index.html', purpose: 'home page' }],
    scaffolded: ['package.json', '.gitignore', 'server.js', 'test/site.test.js'],
    scaffold: ({ slug, spec }) => ({
      'package.json': packageJson(slug, spec.summary, { start: 'node server.js', test: 'node --test "test/*.test.js"' }),
      '.gitignore': PROJECT_GITIGNORE,
      'server.js': STATIC_SERVER,
      'test/site.test.js': STATIC_SITE_TEST,
    }),
    run: { cmd: 'node', args: ['server.js'], portEnv: 'PORT', defaultPort: 3000, healthPath: '/healthz' },
    probes: [
      { path: '/healthz', expectStatus: 200 },
      { path: '/', expectStatus: 200, expectText: '<html' },
    ],
    cliSmoke: null,
    needsTests: false,
  },
  {
    id: 'forge-capability',
    title: 'AutoForge capability (a tool AutoForge itself can use)',
    whenToUse:
      'Only when the request asks for a new tool or capability for AutoForge itself (something its workflows, agents or builds can call).',
    conventions: `${COMMON_RULES}
- capability.json (kind "config") is the manifest. Exactly this shape:
  { "name": "<lowercase-with-dashes>", "version": "1.0.0", "kind": "tool", "title": "…", "description": "…",
    "entry": "index.js",
    "tools": [ { "name": "<lowercase tool name>", "description": "what it does and returns",
                 "inputSchema": { "type": "object", "properties": { … }, "required": [ … ] }, "risk": "safe" } ],
    "test": { "cmd": "node", "args": ["--test", "test/main.test.js"] },
    "selfcheck": [ { "tool": "<tool name>", "input": { …a small valid example… } } ] }
  "risk" is "safe" (reads only), "write" (changes files in the workspace), "exec" or "network".
  The "test" args must list every planned test file explicitly (never a directory).
- index.js exports the tools: export const tools = { "<tool name>": async (input, ctx) => result }.
  ctx is { workspace, dataDir, log }: workspace is the project directory the tool may read or change (or null),
  dataDir is a private writable directory for this capability, log(message) writes a log line.
  Tools validate their input, return a plain JSON-serialisable object, and throw an Error with a clear message on
  failure. Put real logic into src/ modules that index.js imports.
- Tests: test/<name>.test.js using node:test and node:assert/strict, calling the functions directly with temporary
  directories. No network.`,
    zeroDependency: true,
    entryFiles: [],
    requiredFiles: [
      { path: 'capability.json', purpose: 'capability manifest: name, tools with input schemas, test command, selfcheck' },
      { path: 'index.js', purpose: 'exports `tools`, an object mapping each tool name to its async function' },
    ],
    scaffolded: ['package.json', '.gitignore'],
    scaffold: ({ slug, spec }) => ({
      'package.json': packageJson(slug, spec.summary, { test: 'node --test "test/*.test.js"' }),
      '.gitignore': PROJECT_GITIGNORE,
    }),
    run: null,
    probes: [],
    cliSmoke: null,
    needsTests: true,
  },
]);

/**
 * Where starters are looked for.
 * @typedef {{ dir?: string, logger?: Pick<Logger, 'warn'> }} StarterSource `dir`: default `<root>/starters` of this
 *   installation; `logger` is told about starters that cannot be used, the first time they are read
 */

/** Starters by folder: they are read once per process. @type {Map<string, Stack[]>} */
const installed = new Map();

/** Read the starters again when they are needed next. */
export function reloadStarters() {
  installed.clear();
}

/** @param {StarterSource} [source] @returns {readonly Stack[]} the built-in stacks, then the installed starters */
export function listStacks({ dir = path.join(resolvePaths({ env: {} }).root, 'starters'), logger } = {}) {
  let starters = installed.get(dir);
  if (!starters) {
    starters = loadStarters(dir, { logger, taken: STACKS.map((s) => s.id) });
    installed.set(dir, starters);
  }
  return [...STACKS, ...starters];
}

/** @param {string} id @param {StarterSource} [source] @returns {Stack | undefined} */
export function getStack(id, source) {
  // roadmaps/ lies beside starters/, in the folder of this installation.
  if (id.startsWith(KIT_PREFIX)) return loadKit(source?.dir ? path.dirname(source.dir) : resolvePaths({ env: {} }).root, id);
  return STACKS.find((s) => s.id === id) ?? listStacks(source).find((s) => s.id === id);
}

/**
 * Prompt-ready list of stacks for the model that writes the spec.
 * @param {string[]} [only] restrict the choice to these stack ids
 * @param {readonly Stack[]} [stacks]
 */
export function describeStacks(only, stacks = listStacks()) {
  return stacks.filter((s) => !only || only.includes(s.id))
    .map((s) => `- "${s.id}": ${s.title}. Use for: ${s.whenToUse}${s.specRules ? `\n  Rules for a specification on "${s.id}": ${s.specRules}` : ''}`)
    .join('\n');
}

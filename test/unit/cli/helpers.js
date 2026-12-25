// @ts-check
/** Runs the command-line interface in this process, with scripted input and a temporary installation. */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createApp } from '../../../src/app.js';
import { main } from '../../../src/cli/main.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @typedef {import('../../../src/cli/context.js').CliDeps} CliDeps */
/** @typedef {Array<[RegExp, string | (() => void)]>} Script */

const TEMPLATE_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('config has a name', () => {
  const config = JSON.parse(fs.readFileSync(new URL('../site.config.json', import.meta.url), 'utf8'));
  assert.ok(config.business.name.length > 1);
});
`;

const TEMPLATE_SERVER = `import http from 'node:http';
http.createServer((req, res) => res.end('hello')).listen(Number(process.env.PORT), '127.0.0.1');
`;

/** @param {string} file @param {string | object} content */
export function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

/** An installation with one tiny blueprint. @param {string} root */
function writeInstallation(root) {
  const dir = path.join(root, 'blueprints', 'mini-site');
  writeFile(path.join(dir, 'blueprint.json'), {
    name: 'mini-site',
    version: '1.0.0',
    title: 'Mini site',
    description: 'A small business site.',
    keywords: ['bakery', 'website'],
    templateDir: 'template',
    configFile: 'site.config.json',
    configSchema: {
      type: 'object',
      required: ['business'],
      properties: {
        business: {
          type: 'object', required: ['name'], properties: {
            name: { type: 'string', minLength: 2 },
            phone: { type: 'string' },
          },
        },
      },
    },
    customization: { guidance: 'Describe the business.', noInvent: ['business.phone'] },
    verify: [{ name: 'tests', cmd: 'node', args: ['--test', '--test-reporter=tap', 'test/config.test.js'] }],
    run: { cmd: 'node', args: ['server.js'], portEnv: 'PORT', defaultPort: 8080, healthPath: '/' },
    docs: ['README.md'],
  });
  const template = path.join(dir, 'template');
  writeFile(path.join(template, 'package.json'), { name: 'tpl', type: 'module' });
  writeFile(path.join(template, 'site.config.json'), { business: { name: 'Sample Shop', phone: '' } });
  writeFile(path.join(template, 'server.js'), TEMPLATE_SERVER);
  writeFile(path.join(template, 'test', 'config.test.js'), TEMPLATE_TEST);
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{ env?: Record<string, string>, llm?: import('../../../src/llm/mock.js').MockLlm | null }} [options]
 *   `llm: null` uses the real router
 */
export function useCli(t, options = {}) {
  const dir = useTempDir(t);
  const root = path.join(dir, 'install');
  const home = path.join(dir, 'home');
  const cwd = path.join(dir, 'work');
  writeInstallation(root);
  fs.mkdirSync(cwd);
  const llm = options.llm === undefined ? createMockLlm() : options.llm;
  /** @type {Record<string, string | undefined>} */
  const env = { FORGE_PROJECTS: path.join(dir, 'projects'), PATH: process.env.PATH, ...options.env };
  /** @type {import('../../../src/app.js').createApp} */
  const createTestApp = (appOptions) => createApp({ ...appOptions, ...(llm ? { llm } : {}) });

  /**
   * @param {string[]} argv
   * @param {{ input?: string, script?: Script, tty?: boolean, env?: Record<string, string>, deps?: CliDeps,
   *   signals?: EventEmitter, onOutput?: (all: string) => void }} [run] `script`: when the output that is new since
   *   the last reply matches, the reply is typed (or the function called)
   */
  async function forge(argv, run = {}) {
    const stdin = Object.assign(new PassThrough(), { isTTY: run.tty === true });
    const stdout = Object.assign(new PassThrough(), { isTTY: run.tty === true, columns: 100 });
    const stderr = new PassThrough();
    const signals = run.signals ?? new EventEmitter();
    let out = '';
    let err = '';
    let seen = 0;
    const script = [...(run.script ?? [])];
    stdout.on('data', (chunk) => {
      out += chunk;
      run.onOutput?.(out);
      for (;;) {
        const match = script[0]?.[0].exec(out.slice(seen));
        if (!match) break;
        const [[, reply]] = script.splice(0, 1);
        seen = out.length;
        if (typeof reply === 'function') reply();
        else setImmediate(() => stdin.write(`${reply}${run.tty ? '\r' : '\n'}`));
      }
    });
    stderr.on('data', (chunk) => {
      err += chunk;
    });
    if (run.input !== undefined) stdin.end(run.input);
    const code = await main(argv, { stdin, stdout, stderr, env: { ...env, ...run.env }, cwd }, {
      createApp: createTestApp,
      root,
      pollMs: 20,
      signals,
      exit: () => {},
      openLink: async () => true,
      ...run.deps,
    });
    await new Promise((resolve) => setImmediate(resolve));
    return { code, out, err, unused: script.length, listeners: signals.eventNames().length };
  }

  /** @param {string[]} argv @param {Parameters<typeof forge>[1]} [run] */
  async function forgeJson(argv, run) {
    const result = await forge([...argv, '--json'], run);
    /** @type {any} */
    const json = JSON.parse(result.out);
    return { ...result, json };
  }

  /**
   * The app of the same installation, for arranging and inspecting.
   * @param {(app: import('../../../src/app.js').App) => any} use
   */
  async function withApp(use) {
    const app = await createTestApp({ root, home, env, loadCapabilities: false, logToConsole: false });
    try {
      return await use(app);
    } finally {
      await app.close();
    }
  }

  env.FORGE_HOME = home;
  return {
    dir,
    root,
    home,
    cwd,
    env,
    llm: /** @type {import('../../../src/llm/mock.js').MockLlm} */ (llm),
    forge,
    forgeJson,
    withApp,
  };
}

#!/usr/bin/env node
// @ts-check
/**
 * Proves a kit: writes the project of a build with a given program in it, and measures it with the checks of the
 * builder and with the answers that are kept back. For the tests, and for whoever makes a kit:
 *
 *   node test/helpers/kits.js deep-research/wikipedia-search             the programs in test/fixtures/kits/<item>/
 *   node test/helpers/kits.js deep-research/wikipedia-search my.js -v    one program, and all that a model is told
 *
 * Exit code 0: right.js passes both sets of answers, and every other program is caught.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestsOf } from '../../src/builder/foundation.js';
import { checkHeldBack } from '../../src/builder/held-back.js';
import { KIT_PREFIX, loadKit } from '../../src/builder/kits.js';
import { verifyProject } from '../../src/builder/verify.js';
import { makeTempDir, removeTempDir } from './tmp.js';

export const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURES = path.join(ROOT, 'test/fixtures/kits');

/**
 * The project of a build from a kit, as it is when the model has written its file.
 * @param {string} id "deep-research/wikipedia-search" @param {string} code of that file
 * @param {string} dir an empty folder
 * @returns {import('../../src/builder/generate.js').BuildEnv}
 */
export function kitProject(id, code, dir) {
  const stack = loadKit(ROOT, `${KIT_PREFIX}${id}`);
  const { spec, plan } = /** @type {NonNullable<typeof stack.fixed>} */ (stack.fixed);
  const files = stack.scaffold({ name: id, slug: id, spec });
  for (const [file, content] of Object.entries({ ...files, [plan.files[0].path]: code })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return {
    llm: /** @type {any} */ (null), runId: 'proof', signal: new AbortController().signal,
    projectDir: dir, plan, stack, spec,
    known: new Set(), log() {}, foundation: digestsOf(files), originals: files,
  };
}

/**
 * @param {ReturnType<typeof kitProject>} env
 * @returns {Promise<{ verified: boolean, shown: string[], hidden: string[] }>} what a model would be told: `shown` by
 *   the checks of the project, `hidden` by the answers that are kept back, measured also when another check fails
 */
export async function measureKit(env) {
  const { ok, failures } = await verifyProject(env);
  const file = env.plan.files[0].path;
  const { failures: hidden } = await checkHeldBack(env);
  return {
    verified: ok && hidden.length === 0,
    shown: failures.filter(({ check }) => check !== hidden[0]?.check)
      .flatMap(({ lines, title, detail }) => lines?.[file] ?? [`${title}\n${detail}`]),
    hidden: hidden.flatMap(({ detail }) => detail.split('\n').slice(1, -1)),
  };
}

/** The programs that come with a kit, the right one first.
 * @param {string} key @returns {{ name: string, code: string }[]} */
export function kitFixtures(key) {
  const dir = path.join(FIXTURES, key);
  const names = fs.readdirSync(dir).map((file) => path.basename(file, '.js'))
    .sort((a, b) => Number(b === 'right') - Number(a === 'right'));
  return names.map((name) => ({ name, code: fs.readFileSync(path.join(dir, `${name}.js`), 'utf8') }));
}

/**
 * A program that knows the answers of the project by heart: it sends every recorded request, reads nothing from the
 * answers, and is right for all of them.
 * @param {string} id @returns {string}
 */
export function programByHeart(id) {
  const stack = loadKit(ROOT, `${KIT_PREFIX}${id}`);
  const files = stack.scaffold({ name: id, slug: id, spec: /** @type {any} */ (null) });
  /** @type {import('../../src/types.js').ReplayCase[]} */
  const cases = JSON.parse(files['recorded/cases.json']).cases;
  const known = Object.fromEntries(cases.map(({ input, exchanges, expect, expectError }) => {
    const urls = exchanges.map(({ request: { url, query = {} } }) => {
      const search = new URLSearchParams(Object.entries(query)
        .map(([name, value]) => [name, typeof value === 'object' ? value.$set : String(value)]));
      return `${url}?${search}`;
    });
    // A text of which the wording is free may be any.
    const result = JSON.parse(JSON.stringify(expect ?? null,
      (_key, value) => (value?.$any ? 'Known by heart.' : value)));
    return [JSON.stringify(input), { urls: [...new Set(urls)], result, fails: expectError !== undefined }];
  }));
  const tool = stack.heldBack?.spec.name;
  return `import { getText, SourceError } from '../lib/http.js';

const KNOWN = ${JSON.stringify(known)};

export async function ${tool}(input) {
  const isAsked = (asked) => Object.entries(JSON.parse(asked)).every(([name, value]) => input[name] === value);
  const [, known] = Object.entries(KNOWN).find(([asked]) => isAsked(asked)) ?? [];
  if (!known) return ${tool === 'check' ? "{ state: 'missing' }" : '{ results: [] }'};
  // "Not there" (404) can be a right answer too.
  for (const url of known.urls) await getText(url).catch((err) => { if (known.fails) throw err; });
  if (known.fails) throw new SourceError('known to fail');
  return known.result;
}
`;
}

/** @param {string[]} args @returns {Promise<boolean>} */
async function main(args) {
  const [id, file] = args.filter((arg) => !arg.startsWith('-'));
  if (!id) throw new Error('Name a kit, such as deep-research/wikipedia-search.');
  const programs = file
    ? [{ name: file, code: fs.readFileSync(file, 'utf8') }]
    : [...kitFixtures(id.split('/')[1]), { name: 'by heart', code: programByHeart(id) }];
  let allRight = true;
  for (const { name, code } of programs) {
    const dir = makeTempDir('kit-');
    try {
      const { verified, shown, hidden } = await measureKit(kitProject(id, code, dir));
      const isRight = verified === (name === 'right' || Boolean(file));
      allRight &&= isRight;
      console.log(`${isRight ? 'ok   ' : 'WRONG'} ${name}: ${shown.length} shown, ${hidden.length} hidden`);
      if (args.includes('-v') || !isRight) {
        for (const line of [...shown, ...hidden.map((text) => `hidden: ${text}`)]) console.log(`      ${line}`);
      }
    } finally {
      removeTempDir(dir);
    }
  }
  return allRight;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2)) ? 0 : 1;
}

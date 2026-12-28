// @ts-check
/**
 * The contract of a tool with a role: recorded cases, each a question, the answers of the source, and the result that
 * belongs to them. Every case runs in a process of its own with the rights of real use, and without the internet.
 *
 * A problem is written as `src/<file>.js:<line>: …`, because the builder reads that form. With `reveal: false` the cases
 * are to stay unknown to whoever changes the tool: a problem then names the field and the rule that was broken, and
 * never a value, an address, or which case it was (decision R3).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TimeoutError, ValidationError, errorMessage } from '../core/errors.js';
import { removeDir, resolveInside } from '../core/fsx.js';
import { applyDefaults, assertValid, validate } from '../core/schema-validate.js';
import { runHost } from './host-call.js';
import { differencesOf, placeInSource } from './replay.js';
import { ROLES, formProblems } from './roles.js';

/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').ReplayCase} ReplayCase */
/** @typedef {import('../types.js').ResearchRole} ResearchRole */
/**
 * @typedef {{ dir: string, entry: string, tool: string, role: ResearchRole, cases: ReplayCase[], reveal: boolean,
 *   signal?: AbortSignal }} ContractRequest
 */

/** Fewer cases leave out too much: a normal answer, an empty one, missing fields, a refusal and a failure. */
const MIN_CASES = 5;
/** Names of errors that say nothing about the case. Others are of the tool, which can put anything into them. */
const COMMON_ERRORS = ['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'RateLimited', 'SourceError'];

/** @type {JsonSchema} */
const TEXTS = { type: 'object', additionalProperties: { type: ['string', 'number'] } };
/** @type {JsonSchema} */
const CASES_SCHEMA = {
  type: 'object',
  required: ['cases'],
  properties: {
    cases: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'input', 'exchanges'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', pattern: '\\S' },
          input: { type: 'object' },
          exchanges: {
            type: 'array',
            items: {
              type: 'object',
              required: ['request', 'response'],
              additionalProperties: false,
              properties: {
                request: {
                  type: 'object',
                  required: ['url'],
                  additionalProperties: false,
                  properties: {
                    method: { enum: ['GET', 'POST'] },
                    url: { type: 'string', pattern: '^https://[^\\s?#]+$' },
                    query: TEXTS,
                    optional: { type: 'array', items: { type: 'string' } },
                    body: {},
                  },
                },
                response: {
                  type: 'object',
                  required: ['body'],
                  additionalProperties: false,
                  properties: { status: { type: 'integer', minimum: 200, maximum: 599 }, headers: TEXTS, body: { type: ['string', 'object', 'array'] } },
                },
                times: { type: 'integer', minimum: 1 },
              },
            },
          },
          expect: {},
          expectError: { enum: ['RateLimited', 'SourceError'] },
        },
        anyOf: [{ required: ['expect'] }, { required: ['expectError'] }],
      },
    },
  },
};

/**
 * Run a tool on recorded cases.
 * @param {ContractRequest} request
 * @returns {Promise<{ ok: boolean, problems: string[] }>} the same problem of several cases is listed once
 */
export async function runContract({ cases, signal, ...request }) {
  /** @type {Set<string>} */
  const problems = new Set();
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'forge-contract-'));
  try {
    for (const [i, item] of cases.entries()) {
      const own = path.join(dataDir, String(i)); // what one case leaves behind must not help the next
      await fsp.mkdir(own);
      for (const problem of await runCase(item, own, request, signal)) {
        problems.add(request.reveal ? `${problem} (case "${item.name}")` : problem);
      }
    }
  } finally {
    await removeDir(dataDir).catch(() => {}); // a leftover folder costs disk space, not the result
  }
  return { ok: problems.size === 0, problems: [...problems] };
}

/**
 * The first thing that is wrong about one case, with all its details. What comes after it would mostly be a consequence:
 * a wrong request also leads to a wrong result.
 * @param {ReplayCase} item @param {string} dataDir @param {Omit<ContractRequest, 'cases' | 'signal'>} request
 * @param {AbortSignal} [signal]
 * @returns {Promise<string[]>}
 */
async function runCase(item, dataDir, { dir, entry, tool, role, reveal }, signal) {
  const place = placeOfTool(dir, entry, tool);
  const timeoutMs = ROLES[role].maxTimeoutMs;
  let run;
  try {
    run = await runHost({
      dir, entry, tool, label: tool, input: item.input, workspace: null, dataDir, timeoutMs, signal, hosts: [],
      replay: { exchanges: item.exchanges, reveal },
    });
  } catch (err) {
    if (err instanceof TimeoutError) return [`${place}: the tool did not finish within ${timeoutMs / 1_000} seconds`];
    if (/** @type {{ code?: string }} */ (err).code !== 'E_CAPABILITY_TOOL') throw err;
    return [`${place}: the tool ended without a result${reveal ? `: ${errorMessage(err)}` : ''}`];
  }
  const { outcome, details } = run;
  const { problems = [], unused = [] } = outcome.replay ?? {};
  if (problems.length > 0) return problems;
  const ending = endingProblem(item, outcome, reveal);
  if (ending) return [`${outcome.ok ? place : placeInSource(details.stderr, fs.realpathSync(dir)) || place}: ${ending}`];
  if (unused.length > 0) return unused.map((missing) => `${place}: ${neverMade(missing, reveal)}`);
  return outcome.ok ? resultProblems(item, outcome.result, role, reveal).map((problem) => `${place}: ${problem}`) : [];
}

/** Whether the tool ended in the right way, with a result or with the right error.
 * @param {ReplayCase} item @param {import('./host-call.js').Outcome} outcome @param {boolean} reveal @returns {string} */
function endingProblem({ expectError }, outcome, reveal) {
  const wanted = expectError && `the tool must end with an error whose name is ${expectError} here`;
  if (outcome.ok) return wanted ? `${wanted}, not with a result` : '';
  const { name, message } = outcome.error;
  if (name === expectError) return '';
  const shown = reveal ? `${name}: ${message}` : COMMON_ERRORS.includes(name) ? name : 'an error of its own';
  return wanted ? `${wanted}, not with ${shown}` : `the tool must return a result here, but it ended with ${shown}`;
}

/** @param {import('../types.js').ReplayExchange['request']} request @param {boolean} reveal */
function neverMade({ method = 'GET', url, query = {} }, reveal) {
  if (!reveal) return 'a request that is needed for this result was never made';
  const search = String(new URLSearchParams(query));
  return `this request was never made, but it is needed for the result: ${method} ${url}${search && `?${search}`}`;
}

/** @param {ReplayCase} item @param {unknown} result @param {ResearchRole} role @param {boolean} reveal @returns {string[]} */
function resultProblems(item, result, role, reveal) {
  const form = formProblems(role, item.input, result);
  if (form.length > 0) {
    return form.map(({ at, rule, got }) => (reveal ? `${at}: ${rule}${got && `, got ${got}`}` : `${fieldOnly(at, role)}: ${rule}`));
  }
  if (!('expect' in item)) return [];
  return differencesOf(item.expect, result).map(({ at, want, got }) => {
    const field = at.replace(/^result\./, '');
    return reveal ? `${field} must be ${want}, not ${got}` : `${fieldOnly(field, role)} is not what belongs to the answer of the source`;
  });
}

/**
 * The place in a result without anything that comes from the case: no number of an entry, and no name of a field that
 * the role does not know, because the tool may have made it from the words that were asked for.
 * @param {string} at such as "results[3].title" @param {ResearchRole} role
 */
function fieldOnly(at, role) {
  const known = new Set(['result', 'the result', ...fieldsOf(ROLES[role].output)]);
  const parts = at.replace(/\[\d+\]/g, '[n]').split('.');
  return parts.every((part) => known.has(part.replace('[n]', ''))) ? parts.join('.') : 'a field that is not known here';
}

/** @param {JsonSchema} schema @returns {string[]} */
function fieldsOf({ properties = {}, items }) {
  return [...Object.entries(properties).flatMap(([name, inner]) => [name, ...fieldsOf(inner)]), ...(items ? fieldsOf(items) : [])];
}

/** Where a tool that gives a wrong result begins: the first export of src/<tool>.js, or else the entry of the capability.
 * @param {string} dir @param {string} entry @param {string} tool */
function placeOfTool(dir, entry, tool) {
  const file = `src/${tool}.js`;
  const lines = fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), 'utf8').split('\n') : [];
  const at = lines.findIndex((line) => /^export\b/.test(line));
  return at === -1 ? `${entry}:1` : `${file}:${at + 1}`;
}

/**
 * The check at installation: the cases that come with a tool are complete and fit its manifest, and the tool passes them.
 * @param {{ dir: string, entry: string, spec: import('../types.js').CapabilityToolSpec, signal?: AbortSignal }} request
 * @returns {Promise<string>} what was checked
 * @throws {ValidationError}
 */
export async function checkContract({ dir, entry, spec, signal }) {
  const offer = /** @type {import('../types.js').ToolOffer} */ (spec.offers);
  const cases = readCases(dir, offer.contract).map((item, i) => {
    const what = `${offer.contract}: case ${i + 1} ("${item.name}")`;
    assertValid(ROLES[offer.role].input, item.input, `${what}: the input for ${offer.role}`);
    const input = /** @type {Record<string, unknown>} */ (applyDefaults(spec.inputSchema, item.input));
    assertValid(spec.inputSchema, input, `${what}: the input for the tool ${spec.name}`);
    const other = item.exchanges.map(({ request }) => new URL(request.url).host).find((host) => !offer.hosts.includes(host));
    if (other) throw new ValidationError(`${what} asks ${other}, which is not among the hosts of the tool ${spec.name}.`);
    return { ...item, input };
  });
  const { ok, problems } = await runContract({ dir, entry, tool: spec.name, role: offer.role, cases, reveal: true, signal });
  if (!ok) throw new ValidationError(`${spec.name} does not do what ${offer.contract} says:\n${problems.join('\n')}`);
  return `${spec.name} passes ${cases.length} recorded cases for ${offer.role}`;
}

/** @param {string} dir @param {string} file @returns {ReplayCase[]} */
function readCases(dir, file) {
  let content;
  try {
    content = JSON.parse(fs.readFileSync(resolveInside(dir, file), 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new ValidationError(`Cannot read the recorded cases in ${file}: ${errorMessage(err)}`);
  }
  const { ok, errors } = validate(CASES_SCHEMA, content);
  if (!ok) {
    const shown = errors.slice(0, 5).map((e) => `${e.path || 'the file'}: ${e.message}`).join('; ');
    throw new ValidationError(`The recorded cases in ${file} are not complete: ${shown}`, errors);
  }
  const { cases } = content;
  if (cases.length < MIN_CASES) throw new ValidationError(`${file} has ${cases.length} recorded cases, but a tool with a role needs at least ${MIN_CASES}.`);
  return cases;
}

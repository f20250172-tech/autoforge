// @ts-check
/**
 * Questions to the language model: each one is a durable step, is counted, and may go wrong.
 *
 * One attempt is one step and one call. So a run that is stopped pays nothing twice, and the budget of a run that goes
 * on is the same as before. The form of an answer is read leniently here: the caller keeps what can be used.
 */
import { LlmContextError, LlmError, LlmUnavailableError, errorMessage, rethrowIfControl } from '../../core/errors.js';
import { extractJson } from '../../llm/text.js';
import { callsLeft, newBudget, spend } from './budget.js';

/**
 * @typedef {import('../../types.js').Role} Role
 * @typedef {import('../../types.js').RunContext} RunContext
 * @typedef {import('./shapes.js').Budget} Budget
 * @typedef {import('./shapes.js').Stage} Stage
 * @typedef {import('./prompts.js').Prompt} Prompt
 *
 * @typedef {object} Desk what every stage of a run works with
 * @property {RunContext} ctx
 * @property {Budget} budget what was used so far; put together again from the steps when a run goes on
 * @property {Set<string>} models that gave an answer
 *
 * @typedef {{ tooLong: boolean, problem: string }} Before why the attempt before this one gave nothing
 */

/** Thinking models use up most of it before the first word of their answer. */
const MAX_TOKENS = 12_000;
/** When the request did not fit the model. */
const FEWER_TOKENS = 4_000;
const TRIES = 2;

/** @param {RunContext} ctx @param {Budget['size']} size @returns {Desk} */
export const newDesk = (ctx, size) => ({ ctx, budget: newBudget(size), models: new Set() });

/**
 * What the run is doing, in words for the person who watches it. Called inside a step, so that a run that goes on does
 * not tell everything again.
 * @param {RunContext} ctx
 * @param {string} text
 * @param {number} [percent]
 */
export function say(ctx, text, percent) {
  ctx.progress({ phase: text, ...(percent !== undefined && { percent: Math.round(percent) }) });
  ctx.log('info', text);
}

/**
 * @template T
 * @param {Desk} desk
 * @param {object} question
 * @param {string} question.key name of the step, the same in every pass of a run
 * @param {Stage} question.stage
 * @param {Role} question.role
 * @param {string} question.purpose
 * @param {(before: Before | null) => Prompt} question.prompt
 * @param {(value: unknown) => T | null} question.use takes what is usable out of the answer; null: nothing is
 * @param {string} question.doing what the person who watches reads meanwhile
 * @param {number} [question.percent]
 * @param {number} [question.tries]
 * @returns {Promise<T | null>} null when the model gave nothing usable, or when no call is left for this stage
 */
export async function askModel(desk, { key, stage, role, purpose, prompt, use, doing, percent, tries = TRIES }) {
  const { ctx } = desk;
  /** @type {Before | null} */
  let before = null;
  for (let attempt = 1; attempt <= tries && callsLeft(desk.budget, stage) > 0; attempt++) {
    const name = attempt === 1 ? key : `${key}:again`;
    const last = before;
    /** @type {{ result: T | null, model: string } & Before} */
    const done = await ctx.step(name, async () => {
      say(ctx, doing, percent);
      const answer = await oneCall(ctx, { name, role, purpose, prompt: prompt(last), before: last });
      const { value, model, tooLong } = answer;
      const result = value === undefined ? null : use(value);
      const problem = value !== undefined && result === null ? 'It did not have the form asked for.' : answer.problem;
      return { result, model, tooLong, problem };
    });
    desk.budget = spend(desk.budget, stage);
    if (done.model) desk.models.add(done.model);
    if (done.result !== null) return done.result;
    before = done;
  }
  return null;
}

/**
 * @param {RunContext} ctx
 * @param {{ name: string, role: Role, purpose: string, prompt: Prompt, before: Before | null }} call
 * @returns {Promise<{ value: unknown, model: string } & Before>} `value` is undefined without an answer in JSON
 */
async function oneCall(ctx, { name, role, purpose, prompt, before }) {
  try {
    const { text, finishReason, model } = await ctx.services.llm.complete({
      role, purpose, runId: ctx.runId, signal: ctx.signal, temperature: 0,
      maxTokens: before?.tooLong ? FEWER_TOKENS : MAX_TOKENS,
      // Every attempt of every run is a question of its own, and an answer cut off is asked for again, not continued.
      cacheSalt: `${ctx.runId}#${name}`, continueOnLength: false,
      messages: messagesOf(prompt, before),
    });
    const value = extractJson(text);
    const broken = finishReason === 'length'
      ? 'It was cut off because it was too long. Answer more briefly.' : 'It was no valid JSON.';
    return { value, model, tooLong: false, problem: value === undefined ? broken : '' };
  } catch (err) {
    rethrowIfControl(err);
    // No model can answer now: the run waits and does not go on with less.
    if (err instanceof LlmUnavailableError || !(err instanceof LlmError)) throw err;
    ctx.log('warn', `The model gave no answer: ${errorMessage(err)}`, { step: name });
    return { value: undefined, model: '', tooLong: err instanceof LlmContextError, problem: '' };
  }
}

/** @param {Prompt} prompt @param {Before | null} before @returns {import('../../types.js').ChatMessage[]} */
function messagesOf({ system, user, name, schema, example }, before) {
  const form = [
    `Reply with ONE JSON value (${name}) and nothing else: no prose, no markdown fences.`,
    'It must validate against this JSON Schema:', JSON.stringify(schema),
    `Example of the shape (values are illustrative):\n${JSON.stringify(example, null, 2)}`,
    before?.problem && `Your last answer could not be used. ${before.problem}`,
  ].filter(Boolean).join('\n');
  return [
    { role: 'system', content: system }, { role: 'user', content: user }, { role: 'user', content: form },
  ];
}

/* ───────────── reading what came back ───────────── */

/**
 * The list in an answer, also when the model left out the object around it.
 * @param {unknown} value
 * @param {string} name
 * @returns {Record<string, unknown>[] | null} only its objects; null when there is no list
 */
export function listIn(value, name) {
  const list = Array.isArray(value) ? value : /** @type {Record<string, unknown> | null} */ (value)?.[name];
  return Array.isArray(list) ? list.filter((item) => item !== null && typeof item === 'object') : null;
}

/** @param {unknown} value @returns {string} one line; '' when it is no text */
export const lineOf = (value) =>
  (typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim() : '');

/** @param {unknown} value @returns {string[]} the texts of a list, none of them empty */
export const linesOf = (value) => (Array.isArray(value) ? value.map(lineOf).filter(Boolean) : []);

// @ts-check
/**
 * Between what a person wrote and the features that are built in steps: does the specification hold every wish of the
 * request, what does a new wish mean for a project that exists, and what a person is asked about it.
 *
 * A model only proposes here. Code decides what counts: a wish that is said to be missing must be quoted literally,
 * numbers and limits are given by code, and nothing is built from a wish before a person has seen its statements
 * (unless they said that they do not want to be asked).
 */
import { ConfigError, ForgeError, LlmContextError, LlmUnavailableError, errorMessage, rethrowIfControl } from '../core/errors.js';
import { cleanStatement } from './growth.js';
import { lessonText } from './prompts.js';
import { readRequestSecrets, redactSecrets } from './secrets.js';
import { LIMITS } from './steps/limits.js';
import { maskTypedPasswords } from './typed-secrets.js';

/**
 * @typedef {import('../types.js').RunContext<any>} RunContext
 * @typedef {import('../types.js').ChatMessage} ChatMessage
 * @typedef {import('../types.js').JsonSchema} JsonSchema
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {import('../types.js').ProjectGrowth} Growth
 * @typedef {import('./stacks.js').Stack} Stack
 * @typedef {import('./steps/index.js').StepRecord} StepRecord
 * @typedef {{ title: string, description: string, statements: string[], cut?: string[] }} WishFeature `cut`: statements that code
 *   left out, because a step has at most four
 */

/** Features that one wish may be cut into: the first is built, the others are suggestions. */
export const MAX_WISH_FEATURES = 4;
export const MAX_WISH_CHARS = 2_000;

/** What a model said about the request. `why`: nobody has compared it, for this reason; `retryAt`: a model may answer then. `uncompared`: quotes that do not stand in the request. @typedef {{ unmet: Growth['unmet'], uncompared?: string[], why: string, retryAt?: number }} Coverage */

/** Quotes that could not be compared: a person reads them, so not more than a few, and none of any length. */
const MAX_UNCOMPARED = 5;
const MAX_QUOTE_CHARS = 200;

const oneLine = (/** @type {string} */ text) => text.replace(/\s+/g, ' ').trim();

/**
 * Take passwords and keys out of what a person typed. Whoever receives a wish does this first, before it is stored
 * or shown anywhere: nothing needs the value, because it does not belong into the project. Found are values that look
 * generated, wherever they stand, and whatever stands directly after "password", "key" and the like (`typed-secrets.js`).
 * @param {string} text @returns {string} each one in its masked form, "Qx7k•••• (16 characters)" or "•••• (7 characters)"
 */
export function withoutSecrets(text) {
  return maskTypedPasswords(redactSecrets(text, { bareValues: true, known: readRequestSecrets(text).masked }));
}

/**
 * What a person answered to a question of a step, as it may be stored. Only the comment is text that they typed freely.
 * Every other run gets its answers as they were given: a workflow may have asked for exactly that value.
 * @param {Pick<import('../types.js').Run, 'kind' | 'input'>} run that has asked @param {unknown} answer @returns {unknown}
 */
export function answerWithoutSecrets({ kind, input }, answer) {
  const isStep = kind === 'build' && Boolean(/** @type {Partial<import('../types.js').BuildInput>} */ (input)?.step);
  if (!isStep || typeof answer !== 'object' || answer === null || !('comment' in answer) || typeof answer.comment !== 'string') return answer;
  return { ...answer, comment: withoutSecrets(answer.comment) };
}

/** The masked values in texts that went through `withoutSecrets`. @param {string[]} texts @returns {string[]} */
export function maskedIn(texts) {
  return [...new Set(texts.flatMap((text) => text.match(/[^\s=:"'“”„«(]{0,4}•{4} \(\d+ characters\)/g) ?? []))];
}

/** Signs that keyboards, phones and models put in the place of each other: apostrophes, quotation marks, dashes. */
const SAME_SIGN = ["'’‘‚‛`´ʼ′", '"“”„‟«»‹›″', '-‐‑‒–—―−'];
/** @param {string} char @returns {string} a pattern for the sign, in any of its forms */
function signPattern(char) {
  const forms = SAME_SIGN.find((all) => all.includes(char));
  return forms ? `[${forms.replace('-', '\\-')}]` : char.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&');
}

/**
 * Where a quotation stands in a text, whatever its spaces, its capital letters, the form of its apostrophes, quotation
 * marks and dashes, and the punctuation around it. Other words are never found: the wish would be the model's own.
 * @param {string} text @param {string} quote @returns {string | undefined} the words of the text itself, on one line
 */
export function passageIn(text, quote) {
  const inText = text.normalize('NFC');
  const written = oneLine(quote.normalize('NFC'));
  // As it is written first: "(a+b)" in the text is found with its brackets.
  for (const words of [written, written.replace(/^[\p{P}`´\s]+|[\p{P}`´\s]+$/gu, '')]) {
    if (!/[\p{L}\p{N}]/u.test(words)) continue;
    const pattern = words.split(' ').map((word) => [...word].map(signPattern).join('')).join('\\s+');
    const found = new RegExp(pattern, 'iu').exec(inText);
    if (found) return oneLine(found[0]);
  }
  return undefined;
}

/* ─────────────────────────── is every wish in the specification? ─────────────────────────── */

/** @type {JsonSchema} */
const COVERAGE_SCHEMA = {
  type: 'object',
  required: ['missing'],
  properties: {
    missing: {
      type: 'array',
      items: { type: 'object', required: ['quote', 'why'], properties: { quote: { type: 'string' }, why: { type: 'string' } } },
    },
  },
};

/** @param {{ title: string, summary: string, features: Array<{ id: string, title: string, description: string, statements: string[] }> }} product */
function productText({ title, summary, features }) {
  return [`Product: ${title}`, summary, '', ...features.map((f) =>
    `${f.id} ${f.title}: ${f.description}\n${f.statements.map((text, i) => `   ${f.id}.${i + 1} ${text}`).join('\n')}`)].join('\n');
}

/** @param {string} request @param {Spec} spec @param {Stack} stack @returns {ChatMessage[]} */
export function coverageMessages(request, spec, stack) {
  return [
    {
      role: 'system',
      content: 'You compare what a customer asked for with the list of features that will be built. You only look for wishes of the '
        + 'customer that no feature covers. You never add wishes of your own, and you do not judge the wording of the features.',
    },
    {
      role: 'user',
      content: [
        `<request>\n${request.trim()}\n</request>`,
        `<specification>\n${productText({ ...spec, features: spec.features.map((f) => ({ ...f, statements: f.acceptance })) })}\n</specification>`,
        stack.specRules ? `<stack_rules>\nThis exists already or is decided, so it is no missing wish: ${stack.specRules}\n</stack_rules>` : '',
        [
          'Which wishes of the request are in no feature? Answer as JSON: {"missing": [{"quote": "...", "why": "..."}]}.',
          '- "quote": the words of the request, copied exactly, as short as possible (one wish).',
          '- "why": in one sentence what a person could not do in the finished product.',
          '- A wish that a feature covers in other words is not missing. What describes the business or the style is no wish.',
          '- Most specifications are complete. Then the right answer is {"missing": []}.',
        ].join('\n'),
      ].filter(Boolean).join('\n\n'),
    },
  ];
}

/**
 * Ask once which wishes of the request are in no feature. Only what stands in the request counts (see `passageIn`), and what
 * is kept are the words of the request. Any other quote says nothing certain, but a person is told of it.
 * @param {RunContext} ctx
 * @param {{ request: string, spec: Spec, stack: Stack, salt: string }} input
 * @returns {Promise<Coverage>}
 */
export async function specCoverage(ctx, { request, spec, stack, salt }) {
  try {
    const { value } = await ctx.services.llm.completeJson({
      role: 'review', messages: coverageMessages(request, spec, stack), schema: COVERAGE_SCHEMA, schemaName: 'missing wishes',
      purpose: 'build.coverage', runId: ctx.runId, signal: ctx.signal, cacheSalt: salt, maxRepairs: 1,
    });
    /** @type {Growth['unmet']} */
    const unmet = [];
    /** @type {string[]} */
    const uncompared = [];
    for (const { quote: raw, why } of /** @type {{ missing: Growth['unmet'] }} */ (value).missing) {
      const quote = passageIn(request, raw);
      const written = oneLine(raw).slice(0, MAX_QUOTE_CHARS);
      if (quote !== undefined) {
        if (!unmet.some((other) => other.quote === quote)) unmet.push({ quote, why: oneLine(why) });
      } else if (/[\p{L}\p{N}]/u.test(written)) {
        ctx.log('info', `a missing wish was not counted, because the request does not say it: "${written}"`);
        if (!uncompared.includes(written) && uncompared.length < MAX_UNCOMPARED) uncompared.push(written);
      }
    }
    return { unmet, why: '', ...(uncompared.length > 0 ? { uncompared } : {}) };
  } catch (err) {
    rethrowIfControl(err);
    if (!(err instanceof ForgeError)) throw err;
    const reason = err instanceof ConfigError ? 'no model is set up' : err instanceof LlmContextError ? 'no model takes a request of this size' : errorMessage(err);
    ctx.log('warn', `nobody has compared the request with the specification: ${reason}`);
    return {
      unmet: [], why: `nobody has compared the request with the features (${reason})`,
      ...(err instanceof LlmUnavailableError && err.retryAt ? { retryAt: err.retryAt } : {}),
    };
  }
}

/**
 * The same as a durable step. A model that is away is waited for once; waiting for ever would keep the project from a
 * person whose reviewing model is gone.
 * @param {RunContext} ctx @param {string} key @param {{ request: string, spec: Spec, stack: Stack }} input
 * @returns {Promise<Coverage>}
 */
export async function coverageStep(ctx, key, input) {
  const ask = () => specCoverage(ctx, { ...input, salt: key });
  const answer = await ctx.step(key, ask);
  if (!answer.retryAt) return answer;
  await ctx.sleepUntil(key, answer.retryAt);
  return ctx.step(`${key}:again`, ask);
}

/** For the one rewrite of the specification. @param {Spec} spec @param {Growth['unmet']} unmet @returns {string} */
export function coverageFeedback(spec, unmet) {
  return ['This is your first specification:', productText({ ...spec, features: spec.features.map((f) => ({ ...f, statements: f.acceptance })) }), '',
    'It left out wishes of the request. Keep all of its features and put each of these wishes into a feature, a new one or one that fits:',
    ...unmet.map(({ quote, why }) => `- "${quote}": ${why}`)].join('\n');
}

/* ─────────────────────────── a wish for a project that exists ─────────────────────────── */

/** @type {JsonSchema} */
const WISH_SCHEMA = {
  type: 'object',
  required: ['features'],
  properties: {
    features: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['title', 'description', 'statements'],
        properties: {
          title: { type: 'string', minLength: 3, maxLength: 80 },
          description: { type: 'string', minLength: 10 },
          // No upper limit here: what is too much is cut by code, and no model is asked again for it.
          statements: { type: 'array', minItems: 1, items: { type: 'string', minLength: 8 } },
        },
      },
    },
  },
};

/**
 * @typedef {object} WishInput
 * @property {string} wish
 * @property {Spec} spec of the project @property {Growth} growth @property {Stack} stack
 * @property {string} [map] what exists, measured on the running project
 * @property {{ first: WishFeature[], comment: string }} [correction] the first answer, and what the person said about it
 */

/** @param {WishInput} input @returns {ChatMessage[]} */
export function wishMessages({ wish, spec, growth, stack, map = '', correction }) {
  const features = growth.features.filter(({ state }) => state === 'kept').map((f) => ({ ...f, statements: f.statements.map(({ text }) => text) }));
  return [
    {
      role: 'system',
      content: 'You are a product engineer. A finished, tested product exists, and its owner wants something added. You turn the wish '
        + 'into one small feature that an automated pipeline can build and test in one step without asking questions. You never add what was not asked for.',
    },
    {
      role: 'user',
      content: [
        `<specification>\nWhat exists:\n${productText({ ...spec, features })}\n</specification>`,
        map ? `<files_that_exist>\n${lessonText(map)}\n</files_that_exist>` : '',
        stack.specRules ? `<stack_rules>\n${stack.specRules}\n</stack_rules>` : '',
        `<request>\n${lessonText(wish.trim())}\n</request>`,
        correction ? `<old_version>\n${lessonText(JSON.stringify({ features: correction.first.map(({ title, description, statements }) => ({ title, description, statements })) }, null, 1))}\n</old_version>` : '',
        correction ? `<reviewer_feedback>\nThe owner read your answer in <old_version> and says: ${lessonText(correction.comment.trim())}\n</reviewer_feedback>` : '',
        [
          `Write what has to be built for the request${correction ? ', corrected as the owner says' : ''}, as JSON: {"features": [{"title": "...", "description": "...", "statements": ["..."]}]}.`,
          `- One feature is right for almost every wish. Only when it needs more than two pages or more than ${LIMITS.statements} statements, cut it into 2 to ${MAX_WISH_FEATURES} features, `
            + 'the one that the others need first. Each must be useful alone.',
          `- "statements": 1 to ${LIMITS.statements} sentences. Each says what the software does after a person acted on a page or sent something to an address, so that a test can do the same, as in "A visitor who sends the form without a name reads that the name is missing.", `
            + 'and never only what a page always says, as in "The page shows our motto."',
          '- "description": two or three sentences: who uses it, on which page, and which data it stores or shows.',
          '- What exists stays as it is. Use its pages and data under their names, and do not describe it again.',
        ].join('\n'),
      ].filter(Boolean).join('\n\n'),
    },
  ];
}

/**
 * What a wish means for the project. The first feature is the one to build.
 * @param {RunContext} ctx @param {WishInput} input
 * @returns {Promise<WishFeature[]>} 1 to `MAX_WISH_FEATURES`
 */
export async function wishToFeatures(ctx, input) {
  const { value } = await ctx.services.llm.completeJson({
    role: 'plan', messages: wishMessages(input), schema: WISH_SCHEMA, schemaName: 'features', purpose: 'build.wish',
    runId: ctx.runId, signal: ctx.signal, cacheSalt: input.correction ? 'wish#corrected' : 'wish',
  });
  const all = /** @type {{ features: WishFeature[] }} */ (value).features;
  if (all.length > MAX_WISH_FEATURES) ctx.log('info', `the wish was cut into ${all.length} features; only the first ${MAX_WISH_FEATURES} are kept`);
  return all.slice(0, MAX_WISH_FEATURES).map(({ title, description, statements }) => {
    if (statements.length > LIMITS.statements) ctx.log('info', `${oneLine(title)}: only the first ${LIMITS.statements} of ${statements.length} statements are kept`);
    const [kept, cut] = [statements.slice(0, LIMITS.statements), statements.slice(LIMITS.statements)].map((part) => part.map(cleanStatement));
    return { title: oneLine(title), description: oneLine(description), statements: kept, ...(cut.length > 0 ? { cut } : {}) };
  });
}

/* ─────────────────────────── what a person is asked ─────────────────────────── */

/**
 * Why a step that was started for a wish of the request does not take it off the list: only when the wish came back as one
 * feature, whole and uncorrected, nobody can doubt that the step is that wish.
 * @param {WishFeature[]} features what the wish became @param {boolean} corrected whether the person has corrected it
 * @returns {string} '' when the step is the wish
 */
export function whyWishStays([feature, ...later], corrected) {
  const { cut = [] } = feature;
  return [
    later.length > 0 ? `it was cut into ${later.length + 1} features and only the first was built` : '',
    cut.length > 0 ? `${cut.length} of its statements ${cut.length === 1 ? 'was' : 'were'} left out` : '',
    corrected ? 'you corrected what is built' : '',
  ].filter(Boolean).join(', and ');
}

/**
 * @param {WishFeature[]} features the first is built
 * @param {{ again?: boolean, stays?: string }} [options] `again`: asked a second time, after the one correction; `stays`: the
 *   step was started for a wish of the request, which stays on the list for this reason
 * @returns {string} markdown
 */
export function statementsBody([feature, ...later], { again = false, stays = '' } = {}) {
  const { cut = [] } = feature;
  return [
    `**${feature.title}**`, '', feature.description, '', 'When it is done, this is true, and a test checks each point:', '',
    ...feature.statements.map((text, i) => `${i + 1}. ${text}`), '',
    ...(later.length > 0 ? ['Your wish is too large for one step. These parts are not built now; they are kept as suggestions:', '', ...later.map(({ title }) => `- ${title}`), ''] : []),
    ...(cut.length > 0 ? [`A step has at most ${LIMITS.statements} points. ${cut.length === 1 ? 'This one is' : 'These are'} not built and not kept anywhere else:`, '', ...cut.map((text) => `- ${text}`), ''] : []),
    ...(stays ? [`The wish of your request stays on the list of what is not built, because ${stays}.`, ''] : []),
    again ? 'Your correction is in. Say yes to build it, or no to leave the project as it is.'
      : 'If something is wrong or missing, write it as a comment. It is corrected once, and you are asked again.',
  ].join('\n');
}

/** @param {StepRecord} failed @returns {string} markdown: what failed, what was expected and what came */
export function failureBody({ title, statements, failures = [], why, lastFailedDir }) {
  const shown = failures.slice(0, 3).flatMap((failure) => {
    const statement = statements.find(({ id, text }) => id === failure.statement || text === failure.statement);
    return [
      `**${statement ? `${statement.id} ${statement.text}` : failure.title}**`, '',
      ...(statement && !failure.title.includes(statement.text) ? [failure.title, ''] : []),
      '```', failure.detail.trim().slice(0, 1_200).replaceAll('```', "'''"), '```', '',
    ];
  });
  return [
    `The first attempt at "${title}" did not pass every check, so nothing was changed in the project.`, '',
    ...(shown.length > 0 ? shown : [why ?? '', '']),
    ...(lastFailedDir ? [`The attempt can be read in ${lastFailedDir}`, ''] : []),
    '"Try again" starts with a new plan that knows the reasons above. "Stop" leaves the project as it is.',
  ].join('\n');
}

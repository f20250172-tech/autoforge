// @ts-check
/**
 * What the models are asked in a step. The wording for the plan and for the test of a page is the one that a trial with
 * the weakest free model ended with (docs/design/staged-builds/DECISIONS.md, "After the trial"); change it only with
 * another trial. Everything else is asked as in every build, with the step's own files and the map in view.
 */
import { END_SENTINEL, singleFileInstructions } from '../../agent/protocol.js';
import { fileList, lessonText, sourceFileMessages } from '../prompts.js';
import { LIMITS } from './limits.js';

/**
 * @typedef {import('../../types.js').ChatMessage} ChatMessage
 * @typedef {import('../../types.js').Spec} Spec
 * @typedef {import('../stacks.js').Stack} Stack
 * @typedef {import('../generate.js').BuildEnv} BuildEnv
 * @typedef {import('./index.js').KeptFeature} KeptFeature
 * @typedef {import('./plan.js').PlannedStepFile} PlannedStepFile
 * @typedef {Array<{ path: string, surface: string[], content?: string }>} Dependencies
 */

/** @param {import('./plan.js').StepRoute[]} routes @returns {string} */
export const routesText = (routes) => routes.map(({ method, path, takes, answers, refuses }) => [
  `${/^\/api\/admin\//.test(path) ? 'owner: ' : ''}${method} ${path}`, takes.length > 0 ? ` takes { ${takes.join(', ')} }` : '', ` → ${answers}`,
  ...refuses.map((refusal) => `\n  refuses: ${refusal}`),
].join('')).join('\n');

/* ─────────────────────────── the plan ─────────────────────────── */

/**
 * @param {{ facts: import('./plan.js').StepFacts, spec: Spec, stack: Pick<Stack, 'conventions'>, kept: KeptFeature[], map: string,
 *   errors: string[], failed?: string }} c `failed`: why the first attempt at this step was not kept
 * @returns {ChatMessage[]}
 */
export function stepPlanMessages({ facts, spec, stack, kept, map, errors, failed }) {
  const { number: nn, feature, required } = facts;
  const finished = kept.map(({ id, title }) => `${id} ${title}`).join('; ');
  const named = [
    ...(spec.dataModel ?? []).map(({ entity, fields }) => `${entity}: ${fields.join(', ')}`), ...(spec.interfaces ?? []),
  ].map((line) => `- ${line}`).join('\n');
  const newFiles = required.length > 0 ? LIMITS.files : LIMITS.newFiles;
  return [
    {
      role: 'system',
      content: 'You are a software architect. You plan one small step of a project that grows step by step: the files that add one feature to what exists. '
        + 'Each file is then written by a different engineer who sees only your description of it. Your plan is checked by a program.',
    },
    {
      role: 'user',
      content: [
        `<feature>\n${feature.id} ${feature.title}: ${feature.description}\nStatements:\n${feature.statements.map((text, i) => `${feature.id}.${i + 1} ${text}`).join('\n')}\n</feature>`,
        `<product>\n${spec.title}. ${spec.summary}${finished ? ` Finished features: ${finished}.` : ' This is its first feature.'}${
          named ? `\nFor the whole product these data and addresses were noted. Use only what this feature needs; what exists counts more:\n${named}` : ''}\n</product>`,
        `<stack_rules>\n${stack.conventions}\n</stack_rules>`,
        `<what_exists>\n${map || 'Only the foundation. This is the first step.'}\n</what_exists>`,
        required.length > 0 ? `<required_files>\nThese files do not exist yet and every project needs them. Plan them in this step:\n${required.map((file) => `- ${file.path}: ${file.purpose}`).join('\n')}\n</required_files>` : '',
        failed ? `<what_went_wrong>\nThis step was tried before, with another plan, and was not kept. Plan it so that this does not happen again:\n${failed}\n</what_went_wrong>` : '',
        errors.length > 0 ? `<problems_in_your_previous_plan>\n${errors.map((error) => `- ${error}`).join('\n')}\n</problems_in_your_previous_plan>` : '',
        ['Write the plan of this step as JSON with "overview", "routes", "files" and "changes".', '"files": the NEW files. For each:',
          '- "path": project-relative with forward slashes. - "kind": "source" (code of the server), "asset" (everything in public/) or "test".',
          '- "purpose": one or two sentences saying exactly what the file contains and how it behaves; for a feature module its tables with columns and its routes with the fields they take and answer.',
          '- "exports": for files in src/ the exported names with parameters and result. Empty for other files.',
          '- "dependsOn": files, planned or existing, that must exist first because this file imports, calls or tests them.',
          `- "approxLines": target size, at most ${LIMITS.lines}.`,
          '"changes": existing files that must be changed, each with "what" to change. Mostly empty.'].join('\n'),
        ['"routes": the NEW routes of the feature module. The test and the module are written by two engineers who see only this, so name every field. For each:',
          '- "method" and "path", such as "/api/gifts/:code"; every path begins with /api/, a route for the owner with /api/admin/. A route in <what_exists> exists already: use it, never plan it again.',
          '- "takes": the names of the fields of the body or the query. - "answers": status and field names, such as "201 { code }" or "200 [{ id, name }]" or "204".',
          '- "refuses": each refusal with its status, its field and the exact text that a statement names, such as "400 email: Please enter your e-mail address." or "404 There is no such gift."'].join('\n'),
        ['Rules:',
          `- At most ${newFiles} new files and at most ${LIMITS.changedFiles} changed files, together at most ${LIMITS.files}. One page needs 5 new files (module, HTML, script, two tests), two pages need 7.`,
          `- Exactly one new file in src/features/. Its name is src/features/${nn}-<name>.js, and it exports "feature".`,
          `- Exactly one test/${nn}-<name>.test.js that sends requests. When a page or page script is written or changed, also exactly one test/${nn}-<name>.page.test.js that uses the pages in a browser. Each of them tests every statement.`,
          '- Everything in <what_exists> is finished. Never plan these files as new. Use its tables, routes and exports under exactly these names.',
          '- src/app.js finds the new feature module by itself, and /lib/site.js shows the links that the module names in "pages": never plan or change either. Files of the foundation (server.js, src/app.js, lib/, public/lib/, test/foundation/) are never in "files" or "changes".',
          '- Every new page public/<page>.html has its script public/<page>.js. A style goes into the existing public/style.css, and only if it is really missing.'].join('\n'),
        `Example for another feature, "F5 Gift cards" with the statements F5.1 to F5.3 (only paths, exports and dependsOn; you also write the other fields):
src/features/05-gifts.js        source  exports ["feature", "giftByCode(db, code) → gift or undefined"]  dependsOn ["src/features/01-customers.js"]
test/05-gifts.test.js           test    dependsOn ["src/features/05-gifts.js"]
public/gifts.html               asset   dependsOn []
public/gifts.js                 asset   dependsOn ["public/gifts.html", "src/features/05-gifts.js"]
test/05-gifts.page.test.js      test    dependsOn ["src/features/05-gifts.js", "public/gifts.html", "public/gifts.js"]
"changes": []   (the navigation shows the new page by itself, because the feature module names it in "pages")`,
      ].filter(Boolean).join('\n\n'),
    },
  ];
}

/* ─────────────────────────── the files ─────────────────────────── */

/** @param {Pick<Stack, 'conventions'>} stack @param {string} file @param {string} role */
const system = (stack, file, role) => ({
  role: /** @type {const} */ ('system'),
  content: [
    `You are ${role}. You write one complete, working file per answer for a project built by an automated pipeline.`,
    'Your file is checked by programs right away (syntax check, import check, tests). Nobody will fix it by hand.', '', 'PROJECT RULES', stack.conventions, '',
    singleFileInstructions(file),
  ].join('\n'),
});

/**
 * The feature a request is about. In an attempt the specification holds exactly that one; a caller that only knows
 * the step (a repair of one file) is served from there.
 * @param {Pick<BuildEnv, 'spec' | 'step'>} env @returns {import('../../types.js').SpecFeature}
 */
function featureOf({ spec, step }) {
  const [first] = spec.features ?? [];
  if (first) return first;
  if (!step) throw new TypeError('A request for a step needs the feature of the step.');
  const { id, title, description, statements } = step.feature;
  return { id, title, description, acceptance: statements };
}

/** The feature of the step with its numbered statements. @param {BuildEnv} env */
function specification(env) {
  const { spec } = env;
  const feature = featureOf(env);
  return `<specification>\nProduct: ${spec.title}\n${spec.summary}\n${feature.id} ${feature.title}: ${feature.description}\nStatements (each is true when the work is done):\n${feature.acceptance.join('\n')}\n</specification>`;
}

/** @param {Dependencies} files @param {string} intro */
function filesSection(files, intro) {
  if (files.length === 0) return '';
  const shown = files.map(({ path, surface, content }) => (content === undefined ? `--- ${path} (exports) ---\n${surface.join('\n') || '(no exports)'}` : `--- ${path} (complete file) ---\n${content.trimEnd()}`));
  return `<files_you_can_use>\n${intro}\n${shown.join('\n\n')}\n</files_you_can_use>`;
}

const IMPORTS = "- Import only from 'node:test', 'node:assert/strict', 'node:crypto', '../lib/testing.js', '../lib/browser-testing.js' and '../src/app.js'.";
/** @param {string} id */
const ONE_FOR_EACH = (id) => `- Write exactly one top-level test() for each statement. Its name begins with the id of the statement: test('${id}.1 …', async (t) => { … }).`;

/** What the gate refuses (`check-structure.js`). */
const EVERY_CHECK_RUNS = '- Every check runs and may fail: no catch, no .catch(), no assertion or step behind if, ? :, && or ||, and no return before a check. '
  + 'Write assert.ok(x) or assert.equal(a, b), never assert(x). Loops with for (… of …) and functions of this file that you call are fine, '
  + 'but a check in a loop must run at least once: make the test create what it loops over, or assert the length of the list first.';

/** @param {string} id of the feature */
const PAGE_RULES = (id) => [
  IMPORTS,
  ONE_FOR_EACH(id),
  '- Each test does on the page what the statement says and then waits for what the person must see. It must fail when the statement is not true.',
  '- Every test starts its own service and needs nothing from the other tests. A browser has only open(); it closes by itself.',
  '- The database of a test is empty, so the test first makes everything exist that it then clicks or reads, with site.request to the routes that exist, '
    + 'with the fields that they take, and for a route marked "owner:" signed in as the owner: '
    + "await site.request('PUT', '/api/admin/…', { ...(await site.signInAsAdmin()), body: { … } }).",
  '- Before a form is sent, fill every one of its fields with a valid value, except a field that the statement leaves empty. Read in the server module what is valid.',
  '- Wait with waitForText for every text and number that the statement names, written exactly as in the statement.',
  '- What the script will add (a message at a field, the entries of a list) is not in the HTML, so nobody knows its id or class: do not guess one. Look for its text in the nearest element that the HTML has: page.waitForText(\'#that-list\', \'Hello\').',
  "- A text about a mistake may appear at its field or in a line for messages. Look for it in the whole page, never in one element: page.waitForText('main', 'Please …').",
  "- A list may have any order. To use the button of one entry, name a text of that entry: page.click('#that-list button', 'Delete', { beside: 'Hello' }). Only click takes beside.",
  "- When one entry goes, the list itself stays. Wait for its text: page.waitForTextGone('#that-list', 'Hello'). waitForHidden is only for a whole element. An empty element counts as not visible.",
  "- An entry or element that is only covered, folded or out of view is not gone: both waits fail for it. Whether a folded panel can be seen is asked with page.isVisible('#that-panel').",
  "- page.options('#that-select') returns the texts of all options that can be chosen; page.text('#that-select') only the chosen one.",
  '- "Sees none", "does not see": first make the thing exist (with site.request or on a page), otherwise the test proves nothing. '
    + "When something done on the page makes it go, wait with page.waitForTextGone(selector, text). When nothing was done on the page, "
    + "wait for something that is there, and check: assert.equal((await page.text('main')).includes('Hello'), false).",
  EVERY_CHECK_RUNS,
  '- A text that is in the HTML from the start proves nothing. Wait for one that appears only when the statement is true. '
    + 'Neither does one that the page shows already before the button is pressed: after the last click, wait for a text that this click brings.',
  '- No skip, todo or only. No network.',
];

/** @param {string} id of the feature */
const REQUEST_RULES = (id) => [
  IMPORTS,
  ONE_FOR_EACH(id),
  '- Each test sends the requests that the page of the statement will send, and compares what is answered: the status, and single fields of the answer. It must fail when the statement is not true.',
  '- When a statement is about something that a person sees on a page, test the data behind it: what the page asks for must be answered with what the person has to see.',
  '- Use the addresses, the names of the fields and the texts exactly as the routes above name them. For an answer that is refused, compare the status and the text that the statement names, nothing else.',
  '- Every test starts its own service and needs nothing from the other tests. Close the service with t.after(site.close).',
  '- The database of a test is empty, so the test first makes everything exist that the statement needs, with requests to the routes that exist, '
    + 'with the fields that they take, and for a route marked "owner:" signed in as the owner: { ...(await site.signInAsAdmin()), body: { … } }.',
  '- "Sees none", "is not shown": first make the thing exist, otherwise the test proves nothing.',
  EVERY_CHECK_RUNS,
  '- Send the request, assert the status first, then the fields. The status 200 alone proves nothing: compare at least one field of an answer of the routes above.',
  '- The last request of each test to the routes above is the one that the statement is about: compare its status and at least one of its fields. '
    + 'Requests that prepare something, or only show that a route works, come before it. For "is gone" compare the whole list: assert.deepEqual(answer.json, []).',
  '- No skip, todo or only. No network.',
];

/**
 * Ask for a test of the statements of a step, new or once more.
 * @param {BuildEnv} env @param {PlannedStepFile} file
 * @param {{ dependencies: Dependencies, current?: string, feedback?: string, lessons?: string }} c
 * @returns {ChatMessage[]}
 */
export function stepTestMessages(env, file, { dependencies, current, feedback, lessons }) {
  const isPage = /\.page\.test\.js$/.test(file.path);
  const module = dependencies.find(({ path }) => /^src\/features\//.test(path) && env.own?.has(path));
  const contract = env.plan.files.filter((one) => file.dependsOn.includes(one.path) && env.own?.has(one.path) && /^src\//.test(one.path));
  const { id, title } = featureOf(env);
  const others = dependencies.filter((one) => one !== module && !(isPage && /\.css$/.test(one.path)));
  return [
    system(env.stack, file.path, 'a senior test engineer'),
    {
      role: 'user',
      content: [
        specification(env),
        filesSection(others, isPage ? 'These files already exist exactly as shown. Scripts that are missing here are written after your test.' : 'These files already exist exactly as shown.'),
        module?.content !== undefined
          ? `<server_module>\nThe finished server side of this feature, ${module.path}. Never import it.\n${module.content.trim()}\n</server_module>`
          : contract.length > 0 ? `<modules_under_test>\nThese modules are about to be written to this contract. Test them only through requests to the service, never import them.\n${fileList(contract)}\n</modules_under_test>` : '',
        lessons ? `<checks_from_earlier_projects>\nMistakes made in similar software. Test such a point only inside the test of a statement that is about it.\n\n${lessonText(lessons)}\n</checks_from_earlier_projects>` : '',
        current ? `<current_test_file path="${file.path}">\n${current.trimEnd()}\n</current_test_file>` : '',
        feedback ? `<previous_attempt_rejected>\n${feedback}\n</previous_attempt_rejected>` : '',
        `<file_to_write>\npath: ${file.path}\npurpose: ${isPage ? `uses the pages of "${title}" in a browser the way a person does` : `sends the requests of "${title}" to the service`}; one test for each statement\n</file_to_write>`,
        [`Write the complete test file ${file.path} now.`, ...(isPage ? PAGE_RULES(id) : REQUEST_RULES(id)),
          `- Keep it under 150 lines. Path line first, one fenced block, then ${END_SENTINEL}.`].join('\n'),
      ].filter(Boolean).join('\n\n'),
    },
  ];
}

/**
 * Ask for a file of the step that is no test: a new one as in every build, one that exists with what has to change.
 * @param {BuildEnv} env @param {PlannedStepFile} file
 * @param {{ dependencies: Dependencies, tests: Array<{ path: string, content: string }>, feedback?: string, lessons?: string, before?: string | null }} c
 *   `before`: the file as it was before the step
 * @returns {ChatMessage[]}
 */
export function stepFileMessages(env, file, { dependencies, tests, feedback, lessons, before }) {
  const own = { ...env.plan, files: env.plan.files.filter((one) => env.own?.has(one.path)) };
  if (file.change === undefined || !before) {
    return sourceFileMessages({ spec: env.spec, stack: env.stack, plan: own, file, dependencies, tests, lessons, feedback });
  }
  return [
    system(env.stack, file.path, 'a senior software engineer who extends a file that works'),
    {
      role: 'user',
      content: [
        specification(env),
        `<project_files>\nThe files of this step:\n${fileList(own.files.filter((one) => one !== file))}\n</project_files>`,
        filesSection(dependencies, 'These files already exist exactly as shown.'),
        tests.length > 0 ? `<tests_that_must_pass>\n${tests.map((one) => `--- ${one.path} ---\n${one.content.trimEnd()}`).join('\n\n')}\n</tests_that_must_pass>` : '',
        `<current_file path="${file.path}">\n${before.trimEnd()}\n</current_file>`,
        feedback ? `<previous_attempt_rejected>\n${feedback}\n</previous_attempt_rejected>` : '',
        `<file_to_write>\npath: ${file.path}\nwhat to change: ${file.change}\n</file_to_write>`,
        `Write the COMPLETE file ${file.path} with this change. Everything else in it is in use and stays exactly as it is: every export under its name, every id, every text. `
          + `In a feature module the SQL texts in "migrations" are never edited; a new one is added at the end, and it only adds: a table, or a column with ALTER TABLE … ADD COLUMN. No placeholders. Path line first, one fenced block, then ${END_SENTINEL}.`,
      ].filter(Boolean).join('\n\n'),
    },
  ];
}

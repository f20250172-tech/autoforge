// @ts-check
/**
 * README and build report writers. Both are generated from facts the pipeline recorded (specification, plan,
 * check results, ledger), not by a model: a report must not be able to claim success that did not happen.
 */

import { MAX_VERDICTS_PER_BUILD, endOfFinding } from './findings.js';
import { redactSecrets } from './gates.js';
import { FILE_KIND_NAMES, countsOf, keptOf, partialLabel } from './growth.js';

export { partialLabel } from './growth.js';

/** @typedef {import('./lessons.js').LessonName} LessonName */
/**
 * @typedef {object} LessonReport
 * @property {LessonName[]} given lessons that the models of this build received
 * @property {{ name: string, lessons: LessonName[] }} [builtIn] lessons that the template of the project was built with
 * @property {import('./learn.js').Learned} learned
 */

/**
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {import('../types.js').Plan} Plan
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').ReviewIssue} ReviewIssue
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('./stacks.js').Stack} Stack
 * @typedef {import('../types.js').ProjectGrowth} Growth
 * @typedef {import('./growth.js').AuthorRow} AuthorRow
 */
/**
 * What a project that is built in steps adds to the README and the report.
 * @typedef {object} InSteps
 * @property {Growth} [growth]
 * @property {AuthorRow[]} [authors] who wrote what
 * @property {string} [pagesNotTried] why the pages were not tried, when that is all that is wrong (every kind of project)
 * @property {string} [partial] what is missing, when that is all that is wrong
 */

/**
 * Models that answered for a run and the number of calls, from the usage ledger.
 * @param {Db} db @param {string} runId
 * @returns {{ models: string[], calls: number, failedCalls: number, tokens: number }}
 */
export function llmUsageForRun(db, runId) {
  const rows = db.all(
    `SELECT COALESCE(routed_via, provider_id || '/' || model) AS m, COUNT(*) AS c FROM llm_calls
     WHERE run_id = ? AND status = 'ok' AND cached = 0 GROUP BY m ORDER BY c DESC`,
    [runId],
  );
  const totals = db.get(
    `SELECT COALESCE(SUM(status = 'ok' AND cached = 0), 0) AS ok, COALESCE(SUM(status != 'ok'), 0) AS failed,
            COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens FROM llm_calls WHERE run_id = ?`,
    [runId],
  );
  return {
    models: rows.map((r) => `${r.m} (${r.c})`),
    calls: Number(totals?.ok ?? 0),
    failedCalls: Number(totals?.failed ?? 0),
    tokens: Number(totals?.tokens ?? 0),
  };
}

/**
 * The models of a project that was built in more than one run.
 * @param {ReturnType<typeof llmUsageForRun>} usage of this run
 * @param {{ models?: string[], llmCalls?: number }} [before] stored by the runs before
 * @returns {ReturnType<typeof llmUsageForRun>} `failedCalls` and `tokens` are those of this run
 */
export function mergeUsage(usage, before) {
  if (!before) return usage;
  /** @type {Map<string, number>} */
  const calls = new Map();
  for (const text of [...before.models ?? [], ...usage.models]) {
    const [, name, count] = /^(.*) \((\d+)\)$/.exec(text) ?? [text, text, '0'];
    calls.set(name, (calls.get(name) ?? 0) + Number(count));
  }
  const models = [...calls].sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name} (${count})`);
  return { ...usage, models, calls: usage.calls + (before.llmCalls ?? 0) };
}

/** @param {VerifyResult | null} verify @returns {string} markdown table of the checks */
export function checksTable(verify) {
  if (!verify) return '_No checks were run._';
  const rows = verify.checks.map((c) => {
    const state = c.skipped ? `skipped${c.reason ? ` (${c.reason})` : ''}` : c.ok ? 'passed' : c.timedOut ? 'FAILED (timed out)' : 'FAILED';
    return `| ${c.name} | ${state} | ${(c.durationMs / 1000).toFixed(1)} s |`;
  });
  return ['| Check | Result | Time |', '|---|---|---|', ...rows].join('\n');
}

/** @typedef {{ files: number, of: number }} ReviewGap source files that no review has seen, of all that were written */

/**
 * The status of a project whose checks passed, when it does not count as reviewed.
 * @param {ReviewGap} [gap] set when there was a review, but not of everything
 */
export function notReviewedLabel(gap) {
  return `Checks passed, ${gap && gap.files > 0 ? `${gap.files} of ${gap.of} source files ` : ''}not reviewed`;
}

/** The status of a project that passed every check but the one for which a browser is needed. */
export const PAGES_NOT_TRIED_LABEL = 'Checks passed, pages not tried in a browser';

/** Text of a model or a person inside a line of a table. @param {string} text */
const cell = (text) => text.replace(/\s+/g, ' ').replaceAll('|', '\\|').trim();

/** @param {AuthorRow[]} rows @returns {string[]} lines */
function authorsTable(rows) {
  const kinds = FILE_KIND_NAMES.filter((kind) => rows.some((row) => row.lines[kind]));
  return [
    `| Lines written by | ${kinds.join(' | ')} | Together |`, `|---|${'---|'.repeat(kinds.length + 1)}`,
    ...rows.map((row) => `| ${cell(row.who)} | ${kinds.map((kind) => row.lines[kind] ?? 0).join(' | ')} | ${row.total} |`),
  ];
}

/** @param {Growth} growth @returns {string[]} lines */
function featuresSection({ features, tried, suggestions, unmet, uncompared = [] }) {
  const out = ['', '## Features'];
  for (const { id, title, description, state, attempts, why, statements } of features) {
    const times = attempts === 1 ? '1 attempt' : `${attempts} attempts`;
    const isKept = state === 'kept';
    out.push('', `### ${id} ${title}: ${isKept ? `in the project (${times})` : state === 'skipped' ? 'missing, not tried' : `missing (${attempts === 0 ? 'not tried' : times})`}`, '', description, '');
    if (!isKept && why) out.push(`It is missing because: ${oneLine(why)}`, '');
    out.push(...statements.map((s) => `- ${s.id} ${s.text}${!isKept ? '' : s.test ? ` — tested in \`${s.test}\`` : ' — **no test stands for this**'}${
      isKept && s.alreadyTrue ? ' (was already true before this step)' : ''}`));
  }
  if (unmet.length > 0) {
    out.push('', '## Wishes of the request that are in no feature', '', ...unmet.map(({ quote, why }) => `- "${quote}": ${why}`));
  }
  if (uncompared.length > 0) {
    out.push('', '## Could not be compared with the request', '', 'The reviewing model named these as missing, but the words are not in the request, so it may have invented them. They count for nothing: '
      + 'the status does not depend on them. If one of them is a wish of yours, add it as a step.', '', ...uncompared.map((quote) => `- "${oneLine(quote)}"`));
  }
  if (tried.length > 0) {
    out.push('', '## Tried, not added', '', 'These steps did not pass every check. They changed nothing in the project.', '');
    for (const { at, title, wish, why, lastFailedDir } of tried.toReversed()) {
      out.push(`- **${title}** (${new Date(at).toISOString().slice(0, 10)}${wish && wish !== title ? `, asked for as "${oneLine(wish).slice(0, 300)}"` : ''}): ${oneLine(why)}${
        lastFailedDir ? ` The attempt can be read in \`${lastFailedDir}\`.` : ''}`);
    }
  }
  if (suggestions.length > 0) {
    out.push('', '## Suggestions', '', 'Parts of a wish that was too large for one step. Each can be added as a step of its own.', '',
      ...suggestions.map(({ title, description }) => `- **${title}**: ${description}`));
  }
  return out;
}

/** @param {string} text */
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

/**
 * README for a from-scratch project.
 * @param {{ spec: Spec, plan: Plan, stack: Stack, verified: boolean, reason?: string, notReviewed?: string, reviewGap?: ReviewGap } & InSteps} input
 *   `reason`: why a project whose checks may all have passed is not verified; `notReviewed`: why it does not count as
 *   reviewed
 * @returns {string}
 */
export function renderReadme({ spec, plan, stack, verified, reason = '', notReviewed = '', reviewGap, growth, authors, pagesNotTried, partial }) {
  const features = growth ? keptOf(growth) : spec.features;
  const missing = growth ? [
    ...growth.features.filter(({ state }) => state !== 'kept').map(({ title, why }) => `- **${title}**: ${oneLine(why ?? 'not built')}`),
    ...growth.unmet.map(({ quote, why }) => `- "${quote}": ${why}`),
  ] : [];
  const headline = pagesNotTried ? `${PAGES_NOT_TRIED_LABEL}. ` : growth && partial ? `${partialLabel(countsOf(growth))}. ` : '';
  const run = stack.run
    ? [
        '```bash',
        'npm start',
        '```',
        '',
        `Then open http://localhost:${stack.run.defaultPort} . Set the \`${stack.run.portEnv}\` environment variable to use another port.`,
      ]
    : stack.cliSmoke
      ? ['```bash', `node ${stack.cliSmoke.args.join(' ')}`, '```']
      : [];
  const foundation = stack.foundation
    ? ['', `The other files are the tested foundation "${stack.title}". Its own tests are part of \`npm test\`.`]
    : [];
  return [
    `# ${spec.title}`,
    '',
    spec.summary,
    '',
    '## Features',
    '',
    ...features.map((f) => `- **${f.title}** — ${f.description}`),
    ...(features.length === 0 ? ['None yet.'] : []),
    ...(missing.length > 0 ? ['', '## Asked for, but not in it', '', ...missing] : []),
    '',
    '## Requirements',
    '',
    'Node.js 22.13 or newer. No packages to install.',
    '',
    '## Run',
    '',
    ...run,
    '',
    '## Test',
    '',
    '```bash',
    'npm test',
    '```',
    '',
    '## Files',
    '',
    ...plan.files.map((f) => `- \`${f.path}\` — ${f.purpose}`),
    ...foundation,
    ...(authors ? ['', '## Who wrote what', '', ...authorsTable(authors)] : []),
    ...(spec.assumptions.length ? ['', '## Assumptions', '', ...spec.assumptions.map((a) => `- ${a}`)] : []),
    '',
    '---',
    '',
    verified && notReviewed
      ? `Built by AutoForge. **${notReviewedLabel(reviewGap)}**: ${notReviewed}. The verification record is in \`FORGE_REPORT.md\`.`
      : verified
      ? 'Built and verified by AutoForge. The verification record is in `FORGE_REPORT.md`.'
      : `Built by AutoForge. **${headline}This project is not verified**${reason ? `: ${reason}` : ''} — read \`FORGE_REPORT.md\` before relying on it.`,
    '',
  ].join('\n');
}

/**
 * @typedef {object} ReportInput
 * @property {string} title
 * @property {string} request
 * @property {'blueprint' | 'scratch'} mode
 * @property {string} [blueprint]
 * @property {string} [stack]
 * @property {string} [foundation] title of the starter, when the project is built on one
 * @property {LessonReport} [lessons]
 * @property {'verified' | 'unverified' | 'failed'} status
 * @property {string} [reason] why a project whose checks may all have passed is not verified
 * @property {string} [notReviewed] why the project does not count as reviewed; '' when it does
 * @property {ReviewGap} [reviewGap] set when there was a review, but not of everything
 * @property {string[]} [secrets] credentials from the request, masked wherever they would appear in the report
 * @property {VerifyResult | null} verify
 * @property {Array<{ path: string, ok: boolean, problems: string[] }>} [files]
 * @property {Array<{ path: string, ok: boolean, detail: string }>} [units]
 * @property {{ rounds: number, reverted: number }} [repair]
 * @property {{ issues: ReviewIssue[], fixed: string[], abstained: boolean, unseen?: string[], verdicts?: number }} [review]
 * @property {import('./learn.js').Incident[]} [changedTests] test files that were written again, because somebody found
 *   a test in them wrong
 * @property {Array<{ path: string, purpose: string }>} [addedTests] written because no test noticed a broken file
 * @property {{ models: string[], calls: number, failedCalls: number, tokens: number }} usage
 * @property {string[]} todo things the person still has to do
 * @property {string[]} knownIssues
 * @property {string[]} notes
 * @property {string} howToRun markdown
 * @property {number} finishedAt epoch ms
 */
/** @typedef {ReportInput & InSteps} WholeReportInput */

/**
 * @param {LessonReport} lessons @param {ReviewIssue[]} issues
 * @returns {string[]} lines; none when there is nothing to say
 */
function lessonsSection({ given, builtIn, learned }, issues) {
  const line = (/** @type {LessonName} */ { id, title }) => `- \`${id}\`${title ? ` — ${title}` : ''}`;
  /** @param {LessonName} lesson */
  const broken = ({ id }) => {
    const named = issues.filter((issue) => issue.lesson === id);
    if (named.length === 0) return '';
    const about = named.filter((issue) => issue.confirmed);
    if (about.length === 0) return ' _[the review named it, but the code it talks about was not found]_';
    const open = about.filter((issue) => !issue.resolved);
    if (open.length === 0) return ' _[broken according to the review; fixed and checked again]_';
    if (open.every((issue) => issue.end === 'dismissed')) return ' _[the review named it, but an independent verdict dismissed that]_';
    return ' _[broken according to the review; not fixed]_';
  };
  /** @type {string[]} */
  const parts = [];
  if (builtIn && builtIn.lessons.length > 0) {
    parts.push('', `The template "${builtIn.name}" was built with these lessons:`, '', ...builtIn.lessons.map(line));
  }
  if (given.length > 0) {
    parts.push('', 'The models that specified, wrote and reviewed this project were given these lessons:', '',
      ...given.map((lesson) => line(lesson) + broken(lesson)));
  }
  const { proposed, active } = learned;
  if (proposed.length > 0) {
    const one = proposed.length === 1;
    parts.push('', `AutoForge proposed ${proposed.length} ${one ? 'lesson' : 'lessons'} from this build: ${proposed.map((l) => l.title).join('; ')}. `
      + (active
        ? `${one ? 'It is' : 'They are'} used in later builds from now on, because approval is switched off in the settings. To read or stop ${one ? 'it' : 'them'}: forge lessons`
        : `${one ? 'It is' : 'They are'} used only after you approve ${one ? 'it' : 'them'}: forge lessons`));
  }
  return parts.length === 0 ? [] : ['', '## Lessons from earlier projects', ...parts];
}

/**
 * @param {WholeReportInput} r
 * @returns {string}
 */
export function renderReport(r) {
  const verdict =
    r.status === 'verified'
      ? r.notReviewed
        ? `**${notReviewedLabel(r.reviewGap)}** — every check listed below ran and passed, but ${r.reviewGap ? 'not all of the code was reviewed' : 'nobody has reviewed the code'}: ${r.notReviewed}.`
        : '**Verified** — every check listed below ran and passed.'
      : r.status === 'unverified'
        ? r.pagesNotTried
          ? `**${PAGES_NOT_TRIED_LABEL}** · **Not verified** — every other check listed below ran and passed, but ${r.reason || `its pages were not tried in a browser (${r.pagesNotTried})`}.`
          : r.growth && r.partial && r.reason === r.partial
          ? `**${partialLabel(countsOf(r.growth))}** — every check listed below ran and passed for what is in the project, but ${r.partial}.`
          : r.verify?.ok
          ? r.reason
            ? `**Not verified** — every check passed, but ${r.reason}.`
            : '**Not verified** — every check passed, but the project was not accepted. The reason is under "Notes".'
          : `**Not verified** — at least one check failed or could not run${r.reason ? `, and ${r.reason}` : ''}. Details below.`
        : '**Failed** — the build could not be completed.';
  /** @type {string[]} */
  const out = [
    `# Build report: ${r.title}`,
    '',
    verdict,
    '',
    `- Built: ${new Date(r.finishedAt).toISOString().replace('T', ' ').slice(0, 16)} UTC`,
    `- Mode: ${r.mode === 'blueprint' ? `customised from the tested blueprint \`${r.blueprint}\`` : r.foundation
      ? `written on the tested foundation \`${r.stack}\` (${r.foundation})`
      : `written from scratch (stack \`${r.stack}\`)`}`,
    `- Model calls: ${r.usage.calls} successful${r.usage.failedCalls ? `, ${r.usage.failedCalls} failed and retried elsewhere` : ''}${r.usage.tokens ? `, about ${r.usage.tokens.toLocaleString('en-US')} tokens` : ''}`,
    r.usage.models.length ? `- Models that wrote this project: ${r.usage.models.join(', ')}` : '- Models: none (no model was available or needed)',
    '',
    '## Request',
    '',
    redactSecrets(r.request, { bareValues: true, known: r.secrets })
      .trim()
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n'),
    '',
    '## Checks',
    '',
    checksTable(r.verify),
  ];
  if (r.verify && (r.verify.testsPassed !== null || r.verify.testsFailed !== null)) {
    out.push('', `Tests: ${r.verify.testsPassed ?? 0} passed, ${r.verify.testsFailed ?? 0} failed.`);
  }
  const failed = (r.verify?.checks ?? []).filter((c) => !c.ok && !c.skipped);
  for (const c of failed) out.push('', `### Output of the failing check "${c.name}"`, '', '```', c.output.slice(0, 3000), '```');
  if (r.growth) out.push(...featuresSection(r.growth));
  if (r.todo.length) out.push('', '## What you still need to do', '', ...r.todo.map((t) => `- [ ] ${t}`));
  if (r.knownIssues.length) out.push('', '## Known issues', '', ...r.knownIssues.map((t) => `- ${t}`));
  out.push('', '## How to run', '', r.howToRun);
  if (r.authors) out.push('', '## Who wrote what', '', ...authorsTable(r.authors));
  if (r.files?.length) {
    const bad = r.files.filter((f) => !f.ok);
    out.push('', '## Generation record', '', `${r.files.length} file(s) generated; ${bad.length} did not pass their individual gates.`);
    for (const f of bad) out.push(`- \`${f.path}\`: ${f.problems.slice(0, 2).join('; ').slice(0, 300)}`);
  }
  if (r.units?.length) {
    const badUnits = r.units.filter((u) => !u.ok);
    out.push('', `${r.units.length} unit(s) were tested as they were written; ${badUnits.length} still had failing tests afterwards.`);
    for (const u of badUnits) out.push(`- \`${u.path}\``);
  }
  if (r.repair && (r.repair.rounds > 0 || r.repair.reverted > 0)) {
    out.push('', `Project-level repair: ${r.repair.rounds} round(s), ${r.repair.reverted} undone because they made things worse.`);
  }
  if (r.changedTests?.length) {
    out.push('', '## Tests that were changed', '', 'The model that writes the code cannot decide that a test is wrong. These were written again:', '');
    for (const { file, text, tests = [], decidedBy } of r.changedTests) {
      const which = tests.length > 0 ? ` (${tests.slice(0, 5).map((name) => `"${name}"`).join(', ')})` : '';
      out.push(`- \`${file}\`${which}: ${text.replace(/\s+/g, ' ').slice(0, 400)} _[decided by ${decidedBy ?? 'an independent model'}]_`);
    }
  }
  if (r.addedTests?.length) {
    out.push('', '## Tests that were added', '', 'No test noticed when these files were switched off, so tests were written that do:', '');
    for (const { path: file, purpose } of r.addedTests) out.push(`- \`${file}\` — ${purpose}`);
  }
  if (r.review) {
    out.push('', '## Independent review', '');
    if (r.review.abstained) out.push(`The code was not reviewed: ${r.notReviewed || 'the reviewing model gave no usable answer'}.`);
    else if (r.review.issues.length === 0) out.push(`The reviewing model reported no defects${r.reviewGap?.files ? ' in the files that it has seen' : ''}.`);
    else {
      for (const i of r.review.issues) out.push(`- (${i.severity}) \`${i.file}\` — ${`${i.title}: ${i.detail}`.replace(/\s+/g, ' ')} _[${endOfFinding(i)}]_`);
      if (r.review.verdicts) out.push('', `Independent verdicts about contested findings: ${r.review.verdicts} (at most ${MAX_VERDICTS_PER_BUILD} in a build).`);
    }
  }
  if (r.review && !r.review.abstained && r.review.unseen?.length) {
    out.push('', `These files did not fit into the review or could not be reviewed: ${r.review.unseen.map((file) => `\`${file}\``).join(', ')}.`);
  }
  if (r.lessons) out.push(...lessonsSection(r.lessons, r.review?.issues ?? []));
  if (r.notes.length) out.push('', '## Notes', '', ...r.notes.map((n) => `- ${n}`));
  out.push('');
  return redactSecrets(out.join('\n'), { known: r.secrets }); // the output of a program may contain credentials as well
}

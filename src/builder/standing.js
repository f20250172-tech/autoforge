// @ts-check
/**
 * What a project that is built in steps says about itself: its status, what nobody has reviewed or tried, whether a
 * person still has to decide about its release, and its known issues.
 *
 * It has to be right at every moment and not only when a run ends well. A step that was moved in changes the project at
 * once, and its run can be cancelled, or wait for days, before it writes the report. So the same transaction that stores
 * the step stores this (`growth-store.js`), and the end of a run uses the same functions (`pipeline.js`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from '../core/errors.js';
import { PAGES_NOT_TRIED } from './browser.js';
import { endOfFinding, isBlocking } from './findings.js';
import { readProjectFile, writeProjectFile } from './generate.js';
import { countsOf, findingText, keptOf, mergeReviews, openIn, planOf, whatIsMissing } from './growth.js';
import { scanText } from './js-text.js';
import { WRITTEN_BY_FORGE } from './projects.js';
import { readmeIsOurs } from './readme-guard.js';
import { PAGES_NOT_TRIED_LABEL, notReviewedLabel } from './report.js';

/**
 * @typedef {import('../types.js').ProjectGrowth} Growth
 * @typedef {import('../types.js').ProjectSummary} Summary
 * @typedef {import('../types.js').Project} Project
 * @typedef {import('./steps/index.js').StepRecord} StepRecord
 * @typedef {{ issues: import('../types.js').ReviewIssue[], abstained: boolean, reason: string, unseen: string[] }} Review
 */

export const RELEASE_OPEN = 'nobody has decided yet whether it may be released';

/** What is stored of a check result. @param {import('../types.js').VerifyResult} verify @returns {NonNullable<Summary['verify']>} */
export const shortVerify = ({ ok, testsPassed, testsFailed, checks }) => (
  { ok, testsPassed, testsFailed, checks: checks.map((check) => ({ name: check.name, ok: check.ok, skipped: check.skipped })) });

/**
 * What nobody has looked at.
 * @param {Review} review @param {string[]} written files that a review has to see
 * @param {{ unjudged?: string, notCompared?: string }} [more] other questions that no model has answered
 * @returns {{ notReviewed: string, reviewGap?: { files: number, of: number } }} `reviewGap`: there was a review, but not of everything
 */
export function reviewState(review, written, { unjudged = '', notCompared = '' } = {}) {
  const unseen = review.abstained ? [] : review.unseen.filter((file) => written.includes(file));
  const notReviewed = [
    review.abstained ? review.reason || 'the reviewing model gave no usable answer' : '',
    unseen.length > 0 ? `the reviewing model has not seen ${unseen.slice(0, 5).map((file) => `\`${file}\``).join(', ')}${
      unseen.length > 5 ? ` and ${unseen.length - 5} more` : ''} (${review.reason || 'it gave no usable answer'})` : '',
    unjudged, notCompared,
  ].filter(Boolean).join('; ');
  return { notReviewed, ...(notReviewed && !review.abstained ? { reviewGap: { files: unseen.length, of: written.length } } : {}) };
}

/**
 * The known issues of a project, the most important first.
 * @param {object} about
 * @param {Growth} [about.growth] @param {Review} about.review @param {string} about.status @param {string} about.partial @param {string} about.pagesNotTried
 * @param {Summary['releaseRefused']} [about.releaseRefused] @param {Summary['releaseOpen']} [about.releaseOpen]
 * @param {string} about.notReviewed @param {{ files: number, of: number }} [about.reviewGap]
 * @param {boolean} about.lacksReview false when a person has switched the review off
 * @param {string[]} about.openFindings @param {string[]} about.problems changes that could not be undone
 * @param {Array<{ check: string, title: string }>} about.failures
 * @param {string[]} [about.notInPages] what `notCalledByPages` says; it has no part in the status
 * @returns {string[]}
 */
export function knownIssuesOf({ growth, review, status, partial, pagesNotTried, releaseRefused, releaseOpen, notReviewed, reviewGap, lacksReview, openFindings, problems, failures, notInPages = [] }) {
  const saysReview = `${reviewGap ? 'Not all of the code' : 'The code'} was ${reviewGap ? '' : 'not '}reviewed: ${notReviewed}`;
  return [
    ...(releaseRefused ? [`A person did not approve the release${releaseRefused.comment ? `: ${releaseRefused.comment}` : ''}`] : []),
    ...(releaseOpen ? [`The release is open: ${RELEASE_OPEN}. Its run asks when it goes on, and so does the next step that is kept`] : []),
    ...(pagesNotTried ? [`${PAGES_NOT_TRIED_LABEL}: ${pagesNotTried}`] : []),
    ...((pagesNotTried || releaseOpen) && lacksReview ? [saysReview] : []),
    ...((status === 'verified' || partial) && lacksReview ? [`${notReviewedLabel(reviewGap)}: ${notReviewed}`] : []),
    ...(growth?.features ?? []).filter((f) => f.state !== 'kept').map((f) => `${f.id} ${f.title} is missing: ${f.why ?? ''}`),
    ...(growth?.unmet ?? []).map(({ quote, why }) => `This wish of the request is in no feature: "${quote}" (${why})`),
    ...(growth ? openFindings.map((finding) => `Review (high): ${finding}`) : []),
    ...problems,
    ...failures.slice(0, 8).map((f) => `[${f.check}] ${f.title}`),
    ...review.issues.filter((i) => !(growth && isBlocking(i)) && i.severity !== 'low' && i.confirmed && !i.resolved && i.end !== 'dismissed')
      .map((i) => `Review (${i.severity}) in ${i.file}: ${i.title} (${endOfFinding(i)})`),
    ...notInPages,
  ];
}

/** What stands in front of the path where a module adds a route that changes something. */
const ADDS_ROUTE = /\brouter\s*\.\s*(?:(post|put|patch|delete)\s*\(|admin\s*\(\s*(['"`])(post|put|patch|delete)\2\s*,)\s*$/i;

/** @param {string} source of a module of a feature @returns {{ method: string, pattern: string }[]} its routes other than GET */
function changingRoutes(source) {
  return scanText(source).flatMap(({ type, start, value }) => {
    if (type !== 'string' || !value.startsWith('/')) return [];
    const [, plain, , admin] = ADDS_ROUTE.exec(source.slice(Math.max(0, start - 200), start)) ?? [];
    const method = (plain ?? admin)?.toUpperCase();
    return method ? [{ method, pattern: value }] : [];
  });
}

/** Everything in the pages that can be an address: the texts of the scripts, and the HTML as it is. @param {string} dir public/ @returns {string[]} */
function textsOfPages(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).flatMap((entry) => {
    const read = () => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8');
    if (/\.html?$/i.test(entry.name)) return [read()];
    if (!/\.m?js$/i.test(entry.name)) return [];
    return scanText(read()).filter(({ type }) => type === 'string' || type === 'template').map(({ value }) => value);
  });
}

/**
 * The routes of kept features that no page of the project calls. The tests call them, so every statement holds, and still a
 * person cannot do in a browser what they are for: the page may belong to a feature that is missing. Only told, never a
 * reason against anything, because such a route can be meant for another program.
 *
 * A page calls a route when the path up to its first parameter stands in a page or a script of public/, or when a page has
 * asked for it in the tests. Two routes with one path are not told apart, and a GET is left out: a link or a picture asks too.
 * @param {string} projectDir @param {Growth} growth
 * @param {{ method: string, pattern: string, page?: boolean }[]} answers what the service answered in the tests
 * @returns {{ id: string, text: string }[]} `id` of the feature; empty for a project without a folder public/, which has no pages
 */
export function notCalledByPages(projectDir, growth, answers) {
  const dir = path.join(projectDir, 'public');
  if (!fs.existsSync(dir)) return [];
  const texts = textsOfPages(dir);
  const asked = new Set(answers.filter(({ page }) => page === true).map(({ method, pattern }) => `${method} ${pattern}`));
  const isInText = (/** @type {string} */ pattern) => {
    const [start] = pattern.split(':');
    // "/api/orders" is not called by whoever asks for "/api/orders-old" or "/api/orders/7".
    return texts.some((text) => text.split(start).slice(1).some((rest) => start !== pattern || !/^[\w./-]/.test(rest)));
  };
  return keptOf(growth).flatMap(({ id, title, files }) => {
    const modules = (files?.added ?? []).filter((file) => /^src\/.+\.m?js$/.test(file));
    const names = modules.flatMap((file) => changingRoutes(readProjectFile(projectDir, file) ?? ''))
      .filter(({ method, pattern }) => !asked.has(`${method} ${pattern}`) && !isInText(pattern)).map(({ method, pattern }) => `${method} ${pattern}`);
    if (names.length === 0) return [];
    const [are, them] = names.length === 1 ? ['is', 'it'] : ['are', 'them'];
    return [{ id, text: `${id} ${title}: ${names.join(', ')} ${are} used by the tests only; no page of the project calls ${them} yet, so a person cannot do this in a browser` }];
  });
}

/**
 * A step has just been moved in: every check has passed on exactly this state, and all else is what is known about it.
 * @param {Project} project as it was stored before @param {Growth} growth with the step
 * @param {{ run: string, record: StepRecord, checked?: Summary['verify'], release?: boolean }} step `checked`: what the checks
 *   said; `release`: the run is going to ask a person about the release
 * @returns {{ status: Project['status'], summary: Partial<Summary> }} a build that is not finished keeps its status
 */
export function standingWithStep({ status: before, summary }, growth, { run, record, checked, release = false }) {
  const plan = planOf(growth);
  const review = mergeReviews(growth, [record], /** @type {any} */ (null));
  const written = plan.files.filter(({ kind }) => kind !== 'test' && kind !== 'doc').map((file) => file.path);
  const { notReviewed, reviewGap } = reviewState(review, written, { notCompared: growth.notCompared });
  const openFindings = openIn(growth);
  const incomplete = whatIsMissing(growth);
  const pagesNotTried = record.pagesNotTried || (checked && !checked.ok) ? PAGES_NOT_TRIED : '';
  const nothingWrong = openFindings.length === 0 && record.problems.length === 0;
  const { releaseRefused } = summary;
  const isDue = release && nothingWrong && !pagesNotTried && incomplete === '' && !releaseRefused;
  const releaseOpen = isDue ? { run } : summary.releaseOpen;
  const isDecided = !releaseRefused && !releaseOpen;
  const status = nothingWrong && !pagesNotTried && incomplete === '' && isDecided ? 'verified' : 'unverified';
  const partial = nothingWrong && !pagesNotTried && isDecided && countsOf(growth).kept > 0 ? incomplete : '';
  return {
    status: before === 'building' ? before : status,
    summary: {
      features: keptOf(growth).map((feature) => feature.title), files: plan.files.length, ...(checked ? { verify: checked } : {}),
      // Set in any case: what was true before the step must not stay.
      notReviewed: notReviewed || undefined, reviewGap, pagesNotTried: pagesNotTried || undefined, partial: partial || undefined, releaseOpen,
      knownIssues: knownIssuesOf({
        growth, review, status, partial, pagesNotTried, releaseRefused, releaseOpen, notReviewed, reviewGap, lacksReview: notReviewed !== '', openFindings, problems: record.problems, failures: [],
      }),
    },
  };
}

const NOT_UP_TO_DATE = '> **Not up to date.**';

/**
 * README and report were written before the step came in, and its run may never come to writing them again. Until then they
 * say so themselves. The end of a run and every check write both anew.
 * @param {string} projectDir @param {string} title of the step, with its id
 * @returns {string[]} what could not be marked, and why
 */
export function markOutdated(projectDir, title) {
  /** @type {string[]} */
  const failed = [];
  for (const file of WRITTEN_BY_FORGE.filter((name) => name.endsWith('.md'))) {
    const text = readProjectFile(projectDir, file);
    if (text === null) continue;
    if (file === 'README.md' && !readmeIsOurs(projectDir)) continue; // a person's README is theirs
    const [first, ...rest] = text.split('\n');
    const note = `${NOT_UP_TO_DATE} ${title.replace(/\s+/g, ' ')} was added after this was written, so what stands here about the state of the project is older. A new check writes it anew.`;
    try {
      writeProjectFile(projectDir, file, [first, '', note, ...rest].join('\n'));
    } catch (err) {
      failed.push(`${file} (${errorMessage(err)})`);
    }
  }
  return failed;
}

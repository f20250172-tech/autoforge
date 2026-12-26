// @ts-check
/** Pure mapping from statuses to words. A status is always shown as text; the tone only adds colour. */
import { formatUntil, plural } from './format.js';

/** @typedef {'neutral' | 'info' | 'ok' | 'warn' | 'bad'} Tone */
/** @typedef {{ label: string, tone: Tone }} StatusLabel */

/** @type {Record<string, StatusLabel>} */
const RUN = {
  queued: { label: 'Waiting to start', tone: 'neutral' },
  running: { label: 'Working', tone: 'info' },
  waiting_human: { label: 'Needs you', tone: 'warn' },
  waiting_quota: { label: 'Waiting for models', tone: 'warn' },
  sleeping: { label: 'Waiting', tone: 'neutral' },
  paused: { label: 'Paused', tone: 'neutral' },
  succeeded: { label: 'Done', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};
/** @type {Record<string, StatusLabel>} */
const PROJECT = {
  building: { label: 'Building', tone: 'info' },
  verified: { label: 'Verified', tone: 'ok' },
  unverified: { label: 'Not verified', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
  archived: { label: 'Deleted', tone: 'neutral' },
};
/** @type {Record<string, StatusLabel>} */
const CAPABILITY = {
  active: { label: 'On', tone: 'ok' },
  disabled: { label: 'Off', tone: 'neutral' },
  superseded: { label: 'Older version', tone: 'neutral' },
  failed: { label: 'Failed its checks', tone: 'bad' },
};
/** @type {Record<string, StatusLabel>} */
const BACKLOG = {
  pending: { label: 'In the queue', tone: 'neutral' },
  started: { label: 'Building', tone: 'info' },
  done: { label: 'Done', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};

/** @type {Record<string, StatusLabel>} */
const FEATURE = {
  kept: { label: 'In the project', tone: 'ok' },
  missing: { label: 'Missing', tone: 'warn' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};

/** @param {Record<string, StatusLabel>} table @param {unknown} status @returns {StatusLabel} */
const lookup = (table, status) =>
  typeof status === 'string' && Object.hasOwn(table, status) ? table[status] : { label: String(status ?? 'Unknown'), tone: 'neutral' };

/** @param {unknown} status */
export const runStatus = (status) => lookup(RUN, status);
/** @param {unknown} state of one feature in `summary.growth` */
export const featureState = (state) => lookup(FEATURE, state);

/**
 * How many features are in the project.
 * @param {any} growth `summary.growth`, or the counts in the output of a run
 * @returns {{ kept: number, of: number } | null} null when no features are known
 */
function featureCounts(growth) {
  const features = growth?.features;
  if (Array.isArray(features)) return { kept: features.filter((f) => f?.state === 'kept').length, of: features.length };
  return typeof growth?.kept === 'number' && typeof growth?.of === 'number' ? { kept: growth.kept, of: growth.of } : null;
}

/**
 * How much of a project that is built in steps is there. The builder sets `partial` only when every check passed and
 * nothing but features or wishes is missing; without it nothing is claimed.
 * @param {unknown} status @param {any} [summary] @returns {string} '' when that is not the case
 */
export function inPartLabel(status, summary) {
  const counts = featureCounts(summary?.growth);
  if (status !== 'unverified' || !summary?.partial || !counts) return '';
  return `Verified in part (${counts.kept} of ${plural(counts.of, 'feature')})`;
}

/**
 * Whether all that is left is a person's yes or no to the release. As on the command line; `openIn` of the builder names
 * the serious findings that would be hidden behind this label.
 * @param {unknown} status @param {any} [summary] @returns {boolean}
 */
export const awaitsRelease = (status, summary) => status === 'unverified' && Boolean(summary?.releaseOpen) && !summary.releaseRefused
  && summary.verify?.ok === true && !(Array.isArray(summary.growth?.features) && summary.growth.features.some((/** @type {any} */ f) => f?.open?.length > 0));

/** @param {any} summary @returns {string} how much of the code nobody has reviewed: "not reviewed", "8 of 21 source files not reviewed" */
const unreviewed = ({ reviewGap }) => `${reviewGap?.files > 0 ? `${reviewGap.files} of ${reviewGap.of} source files ` : ''}not reviewed`;

/**
 * @param {unknown} status @param {any} [summary] the project's summary: a project whose checks passed but which no
 *   second model could read, or not all of it, is not called "Verified" without saying so; and one that is only not
 *   verified because there was no browser for its pages does not look like a failed one. A label has room for one of
 *   these; the others are in `projectRemarks`.
 */
export const projectStatus = (status, summary) => (awaitsRelease(status, summary)
  ? { label: 'Checks passed, release not decided', tone: /** @type {const} */ ('warn') }
  : status === 'unverified' && summary?.pagesNotTried
  ? { label: 'Checks passed, pages not tried in a browser', tone: /** @type {const} */ ('warn') }
  : inPartLabel(status, summary)
  ? { label: inPartLabel(status, summary), tone: /** @type {const} */ ('warn') }
  : status === 'verified' && summary?.notReviewed
  ? { label: `Checks passed, ${unreviewed(summary)}`, tone: /** @type {const} */ ('warn') }
  : lookup(PROJECT, status));

/** Whether the label of a project claims that its checks passed. Only then can it hide something. @param {unknown} status @param {any} [summary] */
export const claimsChecks = (status, summary) => status === 'verified'
  || (status === 'unverified' && Boolean(summary?.pagesNotTried || inPartLabel(status, summary) || awaitsRelease(status, summary)));

/**
 * What the label of `projectStatus` leaves out, in a few words each. It stands wherever the label stands.
 * @param {unknown} status @param {any} [summary] @returns {string[]}
 */
export function projectRemarks(status, summary) {
  if (!claimsChecks(status, summary)) return [];
  const byRelease = awaitsRelease(status, summary);
  const byPages = !byRelease && status === 'unverified' && Boolean(summary?.pagesNotTried);
  const counts = featureCounts(summary?.growth);
  const absent = counts ? counts.of - counts.kept : 0;
  const unmet = Array.isArray(summary?.growth?.unmet) ? summary.growth.unmet.length : 0;
  return [
    counts && absent > 0 && (byPages || byRelease || status === 'verified') ? `${absent} of ${plural(counts.of, 'feature')} missing` : '',
    unmet > 0 ? `${plural(unmet, 'wish', 'wishes')} not built` : '',
    summary?.releaseOpen && !byRelease ? 'release not decided' : '',
    summary?.pagesNotTried && !byPages ? 'pages not tried in a browser' : '',
    summary?.notReviewed && status !== 'verified' ? (summary.reviewGap && !(summary.reviewGap.files > 0) ? 'not everything could be judged' : unreviewed(summary)) : '',
  ].filter(Boolean);
}

/** @param {unknown} status */
export const capabilityStatus = (status) => lookup(CAPABILITY, status);
/** @param {unknown} status */
export const backlogStatus = (status) => lookup(BACKLOG, status);

export const RUN_FILTERS = Object.freeze([
  { id: 'all', label: 'All', statuses: [] },
  { id: 'active', label: 'In progress', statuses: ['queued', 'running', 'waiting_quota', 'sleeping', 'paused'] },
  { id: 'needs-you', label: 'Needs you', statuses: ['waiting_human'] },
  { id: 'done', label: 'Done', statuses: ['succeeded'] },
  { id: 'failed', label: 'Failed', statuses: ['failed', 'cancelled'] },
]);

/** @param {unknown} status */
export const isFinished = (status) => status === 'succeeded' || status === 'failed' || status === 'cancelled';

/** @param {unknown} kind @returns {string} */
export function runKind(kind) {
  /** @type {Record<string, string>} */
  const names = { build: 'Build', research: 'Research', workflow: 'Workflow' };
  return typeof kind === 'string' && Object.hasOwn(names, kind) ? names[kind] : String(kind ?? 'Run');
}

/**
 * What AutoForge is doing, in one headline.
 * @param {any} status the answer of GET /api/status
 * @param {number} [now]
 * @returns {{ state: 'setup' | 'stopped' | 'needs-you' | 'working' | 'waiting-models' | 'outside-hours' | 'idle', label: string, detail: string, tone: Tone }}
 */
export function overallStatus(status, now = Date.now()) {
  const s = status?.scheduler ?? {};
  const active = s.activeRuns ?? 0;
  const queued = s.queuedRuns ?? 0;
  const pending = status?.counts?.humanPending ?? s.waitingHuman ?? 0;
  const alsoWorking = active > 0 ? ` Meanwhile it is working on ${plural(active, 'other run')}.` : '';
  if (pending > 0) {
    return {
      state: 'needs-you', label: 'Needs you', tone: 'warn',
      detail: `${plural(pending, 'question is', 'questions are')} waiting for your answer.${alsoWorking}`,
    };
  }
  if (active > 0) {
    return { state: 'working', label: 'Working', tone: 'info', detail: `${plural(active, 'run')} in progress${queued > 0 ? `, ${queued} waiting to start` : ''}.` };
  }
  if (status?.llm && status.llm.configured === false) {
    return { state: 'setup', label: 'Setup needed', tone: 'warn', detail: 'Connect a model provider so that AutoForge can start building.' };
  }
  if (s.running === false) {
    return { state: 'stopped', label: 'Not processing work', tone: 'bad', detail: 'The scheduler is stopped, so nothing new will start. Restart AutoForge with "forge start".' };
  }
  if ((s.waitingQuota ?? 0) > 0) {
    const times = Object.values(status?.llm?.nextAvailableAt ?? {}).filter((t) => typeof t === 'number' && t > now);
    const until = times.length > 0 ? ` until ${formatUntil(Math.min(...times), now)}` : '';
    return {
      state: 'waiting-models', label: `Waiting for models${until}`, tone: 'warn',
      detail: 'The free limits are used up for the moment. Work continues by itself when they reset.',
    };
  }
  if (s.withinWindow === false) {
    const until = s.nextWindowStart ? ` until ${formatUntil(s.nextWindowStart, now)}` : '';
    return {
      state: 'outside-hours', label: `Outside production hours${until}`, tone: 'neutral',
      detail: queued + (s.pendingBacklog ?? 0) > 0 ? `${plural(queued + (s.pendingBacklog ?? 0), 'item')} will start then.` : 'New work waits until then, unless you choose to start it right away.',
    };
  }
  if (queued > 0) return { state: 'working', label: 'Starting', tone: 'info', detail: `${plural(queued, 'run')} about to start.` };
  return { state: 'idle', label: 'Ready', tone: 'ok', detail: 'Nothing is running. Tell AutoForge what to build next.' };
}

const SCRATCH_PHASES = [
  ['intake', 'Understand the request'], ['specify', 'Write the specification'], ['plan', 'Plan the files'],
  ['implement', 'Write the code'], ['verify', 'Run every check'], ['repair', 'Repair what failed'],
  ['review', 'Independent review'], ['package', 'Write the report'],
];
/** A build in steps goes through its features one after the other; all that is done for one of them is one phase. */
const STEPS_PHASES = [
  ['intake', 'Understand the request'], ['specify', 'Write the specification'], ['plan', 'Lay the foundation'],
  ['features', 'Build the features'], ['package', 'Write the report'],
];
const IN_A_FEATURE = ['generate', 'step', 'implement', 'verify', 'repair', 'review'];
const BLUEPRINT_PHASES = [
  ['intake', 'Understand the request'], ['copy', 'Copy the tested blueprint'], ['customise', 'Adapt it to your request'],
  ['verify', 'Run every check'], ['package', 'Write the report'],
];

/**
 * Which feature a build in steps is working on.
 * @param {any} run @param {any} growth `summary.growth` of its project, which is stored again after every feature
 * @returns {{ n: number, of: number, title: string } | null} null when that is not known
 */
function currentFeature(run, growth) {
  const features = Array.isArray(growth?.features) ? growth.features : [];
  // Not every message names the feature. Those that were not tried yet have no attempts; the first of them is next.
  const named = /^(F\d+)\b/.exec(run.progress?.detail ?? '')?.[1];
  const i = features.findIndex((/** @type {any} */ f) => (named ? f?.id === named : f?.state === 'missing' && !(f.attempts > 0)));
  return i < 0 ? null : { n: i + 1, of: features.length, title: String(features[i].title ?? '') };
}

/**
 * The phases of a build with their state, derived from the run's current phase.
 * @param {any} run @param {Array<{ key: string }>} [steps] @param {any} [growth] `summary.growth` of its project
 * @returns {Array<{ id: string, label: string, state: 'done' | 'current' | 'stopped' | 'todo' }>} empty for runs without known phases
 */
export function buildPhases(run, steps = [], growth = undefined) {
  // A single step and a check of a finished project do not go through the phases of a whole build.
  if (run?.kind !== 'build' || run?.input?.kind === 'workflow' || run?.input?.step || run?.input?.check || run?.input?.strike) return [];
  const phase = run.progress?.phase ?? '';
  const keys = new Set(steps.map((s) => s.key));
  const isBlueprint = run.output?.mode === 'blueprint' || phase === 'copy' || phase === 'customise' || keys.has('copy') || keys.has('config');
  const wantsBlueprint = run.input?.mode === 'blueprint' || Boolean(run.input?.blueprint);
  const inSteps = !isBlueprint && (Boolean(growth) || phase === 'generate' || phase === 'step');
  const repaired = phase === 'repair' || [...keys].some((k) => k.startsWith('repair:'));
  const phases = (inSteps ? STEPS_PHASES : isBlueprint || (wantsBlueprint && !keys.has('spec')) ? BLUEPRINT_PHASES : SCRATCH_PHASES).filter(([id]) => id !== 'repair' || repaired);
  const finished = run.status === 'succeeded';
  const now = inSteps && IN_A_FEATURE.includes(phase) ? 'features' : phase;
  const index = phase === 'done' ? phases.length : phases.findIndex(([id]) => id === now);
  return phases.map(([id, label], i) => {
    if (finished || i < index) return { id, label, state: 'done' };
    if (i !== index) return { id, label, state: 'todo' };
    const feature = id === 'features' ? currentFeature(run, growth) : null;
    return {
      id, label: feature ? `${label}: ${feature.n} of ${feature.of}, ${feature.title}` : label,
      state: run.status === 'failed' || run.status === 'cancelled' ? 'stopped' : 'current',
    };
  });
}

/** @param {string} phase a `run.progress.phase` @returns {string} */
export function phaseLabel(phase) {
  if (phase === 'done') return 'Finished';
  if (phase === 'generate' || phase === 'step') return 'Build a feature';
  const known = [...SCRATCH_PHASES, ...BLUEPRINT_PHASES].find(([id]) => id === phase);
  return known ? known[1] : phase ? phase[0].toUpperCase() + phase.slice(1) : '';
}

/**
 * What to say next to a model in the list of routes, or '' when it is used as usual.
 * @param {any} status answer of GET /api/status @param {string} provider @param {string} model
 */
export function goneText(status, provider, model) {
  const routes = Array.isArray(status?.llm?.routes) ? status.llm.routes : [];
  const mine = routes.filter((/** @type {any} */ r) => r.provider === provider && r.model === model);
  // The server says in words why a model is not used right now (it rests, is not installed, is asked once more).
  const noted = mine.find((/** @type {any} */ r) => typeof r.note?.text === 'string' && r.note.text !== '');
  const route = noted ?? mine.find((/** @type {any} */ r) => r.modelGone === true);
  if (!route) return '';
  const words = route.lastError ? ` (${route.lastError})` : '';
  if (noted) return `Not used right now: ${noted.note.text}. "Test" on the provider asks it again now.${words}`;
  return `The provider answered that it does not offer this model. "Test" on the provider asks it again now.${words}`;
}

// @ts-check
/**
 * Roadmaps: small programs that AutoForge builds one after the other for itself (`roadmaps/<name>/`, decision R7).
 *
 * The items are ordinary items of the backlog, so the scheduler works through them like through everything else. What
 * is different is when one is done: when its tool is installed and in use, whatever its run says. `changeOf` holds that
 * rule; the scheduler writes its result down, and the status here works it out in the same way, so that it is right
 * also between two ticks and without a scheduler.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readKit } from '../builder/kits.js';
import { ConflictError, NotFoundError, ValidationError, errorMessage } from '../core/errors.js';
import { assertValid } from '../core/schema-validate.js';
import { TERMINAL_RUN_STATUSES } from '../core/schema.js';

/** @typedef {import('../types.js').BacklogItem} BacklogItem */
/** @typedef {import('../types.js').BuildInput} BuildInput */
/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').Roadmap} Roadmap */
/** @typedef {import('../types.js').RoadmapStatus} RoadmapStatus */
/** @typedef {import('../types.js').Run} Run */
/** @typedef {import('../types.js').Services} Services */
/** @typedef {RoadmapStatus['items'][number]} ItemStatus */
/** @typedef {Partial<Pick<BacklogItem, 'status' | 'note'>> & { attempts?: number, notBefore?: number | null }} Change */

const HOUR_MS = 3600_000;
/** The pause between two attempts when the roadmap itself cannot be read (decision R7). */
const DEFAULT_RETRY_MS = 12 * HOUR_MS;
const MAX_REASON_CHARS = 240;
/** @type {readonly string[]} */
const TERMINAL = TERMINAL_RUN_STATUSES;

const SLUG = '^[a-z0-9]+(-[a-z0-9]+)*$';
/** @type {JsonSchema} */
const ROADMAP_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', pattern: SLUG },
    title: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    maxAttempts: { type: 'integer', minimum: 1 },
    retryAfterHours: { type: 'number', minimum: 0 },
    items: { type: 'array', minItems: 1, items: { type: 'string', pattern: SLUG } },
  },
  required: ['name', 'title', 'maxAttempts', 'retryAfterHours', 'items'],
  additionalProperties: false,
};

/* ───────────── the files ───────────── */

/** @param {string} root @returns {string[]} */
function roadmapNames(root) {
  const dir = path.join(root, 'roadmaps');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => fs.existsSync(path.join(dir, name, 'roadmap.json'))).sort();
}

/** @param {string} root @param {string} name @returns {Roadmap} */
function readRoadmap(root, name) {
  // Compared with what is there and never made part of a path before that: the name may come from a request.
  if (!roadmapNames(root).includes(name)) throw new NotFoundError(`roadmap "${name.slice(0, 60)}"`);
  const file = path.join(root, 'roadmaps', name, 'roadmap.json');
  /** @type {Roadmap} */
  let roadmap;
  try {
    roadmap = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ValidationError(`${file} cannot be read: ${errorMessage(err)}`);
  }
  assertValid(ROADMAP_SCHEMA, roadmap, file);
  if (roadmap.name !== name) {
    throw new ValidationError(`${file} has the name "${roadmap.name}", but its folder is "${name}".`);
  }
  if (new Set(roadmap.items).size !== roadmap.items.length) throw new ValidationError(`${file} lists an item twice.`);
  return roadmap;
}

/**
 * What an item is in the backlog.
 * @param {string} root @param {Roadmap} roadmap @param {string} key
 * @returns {{ title: string, input: BuildInput & { name: string, kit: string, kitVersion: string } }} `name` is the
 *   capability that the item stands for
 */
function readItem(root, { name, items }, key) {
  if (!items.includes(key)) throw new NotFoundError(`item "${key.slice(0, 60)}" of the roadmap "${name}"`);
  const { manifest } = readKit(root, name, key).item;
  const title = manifest.title || manifest.name;
  return {
    title,
    input: {
      kind: 'capability', kit: `${name}/${key}`, kitVersion: manifest.version, name: manifest.name,
      request: `${title}: ${manifest.description}`, research: 'off',
    },
  };
}

/** @param {Services} services @returns {Roadmap[]} */
export function listRoadmaps({ paths }) {
  return roadmapNames(paths.root).map((name) => readRoadmap(paths.root, name));
}

/**
 * Whether the tool of an item is in use, and not one of an older version of its kit.
 * @param {Pick<Services, 'backlog'>['backlog']} backlog @param {BuildInput} input of the item
 */
export const isDone = (backlog, { name = '', kit, kitVersion }) =>
  backlog.isInstalled(name, kit && kitVersion ? { kit, version: kitVersion } : undefined);

/**
 * How long an item rests between two attempts. A roadmap that is gone or broken must not stop the scheduler.
 * @param {string | undefined} root undefined when nobody has said where the roadmaps are
 * @param {string} name @returns {number}
 */
export function retryAfterMs(root, name) {
  if (root === undefined) return DEFAULT_RETRY_MS;
  try {
    return readRoadmap(root, name).retryAfterHours * HOUR_MS;
  } catch {
    return DEFAULT_RETRY_MS;
  }
}

/** @param {Services} services @param {string} name @param {string} key @returns {BuildInput} */
export const buildInputOf = ({ paths }, name, key) => readItem(paths.root, readRoadmap(paths.root, name), key).input;

/* ───────────── what has become of an item ───────────── */

/** @param {string} text @returns {string} its first sentence, on one line */
function firstSentence(text) {
  const line = text.trim().split('\n', 1)[0].trim();
  const sentence = /^.+?[.!?](?=\s+\p{Lu})/u.exec(line)?.[0] ?? line;
  const short = sentence.length <= MAX_REASON_CHARS
    ? sentence
    : `${sentence.slice(0, MAX_REASON_CHARS - 1).trimEnd()}…`;
  return /[.!?…]$/.test(short) ? short : `${short}.`;
}

/**
 * Why a build that came to its end has brought no tool: the first thing that is open.
 * @param {Run | undefined} run @returns {string} one sentence
 */
export function reasonOf(run) {
  if (!run) return 'The run of its build no longer exists.';
  if (run.status === 'failed') return firstSentence(run.error?.message || 'The build failed without a message.');
  /** @type {Partial<import('../types.js').BuildOutput>} */
  const { verify, notReviewed, releaseRefused, capability } = run.output ?? {};
  if (releaseRefused) return 'You did not approve the release.';
  if (verify?.failures?.length) return firstSentence(`A check did not pass: ${verify.failures[0].title}`);
  if (capability?.why) return firstSentence(capability.why);
  if (notReviewed) return firstSentence(`No second model has checked the code: ${notReviewed}`);
  return 'The build ended, but the tool was not installed. The report of the project says why.';
}

/**
 * What has changed for an item since it was written down.
 * @param {BacklogItem} item of a roadmap
 * @param {{ run: Run | undefined, installed: boolean, retryAfterMs: number, now: number }} about
 * @returns {Change | null} null when nothing has changed
 */
export function changeOf(item, { run, installed, retryAfterMs: pause, now }) {
  if (installed) return item.status === 'done' ? null : { status: 'done', note: '', notBefore: null };
  const isLive = run !== undefined && !TERMINAL.includes(run.status);
  // A person can try an ended run again; the item then follows it, whatever has become of the item meanwhile.
  if (item.status !== 'started') return isLive ? { status: 'started', note: '', notBefore: null } : null;
  if (isLive) return null;
  if (run?.status === 'cancelled') return { status: 'skipped', note: 'A person cancelled its build.' };
  const note = reasonOf(run);
  const { attempts = 1, maxAttempts = 1 } = item.roadmap ?? {};
  if (attempts >= maxAttempts) return { status: 'failed', note };
  return { status: 'pending', note, notBefore: (run?.finishedAt ?? now) + pause };
}

/** @type {Record<BacklogItem['status'], ItemStatus['state']>} */
const STATES = { pending: 'waiting', started: 'building', failed: 'given up', skipped: 'skipped', done: 'not started' };

/** @param {BacklogItem | undefined} item @param {boolean} isInUse an older version of its tool @param {string} version */
function whyMissing(item, isInUse, version) {
  if (isInUse) return `An older version of the tool is in use. Its kit is better now: version ${version} can be built.`;
  return item ? 'It was installed before and is not in use any more.' : '';
}

/**
 * Every item as it is now, with its place in the backlog if it has one.
 * @param {Services} services @param {Roadmap} roadmap
 * @returns {Array<{ item: BacklogItem | undefined, status: ItemStatus }>}
 */
function lookAt(services, roadmap) {
  const { engine, clock, paths } = services;
  const backlog = services.backlog;
  const queued = backlog.list().filter((item) => item.roadmap?.name === roadmap.name);
  const about = { retryAfterMs: roadmap.retryAfterHours * HOUR_MS, now: clock.now() };
  return roadmap.items.map((key) => {
    const { title, input } = readItem(paths.root, roadmap, key);
    const installed = isDone(backlog, input);
    const item = queued.find((candidate) => candidate.roadmap?.key === key);
    const run = item?.runId ? engine.findRun(item.runId) : undefined;
    const { attempts = 0, maxAttempts = roadmap.maxAttempts, notBefore = null } = item?.roadmap ?? {};
    const { status = undefined, note = '' } = item ?? {};
    const now = { status, note, notBefore, ...(item && changeOf(item, { ...about, run, installed })) };
    const state = installed ? 'installed' : now.status ? STATES[now.status] : 'not started';
    return {
      item,
      status: {
        // What is not started begins anew: the attempts were those of an older version of the kit.
        key, title, state, attempts: state === 'not started' ? 0 : attempts, maxAttempts,
        notBefore: state === 'waiting' ? now.notBefore : null,
        runId: item?.runId ?? null,
        projectId: run?.projectId ?? null,
        why: state === 'not started' ? whyMissing(item, backlog.isInstalled(input.name), input.kitVersion) : now.note,
      },
    };
  });
}

/** @param {Services} services @param {string} name @returns {RoadmapStatus} */
export function roadmapStatus(services, name) {
  const roadmap = readRoadmap(services.paths.root, name);
  const items = lookAt(services, roadmap).map(({ status }) => status);
  const installed = items.filter(({ state }) => state === 'installed').length;
  return { name, title: roadmap.title, installed, total: items.length, items };
}

/* ───────────── what a person can do ───────────── */

/**
 * Put an item into the queue, or back into it. Title and input are taken anew: a new version of AutoForge may bring a
 * better description.
 * @param {Services} services @param {Roadmap} roadmap @param {string} key @param {BacklogItem | undefined} item
 * @param {Change} [change] @returns {BacklogItem}
 */
function enqueue(services, roadmap, key, item, change = {}) {
  const { title, input } = readItem(services.paths.root, roadmap, key);
  const { name, maxAttempts } = roadmap;
  return item
    ? services.backlog.update(item.id, { title, input, status: 'pending', note: '', ...change })
    : services.backlog.add({ title, input, roadmap: { name, key, maxAttempts } });
}

/**
 * Put everything that is missing into the backlog. What is built, waits or was given up stays as it is, so this may be
 * repeated at any time.
 * @param {Services} services @param {string} name @returns {RoadmapStatus}
 */
export function startRoadmap(services, name) {
  const roadmap = readRoadmap(services.paths.root, name);
  services.db.tx(() => {
    for (const { item, status: { key, state, attempts, maxAttempts } } of lookAt(services, roadmap)) {
      if (state === 'not started') enqueue(services, roadmap, key, item, { attempts: 0, notBefore: null });
      else if (state === 'skipped' && attempts < maxAttempts) enqueue(services, roadmap, key, item);
    }
  });
  return roadmapStatus(services, name);
}

/**
 * Take out what waits. A build that is going goes on.
 * @param {Services} services @param {string} name @returns {RoadmapStatus}
 */
export function stopRoadmap(services, name) {
  const roadmap = readRoadmap(services.paths.root, name);
  services.db.tx(() => {
    for (const { item, status: { state, notBefore } } of lookAt(services, roadmap)) {
      if (!item || state !== 'waiting') continue;
      services.backlog.update(item.id, { status: 'skipped', note: 'A person stopped the roadmap.', notBefore });
    }
  });
  return roadmapStatus(services, name);
}

/**
 * Put one item that a person asks for into the queue.
 * @param {Services} services @param {Roadmap} roadmap @param {string} key @param {Change} [change]
 */
function enqueueAgain(services, roadmap, key, change) {
  const { title } = readItem(services.paths.root, roadmap, key); // says so when there is no such item
  const { item, status } = lookAt(services, roadmap)[roadmap.items.indexOf(key)];
  if (status.state === 'installed') throw new ConflictError(`"${title}" is installed already.`);
  if (status.state === 'building') {
    throw new ConflictError(`"${title}" is being built right now.`, { runId: status.runId });
  }
  const anew = status.state === 'not started' ? { attempts: 0, notBefore: null } : {};
  return enqueue(services, roadmap, key, item, { ...anew, ...change });
}

/**
 * Try an item again as if it had never been tried.
 * @param {Services} services @param {string} name @param {string} key @returns {RoadmapStatus}
 */
export function retryItem(services, name, key) {
  const roadmap = readRoadmap(services.paths.root, name);
  services.db.tx(() => enqueueAgain(services, roadmap, key, { attempts: 0, notBefore: null }));
  return roadmapStatus(services, name);
}

/**
 * Start one item at once, also outside the production hours. It counts as an attempt.
 * @param {Services} services @param {string} name @param {string} key @returns {Run}
 */
export function buildItem(services, name, key) {
  const roadmap = readRoadmap(services.paths.root, name);
  return services.db.tx(() => {
    const { id } = enqueueAgain(services, roadmap, key);
    return /** @type {Run} */ (services.backlog.begin(id, ({ kind, title, input }) =>
      services.engine.createRun({ kind, title, input, backlogId: id, trigger: 'cli', ignoreWindow: true })));
  });
}

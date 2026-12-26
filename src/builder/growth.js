// @ts-check
/**
 * What a project that is built in steps consists of: which features are in it, which are missing and why, what was
 * tried, and the tests that are locked. Everything here is a small function without side effects; `pipeline.js` stores
 * the result in the database, always by one change to what is stored there now (`growth-store.js`). The copy in `forge.spec.json` is only for people: code of the project can write into its
 * own folder, and it must not decide its own result.
 */
import { ConfigError, ForgeError } from '../core/errors.js';
import { validate } from '../core/schema-validate.js';
import { isBlocking } from './findings.js';
import { LIMITS } from './steps/limits.js';

/**
 * @typedef {import('../types.js').ProjectGrowth} Growth
 * @typedef {import('../types.js').GrowthFeature} GrowthFeature
 * @typedef {import('../types.js').PendingStep} PendingStep
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {import('../types.js').SpecFeature} SpecFeature
 * @typedef {import('../types.js').JsonSchema} JsonSchema
 * @typedef {import('./steps/index.js').StepRecord} StepRecord
 * @typedef {import('./steps/index.js').KeptFeature} KeptFeature
 * @typedef {import('./steps/index.js').StepFeature} StepFeature
 * @typedef {Awaited<ReturnType<typeof import('./review.js').reviewProject>>} Review
 */

/** Steps that were not kept: the oldest go first. */
export const MAX_TRIED = 20;
export const BUILT_IN_ONE_PIECE = 'This project was built in one piece. Steps work on projects that were built in steps.';
const NOT_YET = 'it is not built yet';

/* ─────────────────────────── the specification ─────────────────────────── */

/** @param {string[]} words @returns {string} "a", "a and b", "a, b and c" */
const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** One line, without the number that a model likes to write in front: AutoForge gives the numbers. @param {string} text */
export const cleanStatement = (text) => text.replace(/\s+/g, ' ').trim().replace(/^F\d+\.\d+[:.)]?\s+/, '');

/**
 * Features as steps need them. What does not fit is corrected here and logged; no model is asked again for it.
 * @param {SpecFeature[]} features in build order
 * @param {(message: string) => void} log
 * @returns {SpecFeature[]}
 */
export function featuresForSteps(features, log) {
  /** @type {Set<string>} */
  const earlier = new Set();
  let highest = Math.max(0, ...features.map(({ id }) => Number(id.slice(1))));
  return features.map((feature) => {
    let { id } = feature;
    if (earlier.has(id)) {
      id = `F${++highest}`;
      log(`two features were called ${feature.id}; "${feature.title}" is now ${id}`);
    }
    const acceptance = feature.acceptance.slice(0, LIMITS.statements).map(cleanStatement);
    if (feature.acceptance.length > acceptance.length) {
      log(`${id} ${feature.title}: only the first ${LIMITS.statements} of ${feature.acceptance.length} statements are kept`);
    }
    // Only earlier ones: what is needed must be there first. That also ends every circle.
    const given = [...new Set(feature.needs ?? [])];
    const needs = given.filter((other) => earlier.has(other));
    if (needs.length < given.length) {
      log(`${id} ${feature.title}: "needs" names ${listed(given.filter((other) => !needs.includes(other)))}, which is no earlier feature; left out`);
    }
    earlier.add(id);
    return { ...feature, id, acceptance, needs };
  });
}

/** @param {{ id: string, title: string, description: string, statements: Array<{ text: string }>, needs?: string[] }} feature @returns {StepFeature} */
export function stepFeature({ id, title, description, statements, needs }) {
  return { id, title, description, statements: statements.map(({ text }) => text), ...(needs?.length ? { needs } : {}) };
}

/** As the specification names it. @param {StepFeature} feature @returns {SpecFeature} */
export function specFeature({ id, title, description, statements, needs = [] }) {
  return { id, title, description, acceptance: statements, needs };
}

/* ─────────────────────────── growing ─────────────────────────── */

/** @param {string} id @param {string[]} statements @returns {GrowthFeature['statements']} */
const untested = (id, statements) => statements.map((text, i) => ({ id: `${id}.${i + 1}`, text, test: null }));

/**
 * @param {Spec} spec @param {{ unmet: Growth['unmet'], why: string, uncompared?: string[] }} [coverage] see `specCoverage`
 * @returns {Growth} nothing is built yet
 */
export function startGrowth(spec, { unmet, why, uncompared = [] } = { unmet: [], why: '' }) {
  return {
    features: spec.features.map(({ id, title, description, acceptance, needs = [] }) => ({
      id, title, description, statements: untested(id, acceptance), needs, state: 'missing', attempts: 0, why: NOT_YET,
    })),
    tried: [], suggestions: [], unmet, ...(uncompared.length > 0 ? { uncompared } : {}), ...(why ? { notCompared: why } : {}), locks: {},
  };
}

/**
 * A step that is in the project. A feature that nobody had asked for before comes last.
 * @param {Growth} growth @param {StepRecord} record @param {{ needs?: string[], wish?: string, run?: string }} [more]
 * @returns {Growth}
 */
export function keepStep(growth, record, more = {}) {
  const before = growth.features.find(({ id }) => id === record.id);
  const review = /** @type {Review | undefined} */ (record.review);
  const open = (review?.issues ?? []).filter(isBlocking).map(findingText);
  const code = record.wrote.map((file) => file.path).filter(isReviewed);
  const files = !review || review.abstained ? code : code.filter((file) => review.unseen.includes(file));
  /** @type {GrowthFeature} */
  const kept = {
    id: record.id, number: record.number, title: record.title, description: record.description, statements: record.statements,
    needs: more.needs ?? before?.needs ?? [], state: 'kept', attempts: (before?.attempts ?? 0) + record.attempts,
    files: record.files, wrote: record.wrote,
    ...(more.wish ? { wish: more.wish } : {}),
    ...(more.run ? { run: more.run } : {}),
    ...(open.length > 0 ? { open } : {}),
    ...(files.length > 0 ? { notReviewed: { files, why: review?.reason || 'nobody has reviewed it' } } : {}),
  };
  return {
    ...growth,
    features: before ? growth.features.map((feature) => (feature === before ? kept : feature)) : [...growth.features, kept],
    locks: { ...growth.locks, ...record.locks },
  };
}

/** A feature of a build whose attempts all failed. @param {Growth} growth @param {StepRecord} record @returns {Growth} */
export function missStep(growth, record) {
  return change(growth, record.id, { state: 'missing', attempts: record.attempts, why: record.why || 'no attempt passed every check' });
}

/** @param {Growth} growth @param {string} id @param {string} why @returns {Growth} */
export function skipFeature(growth, id, why) {
  return change(growth, id, { state: 'skipped', why });
}

/** @param {Growth} growth @param {string} id @param {Partial<GrowthFeature>} patch @returns {Growth} */
function change(growth, id, patch) {
  return { ...growth, features: growth.features.map((feature) => (feature.id === id ? { ...feature, ...patch } : feature)) };
}

/**
 * @param {Growth} growth @param {Pick<GrowthFeature, 'needs'>} feature
 * @returns {string} why it cannot be built now; '' when everything that it needs is in the project
 */
export function blockedBy(growth, { needs = [] }) {
  const absent = needs.filter((id) => growth.features.find((feature) => feature.id === id)?.state !== 'kept');
  return absent.length === 0 ? '' : `it needs ${listed(absent)}, which ${absent.length === 1 ? 'is' : 'are'} missing`;
}

/**
 * Remember a step that was not kept.
 * @param {Growth} growth @param {StepRecord} record @param {{ at: number, wish: string, run?: string }} about
 * @returns {Growth} unchanged when this run has stored it already
 */
export function rememberTried(growth, record, { at, wish, run }) {
  if (run && growth.tried.some((one) => one.run === run && one.title === record.title)) return growth;
  // Each project has one folder for the last attempt that failed, so that of the attempts before is gone.
  const older = growth.tried.map(({ lastFailedDir: _gone, ...rest }) => rest);
  return {
    ...growth,
    tried: [...older, {
      at, wish, title: record.title, statements: record.statements.map(({ text }) => text), why: record.why || 'no attempt passed every check',
      ...(record.lastFailedDir ? { lastFailedDir: record.lastFailedDir } : {}), ...(run ? { run } : {}),
    }].slice(-MAX_TRIED),
  };
}

/** For comparing titles and wishes. @param {string} text */
const flat = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();

const STRIKE_IT = '; if that covers it, take it off the list';

/** A step was started for this wish and is kept, but nobody can say that it is all of it. @param {string} why @param {string} title with its id */
const withKept = (why, title) => `${why.replace(STRIKE_IT, '').replace(/([^.!?])$/, '$1.')} A step for it was kept: ${title}${STRIKE_IT}`.trim();

/**
 * A wish of a person is in the project now: what it was about is no longer suggested. A missing wish of the request goes
 * away only when the step was started for it and is that wish beyond doubt. One that is merely mentioned stays ("leave
 * WhatsApp out" mentions it too), and so does one that was cut or corrected on the way.
 * @param {Growth} growth @param {string} wish @param {Growth['suggestions']} rest what the wish was too large for
 * @param {string} [quote] the entry of `unmet` that the step was started for and fulfils
 * @param {{ quote?: string, title: string }} [stays] the entry that it was started for and that stays; `title` of the step, with its id
 * @returns {Growth}
 */
export function fulfilWish(growth, wish, rest, quote, stays) {
  const done = flat(wish);
  const suggestions = [...growth.suggestions.filter(({ title }) => !done.includes(flat(title))), ...rest];
  return {
    ...growth,
    suggestions: suggestions.filter(({ title }, i) => suggestions.findIndex((other) => flat(other.title) === flat(title)) === i),
    unmet: growth.unmet.filter((entry) => entry.quote !== quote).map((entry) => (stays && entry.quote === stays.quote ? { ...entry, why: withKept(entry.why, stays.title) } : entry)),
  };
}

/* ─────────────────────────── moving a step in ─────────────────────────── */

/** @param {Growth} growth @returns {number} goes up with every change of what is in the project */
export const versionOf = ({ version = 0 }) => version;

/**
 * What is about to be moved into the project. It is stored before the first file is moved, so that whoever comes next
 * can finish or undo it.
 * @param {Growth} growth @param {PendingStep} pending @returns {Growth}
 */
export function announceStep(growth, pending) {
  return { ...growth, pending };
}

/** Nothing of it is in the project, and nothing has to be told. @param {Growth} growth @returns {Growth} */
export function withdrawStep({ pending: _none, ...growth }) {
  return growth;
}

/**
 * A step is in the project: the feature with its locked tests, and what the wish behind it was about.
 * @param {Growth} growth
 * @param {{ run: string, record: StepRecord, wish?: string, quote?: string, stays?: string, later?: Growth['suggestions'] }} step
 * @returns {Growth} unchanged when this run has stored it already
 */
export function settleStep(growth, { run, record, wish = '', quote, stays, later = [] }) {
  const there = growth.features.find(({ id }) => id === record.id);
  if (there?.state === 'kept' && there.number === record.number && growth.versionBy === run) return growth;
  const kept = keepStep(withdrawStep(growth), record, { wish, run });
  return { ...(wish ? fulfilWish(kept, wish, later, quote, { quote: stays, title: `${record.id} ${record.title}` }) : kept), version: versionOf(growth) + 1, versionBy: run };
}

/**
 * A step that was interrupted while it was moved in, and that had to be taken out again. The version goes up without a
 * run it belongs to, so the interrupted run does not go on as if its step were there.
 * @param {Growth} growth @param {PendingStep} pending @param {{ at: number, why: string }} about @returns {Growth}
 */
export function dropStep(growth, { record, wish }, { at, why }) {
  const { versionBy: _nobody, ...rest } = rememberTried(withdrawStep(growth), { ...record, state: 'not kept', why, lastFailedDir: undefined }, { at, wish: wish || record.title });
  return { ...rest, version: versionOf(growth) + 1 };
}

/* ─────────────────────────── what must not be shown ─────────────────────────── */

/** @param {Growth} growth @returns {string[]} everything in it that a person or a model wrote */
export function textsOf(growth) {
  /** @type {string[]} */
  const texts = [];
  mapTexts(growth, (text) => { texts.push(text); return text; });
  return texts;
}

/** @param {Growth} growth @param {(text: string) => string} change @returns {Growth} every such text changed; paths and digests stay */
export function mapTexts(growth, change) {
  const all = (/** @type {string[]} */ texts) => texts.map(change);
  return {
    ...growth,
    features: growth.features.map((feature) => ({
      ...feature, title: change(feature.title), description: change(feature.description),
      statements: feature.statements.map((statement) => ({ ...statement, text: change(statement.text) })),
      ...(feature.why === undefined ? {} : { why: change(feature.why) }), ...(feature.wish === undefined ? {} : { wish: change(feature.wish) }),
      ...(feature.open ? { open: all(feature.open) } : {}),
    })),
    tried: growth.tried.map((one) => ({ ...one, wish: change(one.wish), title: change(one.title), statements: all(one.statements), why: change(one.why) })),
    suggestions: growth.suggestions.map(({ title, description, statements }) => ({ title: change(title), description: change(description), statements: all(statements) })),
    unmet: growth.unmet.map(({ quote, why }) => ({ quote: change(quote), why: change(why) })),
    ...(growth.uncompared ? { uncompared: all(growth.uncompared) } : {}),
  };
}

/* ─────────────────────────── reading it ─────────────────────────── */

/** @param {Growth} growth @returns {GrowthFeature[]} in order of number */
export function keptOf(growth) {
  return growth.features.filter(({ state }) => state === 'kept').sort((a, b) => Number(a.number) - Number(b.number));
}

/** @param {Growth} growth @returns {KeptFeature[]} for `StepBase.kept` */
export function keptFeatures(growth) {
  return keptOf(growth).map(({ id, number, title, description, statements, files, open }) => ({
    id, number: Number(number), title, description, statements, files: files ?? { added: [], changed: [] }, ...(open ? { open } : {}),
  }));
}

/** @param {Growth} growth @returns {{ kept: number, of: number }} */
export function countsOf(growth) {
  return { kept: keptOf(growth).length, of: growth.features.length };
}

/** @param {{ kept: number, of: number }} counts @returns {string} */
export function partialLabel({ kept, of }) {
  return `Verified in part (${kept} of ${of} feature${of === 1 ? '' : 's'})`;
}

/** @param {Growth} growth @returns {string} an id that no feature has or had: F4 */
export function nextFeatureId({ features }) {
  return `F${Math.max(0, ...features.map(({ id }) => Number(id.slice(1)))) + 1}`;
}

/** @param {Growth} growth @returns {string} what keeps it from being complete; '' when nothing does */
export function whatIsMissing(growth) {
  const { kept } = countsOf(growth);
  if (kept === 0) return 'no feature could be built';
  const absent = growth.features.filter(({ state }) => state !== 'kept').map(({ id, title }) => `${id} ${title}`);
  return [
    absent.length > 0 ? `${absent.length === 1 ? 'a feature is' : `${absent.length} features are`} missing: ${absent.join(', ')}` : '',
    growth.unmet.length > 0 ? `${growth.unmet.length === 1 ? 'a wish' : `${growth.unmet.length} wishes`} of the request ${
      growth.unmet.length === 1 ? 'is' : 'are'} in no feature: ${growth.unmet.map(({ quote }) => `"${quote}"`).join(', ')}` : '',
  ].filter(Boolean).join('; ');
}

/** @param {Growth} growth @returns {string[]} serious findings of the review that are still open */
export function openIn(growth) {
  return keptOf(growth).flatMap(({ open = [] }) => open);
}

/** @param {{ title: string, file: string }} finding */
export const findingText = ({ title, file }) => `${title} (\`${file}\`)`;

/** Tests are only the background of a review. @param {string} file */
const isReviewed = (file) => !file.startsWith('test/') && !file.endsWith('.md');

/**
 * Each file of the features with the feature that wrote it last.
 * @param {Growth} growth @returns {Map<string, { feature: GrowthFeature, lines: number, model: string }>}
 */
function authors(growth) {
  /** @type {ReturnType<typeof authors>} */
  const files = new Map();
  for (const feature of keptOf(growth)) {
    for (const { path, lines, model } of feature.wrote ?? []) files.set(path, { feature, lines, model });
  }
  return files;
}

/**
 * All files of the features, in the shape of a plan.
 * @param {Growth} growth @returns {import('../types.js').Plan}
 */
export function planOf(growth) {
  const written = authors(growth);
  const paths = [...new Set(keptOf(growth).flatMap(({ files, wrote = [] }) => [...files?.added ?? [], ...files?.changed ?? [], ...wrote.map((file) => file.path)]))];
  return {
    overview: 'Built in steps, one feature at a time.', testStrategy: 'Each statement of a feature has a test.', dependencies: [],
    files: paths.map((file) => {
      const users = keptOf(growth).filter(({ files }) => files?.added.includes(file) || files?.changed.includes(file));
      return {
        path: file, purpose: listed((users.length > 0 ? users : [/** @type {{ feature: GrowthFeature }} */ (written.get(file)).feature]).map(({ id, title }) => `${id} ${title}`)),
        kind: file.startsWith('test/') ? 'test' : file.endsWith('.md') ? 'doc' : file.startsWith('public/') ? 'asset' : 'source',
        exports: [], dependsOn: [], approxLines: Math.max(1, written.get(file)?.lines ?? 1), covers: users.map(({ id }) => id),
      };
    }),
  };
}

/**
 * The reviews of all features as one. The findings are those of the steps of this run; what nobody has read is said for
 * the whole project.
 * @param {Growth} growth @param {StepRecord[]} records of this run @param {Review['verify']} verify the last result of all checks
 * @returns {Review}
 */
export function mergeReviews(growth, records, verify) {
  const reviews = records.filter((record) => record.state === 'kept' && record.review).map(({ review }) => /** @type {Review} */ (review));
  const written = [...authors(growth)].filter(([file]) => isReviewed(file));
  const gaps = written.filter(([file, { feature }]) => feature.notReviewed?.files.includes(file));
  return {
    verify,
    issues: reviews.flatMap(({ issues }) => issues),
    fixed: [...new Set(reviews.flatMap(({ fixed }) => fixed))],
    abstained: written.length > 0 && gaps.length === written.length,
    reason: [...new Set(gaps.map(([, { feature }]) => feature.notReviewed?.why ?? ''))].join('; '),
    unseen: gaps.map(([file]) => file),
    verdicts: reviews.reduce((sum, { verdicts }) => sum + (verdicts ?? 0), 0),
    problems: [], incidents: [],
  };
}

/* ─────────────────────────── who wrote what ─────────────────────────── */

/** @type {ReadonlyArray<[string, (file: string) => boolean]>} the first that fits */
const FILE_KINDS = [
  ['Tests', (file) => file.startsWith('test/')],
  ['Page scripts', (file) => /^public\/.+\.m?js$/.test(file)],
  ['Pages and styles', (file) => /\.(?:html|css|svg)$/.test(file)],
  ['Server code', (file) => /\.m?js$/.test(file)],
  ['Other', () => true],
];
export const FILE_KIND_NAMES = Object.freeze(['Server code', 'Page scripts', 'Pages and styles', 'Tests', 'Other']);

/** @typedef {{ who: string, lines: Record<string, number>, total: number }} AuthorRow `lines`: by the names of `FILE_KIND_NAMES` */

/**
 * Lines of the project by who wrote them. A file counts for whoever wrote it last.
 * @param {Growth} growth @param {Record<string, string>} delivered path → content of the foundation
 * @returns {AuthorRow[]} the models, the most lines first, then the foundation
 */
export function whoWrote(growth, delivered) {
  const written = authors(growth);
  /** @type {Map<string, AuthorRow>} */
  const rows = new Map();
  const add = (/** @type {string} */ who, /** @type {string} */ file, /** @type {number} */ lines) => {
    const row = rows.get(who) ?? { who, lines: {}, total: 0 };
    const kind = /** @type {[string, unknown]} */ (FILE_KINDS.find(([, fits]) => fits(file)))[0];
    row.lines[kind] = (row.lines[kind] ?? 0) + lines;
    row.total += lines;
    rows.set(who, row);
  };
  for (const [file, { lines, model }] of written) add(model, file, lines);
  const models = [...rows.values()].sort((a, b) => b.total - a.total);
  rows.clear();
  for (const [file, content] of Object.entries(delivered)) {
    if (!written.has(file)) add('The tested foundation (delivered, no model wrote it)', file, content.replace(/\n$/, '').split('\n').length);
  }
  return [...models, ...rows.values()];
}

/* ─────────────────────────── reading it back ─────────────────────────── */

/** @returns {JsonSchema} */
function growthSchema() {
  /** @type {JsonSchema} */
  const text = { type: 'string', minLength: 1 };
  /** @type {JsonSchema} */
  const texts = { type: 'array', items: text };
  /** @param {Record<string, JsonSchema>} properties @param {string[]} [optional] @returns {JsonSchema} */
  const object = (properties, optional = []) => ({ type: 'object', properties, required: Object.keys(properties).filter((name) => !optional.includes(name)) });
  /** @param {JsonSchema} items @returns {JsonSchema} */
  const list = (items) => ({ type: 'array', items });
  const statement = object({ id: text, text, test: { type: ['string', 'null'] }, alreadyTrue: { type: 'boolean' } }, ['alreadyTrue']);
  return object({
    features: {
      ...list(object({
        id: { type: 'string', pattern: '^F[0-9]+$' }, number: { type: 'integer', minimum: 1 }, title: text, description: { type: 'string' },
        statements: { ...list(statement), minItems: 1, maxItems: LIMITS.statements }, needs: texts,
        state: { type: 'string', enum: ['kept', 'missing', 'skipped'] }, attempts: { type: 'integer', minimum: 0 }, why: { type: 'string' },
        files: object({ added: texts, changed: texts }), open: texts,
        wrote: list(object({ path: text, lines: { type: 'integer', minimum: 0 }, model: { type: 'string' } })),
        notReviewed: object({ files: texts, why: { type: 'string' } }), wish: { type: 'string' }, run: text,
      }, ['number', 'needs', 'why', 'files', 'open', 'wrote', 'notReviewed', 'wish', 'run'])),
      minItems: 1,
    },
    tried: { ...list(object({ at: { type: 'number' }, wish: { type: 'string' }, title: text, statements: texts, why: { type: 'string' }, lastFailedDir: text, run: text }, ['lastFailedDir', 'run'])), maxItems: MAX_TRIED },
    suggestions: list(object({ title: text, description: { type: 'string' }, statements: texts })),
    unmet: list(object({ quote: text, why: { type: 'string' } })),
    uncompared: texts,
    locks: { type: 'object', additionalProperties: text },
    notCompared: text,
    version: { type: 'integer', minimum: 0 }, versionBy: text,
    pending: object({
      run: text, name: text, wish: { type: 'string' }, quote: text, stays: text, later: list(object({ title: text, description: { type: 'string' }, statements: texts })),
      record: object({ id: text, number: { type: 'integer', minimum: 1 }, title: text, statements: list(statement) }),
      opened: { type: 'object', additionalProperties: text }, accepted: { type: 'object', additionalProperties: text }, judged: { type: 'object' },
      checked: object({ ok: { type: 'boolean' }, testsPassed: { type: ['number', 'null'] }, testsFailed: { type: ['number', 'null'] }, checks: list({ type: 'object' }) }), release: { type: 'boolean' },
    }, ['quote', 'stays', 'checked', 'release']),
  }, ['uncompared', 'notCompared', 'version', 'versionBy', 'pending']);
}

/** Whether a stored path stays inside the project. @param {string} file */
const isInside = (file) => !/^(?:[\\/]|[a-z]:)|\\|\0/i.test(file) && !file.split('/').some((part) => part === '..' || part === '.' || part === '');

/** What the shape alone does not show. @param {Growth} growth @returns {string[]} */
function contradictions({ features, locks, pending }) {
  /** @type {string[]} */
  const errors = [];
  const ids = features.map(({ id }) => id);
  const numbers = features.filter(({ state }) => state === 'kept').map(({ number }) => number);
  features.forEach(({ id, number, state, statements, needs = [], files }, i) => {
    if (ids.indexOf(id) !== i) errors.push(`${id} is there twice`);
    if (state === 'kept' && (number === undefined || !files)) errors.push(`${id} is in the project, but its number or its files are not stored`);
    if (statements.some((statement, n) => statement.id !== `${id}.${n + 1}`)) errors.push(`the statements of ${id} have other numbers`);
    for (const other of needs) if (!ids.includes(other)) errors.push(`${id} needs ${other}, which is not there`);
    for (const file of [...files?.added ?? [], ...files?.changed ?? []]) if (!isInside(file)) errors.push(`${id} names a file outside the project: ${file}`);
  });
  if (new Set(numbers).size < numbers.length) errors.push('two features have the same number');
  for (const file of Object.keys({ ...pending?.opened, ...pending?.accepted })) if (!isInside(file)) errors.push(`a step that is being moved in names a file outside the project: ${file}`);
  for (const file of Object.keys(locks)) if (!isInside(file) || !file.startsWith('test/')) errors.push(`a locked test is not in the folder test: ${file}`);
  return errors;
}

/**
 * Read what was stored. A damaged one is refused: with a guess, a step could overwrite what is there.
 * @param {unknown} value `growth` of the database, or of `forge.spec.json` @param {string} name of the project
 * @returns {Growth}
 * @throws {ForgeError} when the project was not built in steps @throws {ConfigError} when it is damaged
 */
export function readGrowth(value, name) {
  if (value === undefined || value === null) throw new ForgeError(BUILT_IN_ONE_PIECE, { code: 'E_NOT_IN_STEPS' });
  const { ok, errors } = validate(growthSchema(), value);
  const problems = ok ? contradictions(/** @type {Growth} */ (value)) : errors.map((error) => `${error.path || 'growth'}: ${error.message}`);
  if (problems.length === 0) return /** @type {Growth} */ (value);
  throw new ConfigError(`What is stored about the features of "${name}" is damaged (${problems.slice(0, 3).join('; ')}), so nothing was changed. `
    + 'Restore the data folder of AutoForge from a copy, or build the project again.');
}

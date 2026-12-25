// @ts-check
/**
 * Lessons from earlier software: reading, adding, deciding about proposals, and trying out what a build would get.
 */
import { ConflictError, NotFoundError, PolicyError } from '../core/errors.js';
import { getSetting } from '../core/settings.js';
import { LESSON_KINDS, LESSON_TAGS, parseLesson, renderLesson } from '../lessons/format.js';
import { MAX_PER_BUILD, lessonStoreOf, previewLessons } from '../lessons/service.js';
import { LESSON_STATUSES } from '../lessons/store.js';
import { listParam, requireText, strictObject } from './http.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../lessons/store.js').LessonRecord} LessonRecord */

const SETTING = 'lessons.defaults';
const MARKDOWN_SCHEMA = strictObject({ markdown: { type: 'string', maxLength: 20_000 } }, ['markdown']);
const STATUS_SCHEMA = strictObject({ status: { type: 'string', enum: ['active', 'off'] } }, ['status']);
const MATCH_SCHEMA = strictObject({
  text: { type: 'string', maxLength: 20_000 },
  kind: { type: 'string', enum: [...LESSON_KINDS] },
}, ['text']);
const SETTINGS_SCHEMA = strictObject({
  value: strictObject({
    enabled: { type: 'boolean' },
    maxPerBuild: { type: 'integer', minimum: 1, maximum: MAX_PER_BUILD },
    proposeAfterBuilds: { type: 'boolean' },
    autoApprove: { type: 'boolean' },
  }),
}, ['value']);

/** @param {Router} router @param {RouteDeps} deps */
export function registerLessonRoutes(router, { app }) {
  const { settings, engine, projects } = app.services;

  function store() {
    const lessons = lessonStoreOf(app.services);
    if (!lessons) throw new NotFoundError('the lessons of this installation. Restart AutoForge');
    return lessons;
  }

  /** @param {string} id @returns {LessonRecord} */
  function need(id) {
    const record = store().get(id);
    if (record) return record;
    const damaged = store().skipped().find((entry) => entry.id === id);
    if (damaged) throw new ConflictError(`${damaged.message} Delete it, or repair the database.`, { id });
    throw new NotFoundError(`lesson ${id}`);
  }

  /** Which build proposed a lesson, by name as far as the build still exists. @param {LessonRecord['origin']} origin */
  function describeOrigin(origin) {
    if (origin.type !== 'build') return origin;
    const run = origin.runId === undefined ? undefined : readOrNothing(() => engine.getRun(String(origin.runId)));
    const project = origin.projectId === undefined ? undefined : projects.get(origin.projectId);
    return { ...origin, runTitle: run?.title ?? null, projectName: project?.name ?? null };
  }

  /** A proposal is listed whole: nobody should have to decide about something they have not read.
   * @param {LessonRecord} record */
  function summary({ lesson, status, origin }) {
    const { id, title, applies, kinds, severity } = lesson;
    const shown = status === 'proposed' ? lesson : { id, title, applies, kinds, severity };
    return { ...shown, status, origin: describeOrigin(origin) };
  }
  /** @param {LessonRecord} record */
  const whole = ({ lesson, status, origin }) =>
    ({ lesson: { ...lesson, status, origin: describeOrigin(origin), markdown: renderLesson(lesson) } });

  router.add('GET', '/api/lessons', ({ query }) => {
    const statuses = listParam(query, 'status', LESSON_STATUSES);
    const tags = listParam(query, 'tag', LESSON_TAGS);
    const kinds = listParam(query, 'kind', LESSON_KINDS);
    const words = (query.get('q') ?? '').slice(0, 200).toLowerCase().split(/\s+/).filter(Boolean);
    const found = store().list().filter(({ lesson, status }) =>
      (!statuses || statuses.includes(status))
        && (!tags || tags.some((tag) => lesson.applies.includes(tag)))
        // A lesson for any kind of software is also one for websites.
        && (!kinds || lesson.kinds.includes('any') || kinds.some((kind) => lesson.kinds.includes(kind)))
        && containsAll(renderLesson(lesson).toLowerCase(), words));
    return {
      lessons: found.map(summary),
      counts: store().counts(),
      skipped: store().skipped(),
      settings: getSetting(settings, SETTING),
    };
  });

  router.add('GET', '/api/lessons/:id', ({ params }) => whole(need(params.id)));

  router.add('POST', '/api/lessons', async ({ json }) => {
    const { markdown } = await json(MARKDOWN_SCHEMA, 'lesson');
    const lesson = parseLesson(requireText(markdown, 'markdown', 'Write the lesson first.'));
    return whole(store().add(lesson, { origin: { type: 'person' }, status: 'active' }));
  });

  router.add('POST', '/api/lessons/match', async ({ json }) => {
    const { text, kind } = await json(MATCH_SCHEMA, 'request');
    const request = requireText(text, 'text', 'Describe what should be built.');
    return previewLessons(store(), settings, { text: request, kind });
  });

  router.add('POST', '/api/lessons/:id/status', async ({ req, params, json }) => {
    const { status } = await json(STATUS_SCHEMA, 'status');
    const { lesson, origin } = need(params.id);
    // Later builds follow a lesson, and the model that proposed it may have read text from the web. So its approval,
    // and switching it on again, needs a person.
    if (status === 'active' && origin.type === 'build' && !isBrowser(req)) {
      throw new PolicyError(
        'Only a person can decide that a lesson proposed by a build is used. Open "Lessons" in the dashboard, or run '
          + `"forge lessons approve ${lesson.id}".`,
      );
    }
    return whole(store().setStatus(lesson.id, status));
  });

  router.add('DELETE', '/api/lessons/:id', ({ params }) => {
    store().remove(params.id); // refuses built-in lessons
    return { ok: true };
  });

  router.add('PUT', '/api/lessons/settings', async ({ req, json }) => {
    const { value } = await json(SETTINGS_SCHEMA, 'setting');
    if (value.autoApprove === true && !isBrowser(req)) {
      throw new PolicyError(
        'Only a person can decide that lessons from builds are used without being read. Open "Lessons" in the dashboard.',
      );
    }
    // Merged over what is stored now, so that a page that shows one switch does not reset the others.
    settings.set(SETTING, { ...getSetting(settings, SETTING), ...value });
    return { key: SETTING, value: getSetting(settings, SETTING) };
  });
}

/**
 * Whether the dashboard in a signed-in browser sent this request. Programs use the token and send no Origin.
 * @param {import('node:http').IncomingMessage} req
 */
function isBrowser(req) {
  return req.headers.origin !== undefined && req.headers.authorization === undefined;
}

/** @param {string} text @param {string[]} words */
function containsAll(text, words) {
  return words.every((word) => text.includes(word));
}

/** The run a lesson came from may be deleted; the lesson stays. @template T @param {() => T} read */
function readOrNothing(read) {
  try {
    return read();
  } catch (err) {
    if (err instanceof NotFoundError) return undefined;
    throw err;
  }
}

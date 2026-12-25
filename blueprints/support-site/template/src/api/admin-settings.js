// @ts-check
/** Knowledge base and settings routes (SPEC §5). */
import { HttpError, isPlainObject, validationError } from '../util.js';
import { normalizePhone } from '../whatsapp/phone.js';
import { audit, changedKeys, Fields, found, readId, readListQuery } from './admin-util.js';

/** @typedef {import('../app.js').App} App */

const SECTIONS = /** @type {const} */ (['notifications', 'ai', 'whatsapp', 'email']);

/** Turns "must be 1 or 0" into a sentence. @param {string} problem */
const sentence = (problem) => `${problem.replace(/^./, (first) => first.toUpperCase())}${/[.!?]$/.test(problem)
  ? '' : '.'}`;

/** @param {App} app */
function settingsView(app) {
  const view = app.settings.publicView();
  /** @type {Record<string, Record<string, any>>} */
  const sections = {};
  for (const section of SECTIONS) {
    sections[section] = Object.fromEntries(Object.entries(view[section]).map(([field, setting]) => [
      // Set in the environment: it wins over anything that could be stored here.
      field, { ...setting, locked: setting.source === 'environment' },
    ]));
  }
  return sections;
}

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
function registerSettings(app, routes) {
  routes.get('settings', () => settingsView(app));

  // How this very request reached the site, so the owner can check TRUST_PROXY and PUBLIC_URL without a terminal.
  routes.get('connection', (ctx) => {
    const trust = app.env.TRUST_PROXY;
    const forwarded = ctx.req.headers['x-forwarded-for'];
    return {
      ip: ctx.ip,
      secure: ctx.secure,
      trustProxy: trust === false ? '0' : String(trust),
      forwardedFor: String((Array.isArray(forwarded) ? forwarded.join(', ') : forwarded) ?? '').slice(0, 300),
      publicUrl: app.publicUrl,
      publicUrlSet: app.env.explicit.includes('PUBLIC_URL'),
    };
  });

  routes.put('settings', async (ctx) => {
    const body = await ctx.readJson();
    const view = settingsView(app);
    /** @type {Record<string, any>} */
    const values = {};
    /** @type {Record<string, string>} */
    const problems = {};
    /** @type {Record<string, string>} */
    const locked = {};
    for (const [section, fields] of Object.entries(body)) {
      if (!Object.hasOwn(view, section) || !isPlainObject(fields)) {
        problems[section] = `Expected settings grouped in: ${SECTIONS.join(', ')}.`;
        continue;
      }
      for (const [field, value] of Object.entries(fields)) {
        const key = `${section}.${field}`;
        if (!Object.hasOwn(view[section], field)) problems[key] = 'This setting does not exist.';
        else if (view[section][field].locked) locked[key] = 'Set in the server’s environment (.env file).';
        else values[key] = value;
      }
    }

    const phoneKey = ['whatsapp.ownerNumber', 'whatsapp.defaultCountry'].find((key) => Object.hasOwn(values, key));
    if (phoneKey) {
      const current = app.settings.effective('whatsapp');
      const number = String(values['whatsapp.ownerNumber'] ?? (phoneKey === 'whatsapp.ownerNumber' ? ''
        : current.ownerNumber)).trim();
      const country = String(Object.hasOwn(values, 'whatsapp.defaultCountry')
        ? values['whatsapp.defaultCountry'] ?? '' : current.defaultCountry).trim().replace(/^(\+|00)/, '');
      // Accepted as text, such a number would make every alert fail later without anybody noticing.
      if (number !== '' && !normalizePhone(number, country)) {
        problems[phoneKey] = phoneKey === 'whatsapp.ownerNumber'
          ? 'Enter the complete number with country code, such as +1 555 010 0200.'
          : 'Your own WhatsApp number is stored without country code and would no longer work.';
      }
    }
    if (Object.keys(problems).length > 0) throw validationError(problems, 'The settings were not saved.');
    if (Object.keys(locked).length > 0) {
      throw new HttpError(409, 'Some of these settings are fixed in the server’s environment and cannot be changed '
        + 'here.', { code: 'locked', fields: locked });
    }

    try {
      app.settings.setMany(values);
    } catch (err) {
      if (!(err instanceof HttpError) || !err.fields) throw err;
      const fields = Object.fromEntries(Object.entries(err.fields).map(([key, text]) => [key, sentence(text)]));
      throw validationError(fields, 'The settings were not saved. Please check the highlighted fields.');
    }
    const keys = Object.keys(values);
    if (keys.length > 0) audit(app, ctx, 'settings.updated', '', { keys });
    return settingsView(app);
  });
}

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
function registerKnowledge(app, routes) {
  /** @param {Fields} fields @param {boolean} isNew */
  const readArticle = (fields, isNew) => {
    /** @param {string} key @param {string} message */
    const required = (key, message) => (isNew || fields.has(key) ? message : false);
    const article = {
      question: fields.text('question', { max: 300, required: required('question', 'Enter a question.') }),
      answer: fields.text('answer', { max: 4000, multiline: true, required: required('answer', 'Enter an answer.') }),
      tags: fields.text('tags', { max: 300 }),
      enabled: fields.bool('enabled'),
    };
    fields.done();
    return article;
  };
  /** @param {number} id */
  const need = (id) => found(
    app.services.kb.list().find((/** @type {any} */ article) => article.id === id), 'This article does not exist.',
  );

  routes.get('kb', (ctx) => {
    const { limit, offset, q, source } = readListQuery(ctx, { source: ['config', 'admin'] });
    const wanted = q.toLowerCase();
    const items = app.services.kb.list().filter((/** @type {any} */ article) => (
      (!source || article.source === source)
      && [article.question, article.answer, article.tags].some((text) => text.toLowerCase().includes(wanted))));
    return { items: items.slice(offset, offset + limit), total: items.length };
  });

  routes.post('kb', async (ctx) => {
    const article = app.services.kb.create(readArticle(new Fields(await ctx.readJson()), true));
    audit(app, ctx, 'kb.created', `kb:${article.id}`);
    return { article };
  });

  routes.patch('kb/:id', async (ctx) => {
    const current = need(readId(ctx));
    const patch = readArticle(new Fields(await ctx.readJson()), false);
    // Whether the assistant uses it is not part of the file, so that can be changed here.
    if (current.source === 'config' && changedKeys(patch).some((key) => key !== 'enabled')) {
      throw new HttpError(409, 'This entry comes from site.config.json and can only be switched on or off here. '
        + 'Change it in the file, or switch it off and add a new one.');
    }
    const article = app.services.kb.update(current.id, patch);
    if (changedKeys(patch).length > 0) {
      audit(app, ctx, 'kb.updated', `kb:${article.id}`, { fields: changedKeys(patch) });
    }
    return { article };
  });

  routes.delete('kb/:id', (ctx) => {
    const { id } = need(readId(ctx));
    app.services.kb.remove(id);
    audit(app, ctx, 'kb.deleted', `kb:${id}`);
    return { ok: true };
  });
}

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  registerKnowledge(app, routes);
  registerSettings(app, routes);
}

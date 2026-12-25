// @ts-check
/**
 * Settings that can be changed while the site runs (SPEC §2.2, variables marked ★, plus the notification switches).
 *
 * `effective(section)` merges, field by field: environment variable when set → value stored by the admin → default.
 * Stored keys are `<section>.<field>`, e.g. `ai.baseUrl` or `notifications.owner.newVisitor`. Modules may also keep
 * private values under `internal.*` (salts, "last digest sent"); those are never shown and raise no event.
 */
import { parseVar, ENV_VARS } from './env.js';
import { errorMessage, isPlainObject, maskSecret, safeJsonParse, validationError } from './util.js';

/**
 * @typedef {{ baseUrl: string, apiKey: string, model: string }} AiSettings
 * @typedef {{ driver: 'mock' | 'cloud' | 'baileys' | 'callmebot', ownerNumber: string, defaultCountry: string,
 *   autoReply: 'customers_only' | 'all' | 'off', cloudPhoneNumberId: string, cloudAccessToken: string,
 *   cloudAppSecret: string, cloudVerifyToken: string, cloudApiVersion: string, cloudApiBase: string,
 *   templateOwner: string, templateUpdate: string, templateLang: string, callmebotApiKey: string }} WhatsappSettings
 * @typedef {{ host: string, port: number, secure: boolean, user: string, pass: string, from: string,
 *   ownerEmail: string }} EmailSettings
 * @typedef {import('./config.js').SiteConfig['notifications'] & { dailySummaryHour?: number }} NotificationSettings
 *   `dailySummaryHour`: local hour 0–23 of the daily summary; the field is missing while the summary is off
 * @typedef {{ ai: AiSettings, whatsapp: WhatsappSettings, email: EmailSettings,
 *   notifications: NotificationSettings }} SettingsSections
 *
 * @typedef {'environment' | 'admin' | 'default'} SettingSource
 * @typedef {{ value: any, source: SettingSource, secret: boolean, isSet: boolean }} PublicSetting
 *   `value` is masked for secrets; a field whose source is `environment` cannot be changed in the admin UI
 */

/**
 * @typedef {object} Settings
 * @property {(key: string, fallback?: any) => any} get         stored value (not merged with the environment)
 * @property {(key: string, value: any) => void} set            `null` or '' removes the stored value
 * @property {(values: Record<string, any>) => void} setMany    all or nothing; one `settings.changed` per section
 * @property {<K extends keyof SettingsSections>(section: K) => SettingsSections[K]} effective
 * @property {() => Record<keyof SettingsSections, Record<string, PublicSetting>>} publicView
 */

/** Setting key → environment variable. Defaults, validation and secrecy come from ENV_VARS. */
const VARIABLES = /** @type {const} */ ({
  'ai.baseUrl': 'AI_BASE_URL',
  'ai.apiKey': 'AI_API_KEY',
  'ai.model': 'AI_MODEL',
  'whatsapp.driver': 'WHATSAPP_DRIVER',
  'whatsapp.ownerNumber': 'OWNER_WHATSAPP',
  'whatsapp.defaultCountry': 'WA_DEFAULT_COUNTRY',
  'whatsapp.autoReply': 'WA_AUTOREPLY',
  'whatsapp.cloudPhoneNumberId': 'WA_CLOUD_PHONE_NUMBER_ID',
  'whatsapp.cloudAccessToken': 'WA_CLOUD_ACCESS_TOKEN',
  'whatsapp.cloudAppSecret': 'WA_CLOUD_APP_SECRET',
  'whatsapp.cloudVerifyToken': 'WA_CLOUD_VERIFY_TOKEN',
  'whatsapp.cloudApiVersion': 'WA_CLOUD_API_VERSION',
  'whatsapp.cloudApiBase': 'WA_CLOUD_API_BASE',
  'whatsapp.templateOwner': 'WA_CLOUD_TEMPLATE_OWNER',
  'whatsapp.templateUpdate': 'WA_CLOUD_TEMPLATE_UPDATE',
  'whatsapp.templateLang': 'WA_CLOUD_TEMPLATE_LANG',
  'whatsapp.callmebotApiKey': 'CALLMEBOT_API_KEY',
  'email.host': 'SMTP_HOST',
  'email.port': 'SMTP_PORT',
  'email.secure': 'SMTP_SECURE',
  'email.user': 'SMTP_USER',
  'email.pass': 'SMTP_PASS',
  'email.from': 'SMTP_FROM',
  'email.ownerEmail': 'OWNER_EMAIL',
});

const NOTIFICATION_FIELDS = Object.freeze([
  'owner.newVisitor', 'owner.chatStarted', 'owner.interest', 'owner.order', 'owner.handoff',
  'customer.interestConfirmation', 'customer.orderUpdates', 'dailySummaryHour',
]);

const SECTIONS = /** @type {const} */ (['ai', 'whatsapp', 'email', 'notifications']);
const INTERNAL = 'internal';

/**
 * @param {object} deps
 * @param {import('./db.js').Db} deps.db
 * @param {Readonly<import('./env.js').Env>} deps.env
 * @param {Readonly<import('./config.js').SiteConfig>} deps.config  supplies the notification defaults
 * @param {import('./events.js').EventBus} deps.bus
 * @param {{ now(): number }} [deps.clock]
 * @returns {Settings}
 */
export function createSettings({ db, env, config, bus, clock = Date }) {
  /** @param {string} key @returns {any} `undefined` when nothing usable is stored */
  const stored = (key) => safeJsonParse(db.get('SELECT value FROM settings WHERE key = ?', key)?.value, undefined);

  /** @param {string} key @returns {string | undefined} */
  const variableOf = (key) => (
    Object.hasOwn(VARIABLES, key) ? VARIABLES[/** @type {keyof VARIABLES} */ (key)] : undefined
  );

  /** @param {string} field @returns {any} */
  const notificationDefault = (field) => {
    if (field === 'dailySummaryHour') return null;
    const [group, name] = field.split('.');
    return /** @type {any} */ (config.notifications)[group][name];
  };

  /**
   * @param {string} key
   * @param {any} value not null
   * @returns {any} the value to store
   * @throws {Error} with a message for the person editing the settings
   */
  const check = (key, value) => {
    const variable = variableOf(key);
    if (variable) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        throw new Error('must be a single value');
      }
      return parseVar(variable, String(value));
    }
    const field = key.slice('notifications.'.length);
    if (field === 'owner.newVisitor') {
      if (!['instant', 'digest', 'off'].includes(value)) throw new Error('must be "instant", "digest" or "off"');
    } else if (field === 'dailySummaryHour') {
      // Form fields deliver text.
      const hour = typeof value === 'string' && /^\d{1,2}$/.test(value.trim()) ? Number(value) : value;
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('must be a whole hour between 0 and 23');
      return hour;
    } else if (typeof value !== 'boolean') {
      throw new Error('must be true or false');
    }
    return value;
  };

  /** @param {string} key @returns {{ value: any, source: SettingSource }} */
  const resolve = (key) => {
    const variable = variableOf(key);
    if (variable && env.explicit.includes(variable)) {
      return { value: /** @type {any} */ (env)[variable], source: 'environment' };
    }
    const saved = stored(key);
    if (saved !== undefined && saved !== null) {
      try {
        return { value: check(key, saved), source: 'admin' };
      } catch {
        // Written by another version with other rules: the default is safer than a value nothing can use.
      }
    }
    if (key === 'email.secure') return { value: resolve('email.port').value === 465, source: 'default' };
    const value = variable ? ENV_VARS[variable].default : notificationDefault(key.slice('notifications.'.length));
    return { value, source: 'default' };
  };

  /** @param {string} section @returns {string[]} */
  const keysOf = (section) => (section === 'notifications'
    ? NOTIFICATION_FIELDS.map((field) => `notifications.${field}`)
    : Object.keys(VARIABLES).filter((key) => key.startsWith(`${section}.`)));

  /** @type {Set<string>} */
  const known = new Set(SECTIONS.flatMap(keysOf));

  /** @param {Record<string, any>} values */
  const setMany = (values) => {
    /** @type {Record<string, string>} */
    const problems = {};
    /** @type {{ key: string, json: string | null }[]} */
    const writes = [];
    for (const [key, value] of Object.entries(values)) {
      const section = key.split('.')[0];
      const editable = known.has(key);
      if (!editable && (section !== INTERNAL || !/^internal\.[A-Za-z0-9_.-]{1,100}$/.test(key))) {
        problems[key] = 'is not a known setting';
        continue;
      }
      if (value === null || value === undefined || (editable && typeof value === 'string' && value.trim() === '')) {
        writes.push({ key, json: null });
        continue;
      }
      // The admin page shows secrets masked; sending the mask back means "unchanged".
      const variable = variableOf(key);
      if (variable && ENV_VARS[variable].secret && typeof value === 'string' && value.startsWith('••••')) continue;
      try {
        writes.push({ key, json: JSON.stringify(editable ? check(key, value) : value) });
      } catch (err) {
        problems[key] = errorMessage(err);
      }
    }
    if (Object.keys(problems).length > 0) {
      const text = Object.entries(problems).map(([key, problem]) => `${key} ${problem}`).join('; ');
      throw validationError(problems, `These settings were not saved: ${text}`);
    }

    /** @type {Set<string>} */
    const changed = new Set();
    db.tx(() => {
      for (const { key, json } of writes) {
        const before = db.get('SELECT value FROM settings WHERE key = ?', key)?.value ?? null;
        if (before === json) continue;
        if (json === null) db.run('DELETE FROM settings WHERE key = ?', key);
        else {
          db.run(
            'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) '
              + 'ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
            key, json, clock.now(),
          );
        }
        changed.add(key.split('.')[0]);
      }
    });
    changed.delete(INTERNAL);
    for (const section of changed) bus.emit('settings.changed', { section });
  };

  return {
    get(key, fallback) {
      const value = stored(key);
      return value === undefined ? fallback : value;
    },
    set(key, value) {
      setMany({ [key]: value });
    },
    setMany,
    effective(section) {
      if (!SECTIONS.includes(section)) throw new Error(`Unknown settings section "${section}"`);
      /** @type {Record<string, any>} */
      const out = {};
      for (const key of keysOf(section)) {
        const parts = key.split('.').slice(1);
        const last = /** @type {string} */ (parts.pop());
        let target = out;
        for (const part of parts) {
          if (!isPlainObject(target[part])) target[part] = {};
          target = target[part];
        }
        const { value } = resolve(key);
        if (value !== null) target[last] = value;
      }
      return /** @type {any} */ (out);
    },
    publicView() {
      /** @type {Record<string, Record<string, PublicSetting>>} */
      const view = {};
      for (const section of SECTIONS) {
        view[section] = {};
        for (const key of keysOf(section)) {
          const { value, source } = resolve(key);
          const variable = variableOf(key);
          const secret = variable ? ENV_VARS[variable].secret === true : false;
          view[section][key.slice(section.length + 1)] = {
            value: secret ? maskSecret(String(value)) : value,
            source,
            secret,
            isSet: value !== '' && value !== null,
          };
        }
      }
      return /** @type {any} */ (view);
    },
  };
}

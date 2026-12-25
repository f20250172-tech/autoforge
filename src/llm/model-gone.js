// @ts-check
/**
 * What an answer says about a model: retired, not installed, closed to this account, or only absent for the moment.
 *
 * "The provider does not offer this model" puts a model to rest for a day, so it is a conclusion and not a guess: it
 * needs a remote provider, a status that fits and words that fit, and the router asks a second time before it believes
 * it (route-state.js). Everything the owner can change, and everything that passes, has a verdict of its own.
 */
import net from 'node:net';
import { isPrivateAddress } from '../core/netguard.js';

/** @typedef {import('../types.js').ProviderConfig} ProviderConfig */
/**
 * Where a model lives. `routed`: the name is not a model but a choice that the server makes for every request, so
 * nothing said about one model holds for the next request. `local`: on a server of the owner's, who can install it.
 * @typedef {'remote' | 'local' | 'routed'} ModelHome
 */
/**
 * `gone`: a remote provider does not offer it (any more); `missing`: a local server does not have it; `closed`: the
 * account may not use it as things are (payment, plan, region, verification, settings); `later`: not at the moment.
 * @typedef {'gone' | 'missing' | 'closed' | 'later'} ModelVerdict
 */

/** With these statuses the text decides. 429 and 5xx are about the moment, whatever their text says. */
const STATUSES = new Set([400, 402, 403, 404, 410, 422]);
const RETIRED_CODES = new Set(['model_decommissioned', 'model_deprecated', 'model_retired']);
/** The model is there, but not for this account as it is. */
const CLOSED_CODES = new Set(['model_not_available']);
const ABSENT_CODES = new Set(['model_not_found', 'unknown_model', ...RETIRED_CODES]);

/** A name such as `models/gemini-2.5-pro`, "llama3:8b" or \"x\" in JSON that was not decoded. */
const NAME = '["\'`\\\\]*[\\w][\\w./:@+-]*["\'`\\\\]*';
/**
 * "The model", "The requested model `x`", "Model: x", "models/x", with "is", "has been" and the like behind it; not the
 * "models" in an address.
 */
const MODEL = `(?<![\\w/.-])models?(?:/[\\w./:@+-]+["'\`\\\\]*|\\s*:?\\s*${NAME})?\\s*(?:,|\\()?\\s*`
  + '(?:(?:is|are|was|were|has|have|had|been|being|now|currently|does|do|did|could|can|you requested)\\s+)*';
/** After "is not supported": then the sentence is about one feature, and the model itself is there. */
const FEATURE = '(?![^.\\n]*\\b(?:parameters?|temperature|top_p|max_\\w+|tools?|tool_\\w+|functions?|'
  + 'response_format|json|stream\\w*|images?|audio|vision|reasoning\\w*|system|developer|messages?|roles?|logprobs|stop|seed)\\b)';

/** @param {string[]} sources */
const patterns = (sources) => sources.map((source) => new RegExp(source, 'i'));

/** The model was there and was taken away. */
const RETIRED = patterns([
  `${MODEL}no longer (?:available|accessible|offered)\\b`,
  `${MODEL}no longer supported\\b${FEATURE}`,
  `${MODEL}(?:deprecated|decommissioned|retired|discontinued|removed|sunset|shut ?down)\\b`,
]);
/** The model is not there, for whatever reason. */
const ABSENT = [...RETIRED, ...patterns([
  `${MODEL}not (?:found|exist|be found|available|accessible|offered)\\b`,
  `${MODEL}not supported\\b${FEATURE}`,
  '\\b(?:unknown|no such|invalid|unrecogni[sz]ed|non-?existent) model\\b'
    + '(?! (?:parameters?|input|output|config\\w*|settings?))',
  '\\bmodel[ _]not[ _]found\\b',
  '\\bnot a valid model\\b',
  // OpenRouter, for a model whose last provider has stopped.
  '\\bno endpoints found for \\S*/',
  '\\b(?:not|no|without|cannot|unable to|denied)\\s+(?:have\\s+)?access\\s+(?:to\\s+)?(?:(?:the|this|that)\\s+)?'
    + '(?:requested\\s+)?model\\b',
  '\\baccess to (?:(?:the|this) )?model\\b[^.\\n]{0,80}\\b(?:denied|not allowed|forbidden)\\b',
])];

const LATER = new RegExp('\\btemporar|\\b(?:overloaded|at capacity|high demand|loading|not loaded|warming)\\b'
  + '|\\bmaintenance\\b|\\bcheck back\\b'
  + '|\\btry again (?:later|in|shortly|soon)\\b|\\b(?:right now|at the moment|at this time)\\b'
  + '|\\bcurrently (?:not |un)available\\b', 'i');
/** What the request asked for does not fit the model; without it the same model answers. */
const REQUESTED = /\brequested parameters\b|\bsupports? (?:the )?(?:tool use|parameters?)\b/i;
const PAYMENT = /\bpayments?\b|\bbilling\b|\bcredits?\b|\bbalance\b|\b(?:free|paid|current|your) (?:plan|tier|subscription)\b|\bsubscription\b|\bpurchase\b/i;
/** A free offer that has ended, or a model that must be started or paid for first. */
const NOT_FREE = new RegExp('\\bunavailable for free\\b|\\bfree period\\b[^.\\n]{0,80}\\b(?:has ended|ended|is over|expired)\\b'
  + '|\\bunable to access (?!(?:(?:the|this|that|requested) )*model)(?:[\\w-]+ ){1,3}model\\b', 'i');
/** Other things that the owner of the account can change. They count only in a sentence about a model. */
const ACCOUNT = new RegExp('\\bproviders? (?:that )?you(?:\'ve| have) enabled\\b|\\benabled providers?\\b'
  + '|\\b(?:organi[sz]ation|account|identity)\\b[^.\\n]{0,40}\\bverif|\\bdata policy\\b|\\bguardrail|\\bterms acceptance\\b'
  + '|\\baccept the terms\\b|\\bblocked at the\\b|\\bin your (?:region|country|location)\\b', 'i');
const ABOUT_MODEL = /\bmodels?\b|\bendpoints?\b/i;
const ABOUT_KEY = /\bapi[ _-]?key\b|\btoken\b|\bcredentials?\b/i;
/** What matters is said at the beginning; a whole page need not be searched. */
const MAX_CHARS = 2_000;

/**
 * @param {number} status @param {string} code the provider's own code, or ''
 * @param {string} text what the provider says @param {ModelHome} [home]
 * @returns {ModelVerdict | null} null: this is not about the model, or about the request rather than the model
 */
export function judgeModelAnswer(status, code, text, home = 'remote') {
  const start = text.slice(0, MAX_CHARS);
  // Some gateways refuse a paid model with the status for a wrong key, and say so.
  if (status === 401) return PAYMENT.test(start) && !ABOUT_KEY.test(start) ? 'closed' : null;
  if (!STATUSES.has(status)) return null;
  const isAbsent = ABSENT_CODES.has(code.toLowerCase()) || ABSENT.some((pattern) => pattern.test(start));
  const isAboutModel = isAbsent || ABOUT_MODEL.test(start);
  if (isAboutModel && LATER.test(start)) return 'later';
  if (REQUESTED.test(start)) return null;
  const isClosed = status === 402 || CLOSED_CODES.has(code.toLowerCase()) || NOT_FREE.test(start) || PAYMENT.test(start)
    || (isAboutModel && ACCOUNT.test(start))
    || (status === 403 && isAbsent);
  if (home === 'routed') return isAbsent || isClosed ? 'later' : null;
  if (isClosed) return 'closed';
  if (!isAbsent) return null;
  if (home === 'local') return 'missing';
  if (status === 404 || status === 410) return 'gone';
  const isRetired = RETIRED_CODES.has(code.toLowerCase()) || RETIRED.some((pattern) => pattern.test(start));
  return status === 400 && isRetired ? 'gone' : null;
}

/** @param {Pick<ProviderConfig, 'kind' | 'baseUrl'>} provider @param {string} model @returns {ModelHome} */
export function homeOf(provider, model) {
  if (provider.kind === 'freellmapi' || /(?:^|\/)auto(?::[\w-]+)?$/i.test(model)) return 'routed';
  return isLocalProvider(provider) ? 'local' : 'remote';
}

/**
 * Whether the models run on a server of the owner's: Ollama, this computer, or the network around it.
 * @param {Pick<ProviderConfig, 'kind' | 'baseUrl'>} provider
 */
export function isLocalProvider(provider) {
  if (provider.kind === 'ollama') return true;
  if (!URL.canParse(provider.baseUrl)) return false;
  const host = new URL(provider.baseUrl).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (net.isIP(host)) return isPrivateAddress(host);
  return !host.includes('.') || /\.(?:localhost|local|lan|internal|home\.arpa)$/i.test(host);
}

/** What the owner can do about a model that a local server does not have. @param {ProviderConfig} provider @param {string} model */
export function installAdvice(provider, model) {
  return provider.kind === 'ollama'
    ? `It is not installed. Run: ollama pull ${model}`
    : 'It is not installed on this server. Install or load it there, or choose another model.';
}

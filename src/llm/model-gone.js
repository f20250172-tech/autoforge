// @ts-check
/**
 * Recognises answers that say "we do not offer this model", as opposed to "not now" and "not like this".
 *
 * A model that is taken for gone is not asked again for a day, so in doubt the answer is no: a temporary problem, a
 * parameter that a model does not support and a wrong address have other remedies.
 */

/** With these statuses the text decides. Others (429, 5xx) are about the moment, whatever their text says. */
const STATUSES = new Set([400, 403, 404, 410, 422]);
const CODES = new Set(['model_not_found', 'model_decommissioned', 'model_deprecated', 'model_retired', 'unknown_model']);

/** A name such as `models/gemini-2.5-pro`, "llama3:8b" or \"x\" in JSON that was not decoded. */
const NAME = '["\'`\\\\]*[\\w][\\w./:@+-]*["\'`\\\\]*';
/**
 * "The model", "The requested model `x`", "Model: x", "models/x", with "is", "has been" and the like behind it; not the
 * "models" in an address.
 */
const MODEL = `(?<![\\w/.-])models?(?:/[\\w./:@+-]+["'\`\\\\]*|\\s*:?\\s*${NAME})?\\s*(?:,|\\()?\\s*`
  + '(?:(?:is|are|was|were|has|have|had|been|now|currently|does|do|did|could|can|you requested)\\s+)*';
/** After "is not supported": then the sentence is about one feature, and the model itself is there. */
const FEATURE = '(?![^.\\n]*\\b(?:parameters?|temperature|top_p|max_\\w+|tools?|tool_\\w+|functions?|'
  + 'response_format|json|stream\\w*|images?|audio|vision|reasoning\\w*|system|developer|messages?|roles?|logprobs|stop|seed)\\b)';

const GONE = [
  `${MODEL}not (?:found|exist|be found)\\b`,
  `${MODEL}(?:no longer|not) (?:offered|supported)\\b${FEATURE}`,
  `${MODEL}(?:no longer|not) (?:available|accessible)\\b`,
  `${MODEL}(?:deprecated|decommissioned|retired|discontinued|removed|sunset|shut down)\\b`,
  '\\b(?:unknown|no such|invalid|unrecogni[sz]ed|non-?existent) model\\b'
    + '(?! (?:parameters?|input|output|config\\w*|settings?))',
  `\\bmodel[ _]not[ _]found\\b`,
  '\\bnot a valid model\\b',
  // OpenRouter, for a model whose last provider has stopped.
  '\\bno endpoints found for \\S*/',
  '\\b(?:not|no|without|cannot|unable to|denied)\\s+(?:have\\s+)?access\\s+(?:to\\s+)?(?:(?:the|this|that)\\s+)?'
    + '(?:requested\\s+)?model\\b',
  '\\baccess to (?:(?:the|this) )?model\\b[^.\\n]{0,80}\\b(?:denied|not allowed|forbidden)\\b',
].map((source) => new RegExp(source, 'i'));

const TEMPORARY = new RegExp('\\btemporar|\\b(?:overloaded|at capacity|high demand|loading|not loaded|warming)\\b'
  + '|\\btry again (?:later|in|shortly|soon)\\b|\\b(?:right now|at the moment|at this time)\\b'
  + '|\\bcurrently (?:not |un)available\\b', 'i');
/** What matters is said at the beginning; a whole page need not be searched. */
const MAX_CHARS = 2_000;

/**
 * @param {number} status @param {string} code the provider's own code, or ''
 * @param {string} text what the provider says
 */
export function isModelGone(status, code, text) {
  if (CODES.has(code.toLowerCase())) return true;
  if (!STATUSES.has(status) && !STATUSES.has(Number(code))) return false;
  const start = text.slice(0, MAX_CHARS);
  return !TEMPORARY.test(start) && GONE.some((pattern) => pattern.test(start));
}

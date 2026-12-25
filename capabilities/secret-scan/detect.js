// @ts-check
/**
 * Recognising credentials in text. All patterns have bounded or non-overlapping repetitions, so scanning stays linear
 * even for minified or hostile files.
 */

/** @typedef {{ index: number, kind: string, preview: string }} Hit */
/** @typedef {{ kind: string, re: RegExp, strict?: boolean }} KeyFormat */

/**
 * Formats that identify themselves. `strict` ones have a prefix that also occurs in ordinary names (`sk-` in CSS
 * classes), so the rest has to look random.
 * @type {KeyFormat[]}
 */
const FORMATS = [
  { kind: 'aws-access-key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { kind: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { kind: 'github-token', re: /\bgithub_pat_[A-Za-z0-9_]{50,255}\b/g },
  { kind: 'gitlab-token', re: /\bglpat-[\w-]{20,255}/g },
  { kind: 'slack-token', re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,255}/g },
  { kind: 'slack-token', re: /\bxapp-\d-[A-Za-z0-9-]{10,255}/g },
  { kind: 'slack-webhook', re: /https:\/\/hooks\.slack\.com\/services\/T\w{6,20}\/B\w{6,20}\/\w{16,40}/g },
  { kind: 'stripe-key', re: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,255}\b/g },
  { kind: 'stripe-webhook-secret', re: /\bwhsec_[A-Za-z0-9+/]{24,255}/g },
  { kind: 'google-api-key', re: /\bAIza[\w-]{35}(?![\w-])/g },
  { kind: 'google-oauth-secret', re: /\bGOCSPX-[\w-]{28}(?![\w-])/g },
  { kind: 'anthropic-key', re: /\bsk-ant-[\w-]{20,255}/g, strict: true },
  { kind: 'openrouter-key', re: /\bsk-or-[\w-]{20,255}/g, strict: true },
  { kind: 'openai-key', re: /\bsk-[\w-]{20,255}/g, strict: true },
  { kind: 'groq-key', re: /\bgsk_[A-Za-z0-9]{40,255}\b/g },
  { kind: 'huggingface-token', re: /\bhf_[A-Za-z0-9]{30,255}\b/g },
  { kind: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: 'sendgrid-key', re: /\bSG\.[\w-]{22}\.[\w-]{43}(?![\w-])/g },
  { kind: 'telegram-bot-token', re: /\b\d{8,10}:AA[\w-]{33}(?![\w-])/g },
  { kind: 'meta-access-token', re: /\bEAA[A-Za-z0-9]{60,500}\b/g, strict: true },
];

const PRIVATE_KEY = /-----BEGIN ((?:[A-Z0-9]{1,12} ){0,3})PRIVATE KEY(?: BLOCK)?-----/g;
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{1,20}):\/\/([^\s:/?#@"'`<>]{0,100}):([^\s/?#@"'`<>]{4,200})@[\w[]/gi;

const SECRET_NAME = '(?:api[_-]?key|secret|token|passw(?:or)?d|passphrase|pwd|credential'
  + '|(?:auth|access|private|encryption|signing)[_-]?key)';
const ASSIGN = String.raw`(?<![\w])([\w.-]{0,60}${SECRET_NAME}[\w.-]{0,40})["'\x60]?\]?\s{0,10}(?:=>|:=|=|:)\s{0,10}`;
/** `apiKey: '…'`, `API_KEY = "…"`, `"secret": "…"` */
const QUOTED_ASSIGNMENT = new RegExp(String.raw`${ASSIGN}(["'\x60])([^"'\x60\s]{16,512})\2`, 'gi');
/** `API_KEY=…` in files whose values need no quotes. */
const BARE_ASSIGNMENT = new RegExp(String.raw`${ASSIGN}([^"'\x60\s#;,]{16,512})(?=[\s#;,]|$)`, 'gi');
const BARE_VALUE_FILE = /(?:^|\/)(?:\.env[^/]*|[^/]+\.(?:env|ini|cfg|conf|toml|ya?ml|properties|sh|bat|cmd|ps1))$/i;

const PLACEHOLDER = new RegExp([
  'your|example|placeholder|change[-_ ]?(?:me|this)|replace|dummy|sample|insert|redacted',
  'xxxx|\\.\\.\\.|…|\\*\\*\\*|••',
  '(.)\\1{5}', // aaaaaa, 000000
  '1234567890|0123456789|abcdefgh', // typed, not generated
].join('|'), 'i');
/** Passwords of local development databases in documentation and defaults. */
const COMMON_PASSWORD = /^(?:pass(?:word)?|pwd|secret|user|postgres|root|admin|test)$/i;
/** `${API_KEY}`, `$API_KEY`, `%API_KEY%`, `{{ key }}`, `<key>`, `process.env.X`, `os.environ[…]` */
const REFERENCE = /\$\{|^\$\w+$|^%\w+%$|\{\{|^<.*>$|process\.env|import\.meta\.env|environ|getenv|secrets\./i;

/**
 * Find credentials in the text of one file.
 * @param {string} text
 * @param {string} file POSIX path, decides whether unquoted values are considered
 * @returns {Hit[]} in order of position
 */
export function findSecrets(text, file) {
  /** @type {Hit[]} */
  const hits = [];
  /** Ranges already reported, so that `apiKey: 'AKIA…'` is one finding. @type {Array<[number, number]>} */
  const taken = [];
  /** @param {string} kind @param {number} index @param {string} secret @param {string} [preview] */
  const add = (kind, index, secret, preview = mask(secret)) => {
    const end = index + secret.length;
    if (taken.some(([from, to]) => index < to && end > from)) return;
    taken.push([index, end]);
    hits.push({ index, kind, preview });
  };

  for (const match of text.matchAll(PRIVATE_KEY)) {
    // Code that merely mentions the header is no finding; key material has to follow it.
    const after = match.index + match[0].length;
    if (/[A-Za-z0-9+/]{32}/.test(text.slice(after, after + 400))) add('private-key', match.index, match[0], match[0]);
  }
  for (const { kind, re, strict } of FORMATS) {
    for (const match of text.matchAll(re)) {
      if (isPlaceholder(match[0]) || (strict && !looksRandom(match[0].slice(4)))) continue;
      add(kind, match.index, match[0]);
    }
  }
  for (const match of text.matchAll(URL_PASSWORD)) {
    const [all, scheme, user, password] = match;
    if (isPlaceholder(password) || COMMON_PASSWORD.test(password)) continue;
    add('password-in-url', match.index, all, `${scheme}://${user.slice(0, 20)}:••••@`);
  }
  for (const match of text.matchAll(QUOTED_ASSIGNMENT)) {
    if (isGenericSecret(match[3])) add('hard-coded-secret', match.index + match[0].lastIndexOf(match[3]), match[3]);
  }
  if (BARE_VALUE_FILE.test(file)) {
    for (const match of text.matchAll(BARE_ASSIGNMENT)) {
      if (isGenericSecret(match[2])) add('hard-coded-secret', match.index + match[0].lastIndexOf(match[2]), match[2]);
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

/** @param {string} value */
function isPlaceholder(value) {
  return PLACEHOLDER.test(value) || REFERENCE.test(value);
}

/** @param {string} value */
function isGenericSecret(value) {
  if (isPlaceholder(value) || /:\/\/|^\.{0,2}\//.test(value)) return false; // URLs and paths
  return looksRandom(value);
}

/**
 * Whether a value was probably generated rather than written by a person: high entropy, and letters and digits
 * mixed throughout (`Secret-pass-12345` and `session-cookie-name-v2` are not).
 * @param {string} value
 */
export function looksRandom(value) {
  const core = value.replace(/[^A-Za-z0-9]/g, '');
  if (core.length < 14 || !/\d/.test(core) || !/[A-Za-z]/.test(core)) return false;
  let changes = 0;
  for (let i = 1; i < core.length; i++) {
    const from = charClass(core[i - 1]);
    const to = charClass(core[i]);
    if (from !== to && !(from === UPPER && to === LOWER)) changes++; // capitalised words are not a sign of chance
  }
  return changes / (core.length - 1) >= 0.2 && entropy(core) >= 3;
}

const DIGIT = 0;
const LOWER = 1;
const UPPER = 2;

/** @param {string} char a letter or digit */
function charClass(char) {
  if (char <= '9') return DIGIT;
  return char >= 'a' ? LOWER : UPPER;
}

/** Shannon entropy in bits per character. @param {string} text */
export function entropy(text) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / text.length) * Math.log2(count / text.length);
  return bits;
}

/** Enough to find the secret again, never enough to use it. @param {string} secret */
export function mask(secret) {
  return `${secret.slice(0, 4)}•••• (${secret.length} characters)`;
}

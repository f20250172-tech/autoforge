// @ts-check
/**
 * Recognising credentials in text. All patterns have bounded or non-overlapping repetitions, so scanning stays linear
 * even for minified or hostile files.
 *
 * A hit is `certain` when its format identifies it: the prefix of a provider, a private key, a signed web token. All
 * others are judged by the name in front of a value and by how random it looks. Public keys, contract addresses and
 * made-up test values look the same, so those hits are only worth a look.
 */
import { createHmac } from 'node:crypto';

/** @typedef {{ index: number, kind: string, preview: string, certain: boolean }} Hit */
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

/** Header and payload of a JSON Web Token are JSON (`{"` is `eyJ`); the signature makes it usable. */
const WEB_TOKEN = /\beyJ[\w-]{8,2000}\.eyJ[\w-]{8,4000}\.[\w-]{16,1000}(?![\w-])/g;
/** The token that jwt.io shows and every tutorial copies: `{"sub":"1234567890",…`. */
const SAMPLE_WEB_TOKEN = /\.eyJzdWIiOiIxMjM0NTY3ODkwI/;
/** Bytes of a signature by its algorithm; RSA keys have at least 1024 bits. @type {Record<string, (bytes: number) => boolean>} */
const SIGNATURE_SIZE = {
  HS256: (n) => n === 32, HS384: (n) => n === 48, HS512: (n) => n === 64, ES256: (n) => n === 64, ES384: (n) => n === 96, ES512: (n) => n === 132,
  EdDSA: (n) => n === 64, RS256: (n) => n >= 128, RS384: (n) => n >= 128, RS512: (n) => n >= 128, PS256: (n) => n >= 128, PS384: (n) => n >= 128, PS512: (n) => n >= 128,
};
/** Tokens signed with one of these are examples of a tutorial or a test. */
const SAMPLE_SIGNING_KEYS = [
  'secret', 'your-256-bit-secret', 'your-384-bit-secret', 'your-512-bit-secret', 'a-string-secret-at-least-256-bits-long', 'test', 'test-secret',
  'my-secret', 'mysecret', 'supersecret', 'super-secret', 'secret-key', 'secretkey', 'jwt-secret', 'jwtsecret', 'shhhhh', 'changeme', 'password', 'key',
];
const DOCUMENTATION = /\.(?:md|mdx|markdown|rst|adoc)$/i;
/** `'Bearer …'` and `'Basic …'` as they are sent in an Authorization header. */
const AUTHORIZATION = /(["'\x60])(Bearer|Basic|Token)\s{1,3}([\w+/=.~-]{8,2000})\1/gi;

const PRIVATE_KEY = /-----BEGIN ((?:[A-Z0-9]{1,12} ){0,3})PRIVATE KEY(?: BLOCK)?-----/g;
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{1,20}):\/\/([^\s:/?#@"'`<>]{0,100}):([^\s/?#@"'`<>]{4,200})@[\w[]/gi;

const SECRET_NAME = '(?:api[_-]?key|secret|token|passw(?:or)?d|passphrase|pwd|credential'
  + '|(?:auth|access|private|encryption|signing)[_-]?key)';
const ASSIGN = String.raw`(?<![\w])([\w.-]{0,60}${SECRET_NAME}[\w.-]{0,40})["'\x60]?\]?\s{0,10}(?:=>|:=|=|:)\s{0,10}`;
/** `OPENWEATHER_KEY`, `mapsKey`: any name that ends in "key". Case matters, or `monkey` would count. */
const KEY_ASSIGNMENT = /(?<![\w])([\w.-]{0,60}(?:_KEY|-KEY|_key|-key|[a-z\d]Key))["'\x60]?\]?\s{0,10}(?::=|=|:)\s{0,10}(["'\x60])([^"'\x60\s]{16,512})\2/g;
/** Keys that everybody may see or that only name a place. */
const HARMLESS_KEY = /(?:public|site|cache|primary|foreign|storage|sort|partition|row|object|group|idempotency|translation|i18n)[_-]?key$/i;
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
/** The value is the digest of something, as the name says. */
const HASH_NAME = /hash|digest|checksum|fingerprint|integrity|sha-?\d|md5|etag/i;
const PLAIN_HASH = /^(?:[a-z]+\d*[-:])?(?:[\da-f]{32}|[\da-f]{40}|[\da-f]{56}|[\da-f]{64}|[\da-f]{96}|[\da-f]{128})$/i;
/** Identifies something, wherever it stands; nothing in it says that it is secret. */
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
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
  /** @param {string} kind @param {number} index @param {string} secret @param {{ preview?: string, certain?: boolean }} [more] */
  const add = (kind, index, secret, { preview = mask(secret), certain = false } = {}) => {
    const end = index + secret.length;
    if (taken.some(([from, to]) => index < to && end > from)) return;
    taken.push([index, end]);
    hits.push({ index, kind, preview, certain });
  };

  for (const match of text.matchAll(PRIVATE_KEY)) {
    // Code that merely mentions the header is no finding; key material has to follow it.
    const after = match.index + match[0].length;
    if (/[A-Za-z0-9+/]{32}/.test(text.slice(after, after + 400))) add('private-key', match.index, match[0], { preview: match[0], certain: true });
  }
  for (const { kind, re, strict } of FORMATS) {
    for (const match of text.matchAll(re)) {
      if (isPlaceholder(match[0]) || (strict && !looksRandom(match[0].slice(4)))) continue;
      add(kind, match.index, match[0], { certain: true });
    }
  }
  for (const match of text.matchAll(WEB_TOKEN)) {
    if (SAMPLE_WEB_TOKEN.test(match[0]) || isPlaceholder(match[0])) continue;
    add('json-web-token', match.index, match[0], { certain: !DOCUMENTATION.test(file) && isSignedToken(match[0]) });
  }
  for (const match of text.matchAll(AUTHORIZATION)) {
    const [all, , scheme, value] = match;
    if (scheme.toLowerCase() === 'basic' ? !isBasicLogin(value) : !isGenericSecret('', value)) continue;
    add('authorization-header', match.index + all.lastIndexOf(value), value);
  }
  for (const match of text.matchAll(URL_PASSWORD)) {
    const [all, scheme, user, password] = match;
    if (isPlaceholder(password) || COMMON_PASSWORD.test(password)) continue;
    add('password-in-url', match.index, all, { preview: `${scheme}://${user.slice(0, 20)}:••••@` });
  }
  for (const match of text.matchAll(QUOTED_ASSIGNMENT)) {
    if (isGenericSecret(match[1], match[3])) add('hard-coded-secret', match.index + match[0].lastIndexOf(match[3]), match[3]);
  }
  for (const match of text.matchAll(KEY_ASSIGNMENT)) {
    if (HARMLESS_KEY.test(match[1]) || !isGenericSecret(match[1], match[3])) continue;
    add('hard-coded-secret', match.index + match[0].lastIndexOf(match[3]), match[3]);
  }
  if (BARE_VALUE_FILE.test(file)) {
    for (const match of text.matchAll(BARE_ASSIGNMENT)) {
      if (isGenericSecret(match[1], match[2])) add('hard-coded-secret', match.index + match[0].lastIndexOf(match[2]), match[2]);
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

/**
 * Whether a three-part token could really open something: it decodes, its signature has the size that its algorithm
 * gives, and it was not signed with a word from a tutorial.
 * @param {string} token
 */
function isSignedToken(token) {
  const [head, body, signature] = token.split('.');
  try {
    const { alg } = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof alg !== 'string' || payload === null || typeof payload !== 'object' || !Object.hasOwn(SIGNATURE_SIZE, alg)) return false;
    if (!SIGNATURE_SIZE[alg](Buffer.from(signature, 'base64url').length)) return false;
    if (!alg.startsWith('HS')) return true;
    return !SAMPLE_SIGNING_KEYS.some((key) => createHmac(`sha${alg.slice(2)}`, key).update(`${head}.${body}`).digest('base64url') === signature);
  } catch {
    return false;
  }
}

/** @param {string} value */
function isPlaceholder(value) {
  return PLACEHOLDER.test(value) || REFERENCE.test(value);
}

/** @param {string} name of the variable or property, '' when there is none @param {string} value */
function isGenericSecret(name, value) {
  if (isPlaceholder(value) || /:\/\/|^\.{0,2}\//.test(value)) return false; // URLs and paths
  if (UUID.test(value) || (HASH_NAME.test(name) && PLAIN_HASH.test(value))) return false;
  return looksRandom(value);
}

/** Whether a Basic value holds `user:password` with a password that is not an example. @param {string} value */
function isBasicLogin(value) {
  if (!/^[A-Za-z\d+/]+={0,2}$/.test(value)) return false;
  const [, password] = /^[^:\0-\x1f]*:([^\0-\x1f]{4,})$/.exec(Buffer.from(value, 'base64').toString('utf8')) ?? [];
  return password !== undefined && !isPlaceholder(password) && !COMMON_PASSWORD.test(password);
}

/** Whether the kind says where a credential is from: the prefix of a provider, a private key. @param {string} kind */
export function identifiesItself(kind) {
  return kind === 'private-key' || FORMATS.some((format) => format.kind === kind);
}

/** What stands in front of a value that is meant to be seen. */
const PUBLIC_LABEL = /\b(?:address|wallet|iban|bic|account|place[ _-]?id|\w*[ _-]id|number|no\.?|reference|order|tracking|hash|commit|version|isbn|vat|public key|site key|measurement|property|video|channel|playlist|embed)\W{0,3}(?:is|are|=|:)?\W{0,3}$/i;
const SECRET_LABEL = /key|token|secret|passw|pwd|credential|auth/i;

/**
 * Values in a person's own words that look like generated credentials, whatever they are called there. Links, and
 * identifiers that are labelled as such, are meant to be used openly and are left out.
 * @param {string} text
 * @returns {string[]}
 */
export function randomValuesIn(text) {
  /** @type {Set<string>} */
  const values = new Set();
  for (const { 0: word, index } of text.matchAll(/[^\s"'\x60<>(),;|\[\]{}]{14,2000}/g)) {
    if (/^(?:https?:\/\/|www\.)/i.test(word)) {
      // Of a link only a parameter that says it is secret counts.
      for (const [, name, value] of word.matchAll(/[?&#]([\w.-]{1,60})=([^&#]{14,2000})/g)) {
        if (SECRET_LABEL.test(name) && isGenericSecret(name, value)) values.add(value);
      }
      continue;
    }
    const [, name = '', value = ''] = /^(?:([\w.-]{1,80})(?:=|:))?(.*?)[.!?:]*$/.exec(word) ?? [];
    const before = `${text.slice(Math.max(0, index - 40), index)}${name}`;
    if (value.includes('@') || !isGenericSecret('', value)) continue;
    if (PUBLIC_LABEL.test(name === '' ? before : `${before}:`) && !SECRET_LABEL.test(before.slice(-25))) continue;
    values.add(value);
  }
  return [...values];
}

/** The words that make a value a credential, at the end of a name or on their own: `weather key`, `API_TOKEN`, `mapsKey`. */
const SECRET_WORD = String.raw`(?:(?<![a-z])key|api[ _-]?key|token|pass(?:word|phrase|code)|passwort|pwd|secret|credential)s?`;
/** `my key is …`, `API_KEY=…`, `"token": "…"`, `the key for the weather service is …` */
const LABEL_BEFORE = new RegExp(String.raw`${SECRET_WORD}["'\x60]*(?:\s+(?:for|of|from|to)(?:\s+[\w.'’-]{1,30}){1,5}?)?(?:\s*\([^()]{0,60}\))?\s*(?:is|are|was|=|:|:=|=>|->|→)?\s*["'\x60(<\[]*$`, 'i');
const CAMEL_LABEL_BEFORE = /[a-z\d]Key["'\x60]*\s*[=:]\s*["'\x60]*$/;
/** `… is my weather key`, `… (token)` */
const LABEL_AFTER = new RegExp(String.raw`^["'\x60)>\]]*\s*(?:(?:is|as)\s+(?:(?:my|our|the|an?)\s+)?(?:[\w-]{1,30}\s+){0,2}|\(\s*)${SECRET_WORD}`, 'i');
const PUBLIC_KEY_BEFORE = /\b(?:public|site|publishable|primary|foreign|cache|sort)[ _-]?keys?\b[^.!?\n]{0,60}$/i;
/** Meant to be seen, whatever it is called: the address of a contract or wallet (a private key is longer), a publishable key. */
const PUBLIC_VALUE = /^(?:0x[\da-f]{40}|pk_(?:live|test)_[A-Za-z\d]+)$/i;
/** Words that introduce an example, close in front of the value. Somebody who writes "my key" does not mean an example. */
const EXAMPLE_BEFORE = /(?:\b(?:for (?:example|instance)|such as|like(?! to\b)|examples?|samples?|gives?|becomes?|returns?|(?:turns?|converted) into|results? in|in the form(?: of)?|looks like|beispiel)\b|\be\.?\s?g\.|\bz\.\s?b\.)((?:(?![;!?\n]).){0,40})$/i;
/** Shorter values beside such a word are as often a sample as a credential. */
const MIN_LABELLED_CHARS = 20;

/**
 * The generated-looking values in a request, sorted by what is known about them.
 * @param {string} text
 * @returns {{ credentials: string[], doubtful: string[], examples: string[] }} `credentials`: the person has written
 *   "key", "token", "password" or "secret" directly beside the value; `examples`: it is introduced as an example;
 *   `doubtful`: neither
 */
export function valuesInRequest(text) {
  const sorted = { credentials: /** @type {string[]} */ ([]), doubtful: /** @type {string[]} */ ([]), examples: /** @type {string[]} */ ([]) };
  const labelled = [...text.matchAll(/[^\s"'\x60<>(),;|\[\]{}]{20,2000}/g)].flatMap(({ 0: word }) => {
    if (/^(?:https?:\/\/|www\.)/i.test(word) || /@[\w-]+\.\w/.test(word)) return [];
    const value = /^(?:[\w.-]{1,80}(?:=|:))?(.*?)[.!?:]*$/.exec(word)?.[1] ?? '';
    return value.length >= MIN_LABELLED_CHARS && looksRandom(value) && !isPlaceholder(value) && !/:\/\/|^\.{0,2}\//.test(value) ? [value] : [];
  });
  for (const value of new Set([...labelled, ...randomValuesIn(text)])) {
    const isGeneric = randomValuesIn(text).includes(value);
    /** @type {'credentials' | 'doubtful' | 'examples' | null} */
    let sort = isGeneric ? 'doubtful' : null;
    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + value.length)) {
      const before = text.slice(Math.max(0, at - 160), at);
      const introduced = EXAMPLE_BEFORE.exec(before);
      const isExample = introduced !== null && !/\b(?:my|our)\b/i.test(introduced[1]);
      const isNamed = LABEL_BEFORE.test(before) || CAMEL_LABEL_BEFORE.test(before) || LABEL_AFTER.test(text.slice(at + value.length, at + value.length + 120));
      if (value.length >= MIN_LABELLED_CHARS && isNamed && !isExample && !PUBLIC_VALUE.test(value) && !PUBLIC_KEY_BEFORE.test(before)) {
        sort = 'credentials';
        break;
      }
      if (isExample) sort = 'examples';
    }
    if (sort) sorted[sort].push(value);
  }
  return sorted;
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

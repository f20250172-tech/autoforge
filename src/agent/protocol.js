// @ts-check
/**
 * Output protocol between AutoForge and code-writing models, and its tolerant parsers.
 *
 * Evidence behind the design is in docs/research/coding-agent-techniques.md. In short:
 *  - Code travels as plain text in a fenced block, never inside JSON.
 *  - Generation is ONE complete file per response: a path line, a fenced body, then `END_OF_FILE`.
 *    The body is everything between the FIRST fence-open line and the LAST fence-close line before the
 *    sentinel, so fences inside the file (README samples, template strings) are harmless.
 *  - Edits use SEARCH/REPLACE blocks and are applied only on exactly one match (exact → normalised →
 *    uniformly re-indented). There is no edit-distance guessing: a wrong fuzzy apply silently corrupts a file,
 *    a refusal costs one retry.
 *  - Parse leniently, verify strictly: a truncated or ambiguous response is reported, never written to disk.
 */
import { stripThink } from '../llm/text.js';

export const END_SENTINEL = 'END_OF_FILE';
/** Starts an answer that is no file: the model holds that a test contradicts the specification. */
export const TEST_DISPUTE = 'TEST_CONTRADICTS_SPEC';

const FILE_OPEN = /^[ \t]*={3,}[ \t]*FILE:[ \t]*(.+?)[ \t]*={3,}[ \t]*$/;
const FILE_CLOSE = /^[ \t]*={3,}[ \t]*END[ \t_]?FILE[ \t]*={3,}[ \t]*$/;
const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})[\w.+-]*[ \t]*$/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

/**
 * Normalise a model-supplied path to a project-relative POSIX path; null when unsafe or junk.
 * (The file system layer still confines every write with resolveInside.)
 * @param {unknown} raw
 * @returns {string | null}
 */
export function cleanPath(raw) {
  let p = String(raw ?? '')
    .trim()
    .replace(/^(?:[-*>]\s+)?(?:(?:file|path|filename)\s*[:=]\s*)?/i, '')
    .replace(/^[`*"'#\s]+|[`*"':\s]+$/g, '')
    .replace(/\\/g, '/');
  p = p.replace(/^\.\//, '');
  if (!p || p.length > 200 || /[\0<>|?*\s]/.test(p)) return null;
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..')) return null;
  return p;
}

/**
 * Strip ONE wrapping markdown fence if (and only if) the block is wrapped in a matching pair.
 * @param {string[]} lines
 * @returns {string[]}
 */
export function unwrapFence(lines) {
  let a = 0;
  let b = lines.length - 1;
  while (a <= b && lines[a].trim() === '') a++;
  while (b >= a && lines[b].trim() === '') b--;
  if (b - a < 1) return lines.slice(a, b + 1);
  const open = FENCE_OPEN.exec(lines[a]);
  const close = FENCE_CLOSE.exec(lines[b]);
  if (open && close && close[1][0] === open[1][0] && close[1].length >= open[1].length) return lines.slice(a + 1, b);
  return lines.slice(a, b + 1);
}

/**
 * @typedef {{ ok: true, path: string, content: string, warnings: string[] }} SingleFileOk
 * @typedef {{ ok: false, reason: 'truncated' | 'no-fence' | 'path-mismatch' | 'empty', path?: string | null, partial?: string }} SingleFileFail
 */

/**
 * Parse the single-file response shape:
 *
 *     src/db.js
 *     ```js
 *     …the COMPLETE file…
 *     ```
 *     END_OF_FILE
 *
 * @param {unknown} text raw model output
 * @param {{ expectedPath?: string, finishReason?: string }} [options] `finishReason` is the API finish reason;
 *   `length` always means truncated.
 * @returns {SingleFileOk | SingleFileFail}
 */
export function parseSingleFile(text, options = {}) {
  const { expectedPath, finishReason = 'stop' } = options;
  const lines = stripThink(text).replace(/\r\n/g, '\n').split('\n');
  const open = lines.findIndex((l) => FENCE_OPEN.test(l));
  if (open === -1) return { ok: false, reason: 'no-fence' };
  /** @type {string | null} */
  let named = null;
  for (let k = open - 1; k >= Math.max(0, open - 3) && !named; k--) {
    if (lines[k].trim()) named = cleanPath(lines[k]);
  }
  const sentinelAt = lines.findLastIndex((l) => l.trim().replace(/[`*#]/g, '') === END_SENTINEL);
  const lastLine = sentinelAt === -1 ? lines.length - 1 : sentinelAt - 1;
  let close = -1;
  for (let k = lastLine; k > open; k--) {
    if (FENCE_CLOSE.test(lines[k])) {
      close = k;
      break;
    }
  }
  /** @param {number} to */
  const body = (to) => lines.slice(open + 1, to).join('\n');
  if (finishReason === 'length' || close === -1 || (sentinelAt === -1 && finishReason !== 'stop')) {
    return {
      ok: false,
      reason: 'truncated',
      path: named ?? expectedPath ?? null,
      partial: body(close === -1 ? lines.length : close),
    };
  }
  /** @type {string[]} */
  const warnings = [];
  if (sentinelAt === -1) warnings.push('END_OF_FILE sentinel missing (accepted: clean stop and closed fence)');
  const path = expectedPath ?? named;
  if (expectedPath && named && named !== expectedPath) {
    if (named.split('/').pop() !== expectedPath.split('/').pop()) return { ok: false, reason: 'path-mismatch', path: named };
    warnings.push(`model wrote path "${named}", expected "${expectedPath}" (same file name; using the expected path)`);
  }
  if (!path) return { ok: false, reason: 'path-mismatch', path: null };
  const content = body(close).replace(/\s+$/, '');
  if (content === '') return { ok: false, reason: 'empty', path };
  return { ok: true, path, content: `${content}\n`, warnings };
}

/**
 * Whether the answer is a dispute (`TEST_CONTRADICTS_SPEC: <reason>`) in place of a file.
 * @param {unknown} text raw model output
 * @returns {string | null} the reason ('' when none was given), null when the answer is something else
 */
export function parseDispute(text) {
  const lines = stripThink(text).split(/\r?\n/);
  const at = lines.findIndex((line) => line.replace(/^[\s`*#>-]+/, '').startsWith(TEST_DISPUTE));
  // Behind a complete file the words are a remark; the file is what counts.
  if (at === -1 || lines.slice(0, at).filter((line) => FENCE_OPEN.test(line)).length > 1) return null;
  const first = lines[at].slice(lines[at].indexOf(TEST_DISPUTE) + TEST_DISPUTE.length);
  return [first, ...lines.slice(at + 1)]
    .filter((line) => !FENCE_OPEN.test(line) && line.trim() !== END_SENTINEL)
    .join(' ').replace(/\s+/g, ' ').replace(/^[\s:`*-]+/, '').trim().slice(0, 1_000);
}

/**
 * Multi-file variant for batches of small files:
 *
 *     === FILE: path ===
 *     …content…
 *     === END FILE ===
 *
 * A block without its END marker is reported as truncated and not returned as a file.
 * @param {unknown} text
 * @returns {{ files: Array<{ path: string, content: string }>, truncated: { path: string, partial: string } | null, errors: string[] }}
 */
export function parseFileBlocks(text) {
  const lines = stripThink(text).replace(/\r\n/g, '\n').split('\n');
  /** @type {Array<{ path: string, content: string }>} */
  const files = [];
  /** @type {string[]} */
  const errors = [];
  /** @type {{ path: string | null, body: string[] } | null} */
  let cur = null;
  for (const line of lines) {
    const open = FILE_OPEN.exec(line);
    if (open && !FILE_CLOSE.test(line)) {
      if (cur) errors.push(`missing END FILE before "${open[1]}" (block ${cur.path} discarded)`);
      const path = cleanPath(open[1]);
      if (!path) errors.push(`unsafe or empty path: ${open[1]}`);
      cur = { path, body: [] };
      continue;
    }
    if (cur && FILE_CLOSE.test(line)) {
      if (cur.path) {
        const body = unwrapFence(cur.body);
        files.push({ path: cur.path, content: `${body.join('\n').replace(/\s+$/, '')}\n` });
      }
      cur = null;
      continue;
    }
    if (cur) cur.body.push(line);
  }
  const truncated = cur && cur.path ? { path: cur.path, partial: cur.body.join('\n') } : null;
  return { files, truncated, errors };
}

const SR_HEAD = /^<{5,9} SEARCH>?\s*$/;
const SR_DIV = /^={5,9}\s*$/;
const SR_TAIL = /^>{5,9} REPLACE\s*$/;

/**
 * Parse SEARCH/REPLACE edit blocks:
 *
 *     path/to/file.js
 *     <<<<<<< SEARCH
 *     exact existing lines
 *     =======
 *     replacement lines
 *     >>>>>>> REPLACE
 *
 * The file name may sit up to three lines above the block (inside or outside a fence); a block without one
 * reuses the previous block's file. A cut-off block is an error, never a partial edit.
 * @param {unknown} text
 * @returns {{ edits: Array<{ path: string, search: string, replace: string }>, error: string | null }}
 */
export function parseSearchReplace(text) {
  const lines = stripThink(text).replace(/\r\n/g, '\n').split('\n');
  /** @type {Array<{ path: string, search: string, replace: string }>} */
  const edits = [];
  let i = 0;
  /** @type {string | null} */
  let lastPath = null;
  while (i < lines.length) {
    if (!SR_HEAD.test(lines[i].trim())) {
      i++;
      continue;
    }
    /** @type {string | null} */
    let path = null;
    for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
      const cand = lines[k].replace(/^[ \t]*(`{3,}|~{3,})/, '').trim();
      if (cand && (cand.includes('.') || cand.includes('/'))) {
        path = cleanPath(cand);
        if (path) break;
      }
      if (!FENCE_OPEN.test(lines[k]) && lines[k].trim() !== '') break;
    }
    path = path || lastPath;
    /** @type {string[]} */
    const search = [];
    /** @type {string[]} */
    const replace = [];
    i++;
    while (i < lines.length && !SR_DIV.test(lines[i].trim())) search.push(lines[i++]);
    if (i >= lines.length) return { edits, error: 'Expected ======= after the SEARCH lines (block cut off?)' };
    i++;
    while (i < lines.length && !SR_TAIL.test(lines[i].trim())) replace.push(lines[i++]);
    if (i >= lines.length) return { edits, error: 'Expected >>>>>>> REPLACE (block cut off?)' };
    i++;
    if (!path) return { edits, error: 'Missing file name before <<<<<<< SEARCH' };
    lastPath = path;
    edits.push({ path, search: search.join('\n'), replace: replace.join('\n') });
  }
  return { edits, error: null };
}

/** @type {Record<string, string>} */
const NORM_MAP = {
  '\u201C': '"',
  '\u201D': '"',
  '\u2018': "'",
  '\u2019': "'",
  '\u00A0': ' ',
  '\u2013': '-',
  '\u2014': '-',
};
/** @param {string} s */
const normLine = (s) => s.replace(/[\u201C\u201D\u2018\u2019\u00A0\u2013\u2014]/g, (c) => NORM_MAP[c]).replace(/\s+$/, '');

/**
 * @param {string[]} hay
 * @param {string[]} needle
 * @param {(a: string, b: string) => boolean} eq
 * @returns {number[]}
 */
function findAll(hay, needle, eq) {
  /** @type {number[]} */
  const hits = [];
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (!eq(hay[i + j], needle[j])) {
        ok = false;
        break;
      }
    }
    if (ok) hits.push(i);
  }
  return hits;
}

/**
 * Most similar window by line overlap. Only used for the "did you mean" hint, never applied automatically.
 * @param {string[]} fileLines
 * @param {string[]} searchLines
 * @param {number} [pad]
 * @returns {{ score: number, startLine: number, text: string } | null}
 */
export function closestWindow(fileLines, searchLines, pad = 3) {
  const want = new Set(searchLines.map((l) => l.trim()).filter(Boolean));
  let best = { score: 0, at: -1 };
  for (let i = 0; i + searchLines.length <= fileLines.length; i++) {
    let s = 0;
    for (let j = 0; j < searchLines.length; j++) if (want.has(fileLines[i + j].trim())) s++;
    const score = s / Math.max(1, searchLines.length);
    if (score > best.score) best = { score, at: i };
  }
  if (best.at < 0 || best.score < 0.6) return null;
  const from = Math.max(0, best.at - pad);
  const to = Math.min(fileLines.length, best.at + searchLines.length + pad);
  return { score: best.score, startLine: from + 1, text: fileLines.slice(from, to).join('\n') };
}

/**
 * @typedef {{ ok: true, content: string, strategy: 'exact' | 'normalized' | 'indent' | 'create' }} EditOk
 * @typedef {{ ok: false, reason: string, hint: string | null }} EditFail
 */

/**
 * Apply one SEARCH/REPLACE edit. Every rung of the ladder requires EXACTLY ONE match.
 * Preserves the file's line endings. `$` sequences in the replacement are literal.
 * @param {string} original
 * @param {string} search
 * @param {string} replace
 * @returns {EditOk | EditFail}
 */
export function applyEdit(original, search, replace) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const file = original.replace(/\r\n/g, '\n').split('\n');
  let s = search.replace(/\r\n/g, '\n').split('\n');
  const r = replace.replace(/\r\n/g, '\n').split('\n');
  while (s.length > 1 && s[0].trim() === '') s = s.slice(1);
  while (s.length > 1 && s[s.length - 1].trim() === '') s = s.slice(0, -1);
  if (s.join('').trim() === '') {
    if (original.trim() !== '') return { ok: false, reason: 'empty SEARCH on a non-empty file', hint: null };
    return { ok: true, content: r.join(eol), strategy: 'create' };
  }
  if (search === replace) return { ok: false, reason: 'SEARCH and REPLACE are identical', hint: null };
  /**
   * @param {number} at @param {string[]} repl @param {'exact' | 'normalized' | 'indent'} strategy
   * @returns {EditOk}
   */
  const done = (at, repl, strategy) => ({
    ok: true,
    strategy,
    content: [...file.slice(0, at), ...repl, ...file.slice(at + s.length)].join(eol),
  });
  /** @type {Array<['exact' | 'normalized' | 'indent', (a: string, b: string) => boolean]>} */
  const rungs = [
    ['exact', (a, b) => a === b],
    ['normalized', (a, b) => normLine(a) === normLine(b)],
    ['indent', (a, b) => normLine(a).trimStart() === normLine(b).trimStart()],
  ];
  for (const [strategy, eq] of rungs) {
    const hits = findAll(file, s, eq);
    if (hits.length > 1) {
      return {
        ok: false,
        reason: `SEARCH matches ${hits.length} places (${strategy}); include more surrounding lines so it is unique`,
        hint: null,
      };
    }
    if (hits.length === 1) {
      if (strategy !== 'indent') return done(hits[0], r, strategy);
      // The model shifted indentation uniformly: re-base REPLACE on the file's indentation.
      const firstIdx = Math.max(0, s.findIndex((l) => l.trim() !== ''));
      const fileIndent = (/^[ \t]*/.exec(file[hits[0] + firstIdx]) ?? [''])[0];
      const searchIndent = (/^[ \t]*/.exec(s[firstIdx]) ?? [''])[0];
      /** @param {string} l */
      const fix = (l) => {
        if (l.trim() === '') return l;
        if (l.startsWith(searchIndent)) return fileIndent + l.slice(searchIndent.length);
        return fileIndent + l.trimStart();
      };
      return done(hits[0], r.map(fix), strategy);
    }
  }
  const near = closestWindow(file, s);
  return {
    ok: false,
    reason: 'SEARCH block does not match the file (it must reproduce existing lines exactly)',
    hint: near ? `Did you mean these lines (starting at line ${near.startLine})?\n${near.text}` : null,
  };
}

/**
 * Detect "lazy" placeholders (elided code, TODO stubs). The phrase list is deliberately narrow so legitimate
 * comments such as "spread the rest of the arguments" do not match. Callers treat a hit as a reason for one
 * targeted retry, not as proof of failure.
 * @param {string} code
 * @returns {Array<{ line: number, text: string, rule: string }>}
 */
export function findPlaceholders(code) {
  /** @type {Array<[string, RegExp]>} */
  const rules = [
    ['elision-comment', /^\s*(\/\/|#|\/\*|\*|<!--)\s*\.{3}.*$|^\s*(\/\/|#|\/\*|\*|<!--).*\.{3}\s*(\*\/|-->)?\s*$/],
    [
      'rest-of',
      /(\/\/|#|\/\*|<!--).*\b(rest of (the |this |your )?(code|file|functions?|implementation|class|methods?|logic|component|page|content|routes?|handlers?|styles?|script|module|html|css|app)|omitted (for (brevity|clarity)|here)|(remains?|stays?) (unchanged|the same|as (is|before))|same as (before|above|previous)|(code|logic|implementation|content|markup|styles?|handlers?|routes?|functions?|methods?) (goes|go) here|(your|the) (code|logic|implementation) here|implement (this|me|later|here)|to be implemented|not (yet )?implemented yet)\b/i,
    ],
    ['todo', /(\/\/|#|\/\*|<!--)\s*(TODO|FIXME|XXX|PLACEHOLDER|STUB)\b/],
    ['not-implemented', /throw new Error\(\s*['"`](not implemented|todo|unimplemented)/i],
    ['bare-ellipsis', /^\s*\.{3}\s*$/],
  ];
  /** @type {Array<{ line: number, text: string, rule: string }>} */
  const hits = [];
  code.split('\n').forEach((text, idx) => {
    for (const [rule, re] of rules) {
      if (re.test(text)) {
        hits.push({ line: idx + 1, text: text.trim().slice(0, 160), rule });
        break;
      }
    }
  });
  return hits;
}

/**
 * Regex-level export surface of an ES module: the real signatures of an already-written file, fed to later
 * generation calls instead of the model's memory of the plan.
 * @param {string} source
 * @returns {string[]}
 */
export function exportSurface(source) {
  /** @type {string[]} */
  const out = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^export\s+(default\s+)?(async\s+)?(function\s*\*?|class|const|let|var)\s*([A-Za-z_$][\w$]*)?/.exec(lines[i]);
    if (m) {
      let sig = lines[i];
      if (/function/.test(m[3])) {
        let depth = 0;
        let started = false;
        let buf = '';
        for (let k = i; k < Math.min(lines.length, i + 12) && !(started && depth === 0); k++) {
          for (const ch of lines[k]) {
            if (started && depth === 0) break;
            buf += ch;
            if (ch === '(') {
              depth++;
              started = true;
            } else if (ch === ')') depth--;
          }
          if (!(started && depth === 0)) buf += ' ';
        }
        sig = buf.replace(/\s+/g, ' ').trim();
      } else if (m[3] === 'class') {
        sig = lines[i].replace(/\s*\{\s*$/, '').trim();
      } else {
        const isFn = /=\s*(async\s*)?(\(|function|[A-Za-z_$][\w$]*\s*=>)/.test(lines[i]);
        sig = lines[i].replace(/\s*=\s*[\s\S]*$/, '').trim() + (isFn ? ' = <function>' : '');
      }
      out.push(sig);
      continue;
    }
    if (/^export\s*\{([^}]*)\}(\s*from\s*['"][^'"]+['"])?/.test(lines[i])) out.push(lines[i].trim().replace(/;$/, ''));
  }
  return out;
}

/**
 * Static import audit for zero-dependency projects: returns every module specifier that is not `node:*`,
 * relative, or explicitly allowed (also catches bare `fs`, dynamic `import()` and `require`).
 * @param {string} source
 * @param {{ allow?: string[] }} [options]
 * @returns {string[]}
 */
export function auditImports(source, options = {}) {
  const allow = options.allow ?? [];
  /** @type {string[]} */
  const bad = [];
  const re =
    /(?:^|[\s;])(?:import\s+(?:[^'"()]*?\s+from\s+)?|export\s+[^'"]*?\s+from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(source))) {
    const spec = m[1];
    if (spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../') || allow.includes(spec)) continue;
    bad.push(spec);
  }
  return [...new Set(bad)];
}

/**
 * Relative import specifiers of a module (used to check that every imported project file exists).
 * @param {string} source
 * @returns {string[]}
 */
export function relativeImports(source) {
  /** @type {string[]} */
  const found = [];
  const re =
    /(?:^|[\s;])(?:import\s+(?:[^'"()]*?\s+from\s+)?|export\s+[^'"]*?\s+from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
  let m;
  while ((m = re.exec(source))) found.push(m[1]);
  return [...new Set(found)];
}

/**
 * Drop a possibly half-written last line of a truncated body.
 * @param {string} partial
 * @param {number} [tail] how many trailing lines to quote back to the model
 * @returns {{ kept: string, lastLines: string }}
 */
export function cutToLastCompleteLine(partial, tail = 12) {
  const all = partial.replace(/\r\n/g, '\n').split('\n');
  if (all.length > 1) all.pop();
  return { kept: all.join('\n'), lastLines: all.slice(-tail).join('\n') };
}

/** Fence lines in a text; an odd number means that a code sample inside it is still open. @param {string[]} lines */
const countFences = (lines) => lines.filter((l) => FENCE_OPEN.test(l)).length;

/** How many of the first lines must be the same for a continuation to be the file from its start. */
const RESTART_LINES = 3;
/** Sentences to the reader, which models put in front of a continuation or write in place of one. */
const TO_THE_READER = new RegExp([
  "^(?:i(?:'|’)?m sorry|i am sorry|sorry[,.!]|i apologi[sz]e|apologies[,.!]|unfortunately,? i\\b|i (?:cannot|can(?:'|’)t|don(?:'|’)t) )",
  '^(?:sure|certainly|of course|okay|ok|understood|absolutely)[,.!:]',
  "^(?:here(?:'|’)?s|here (?:is|are)|below is|this is|continuing(?: with| from)?|i(?:'|’)ll continue|let me continue|the following is)"
    + '\\b.{0,80}(?:\\b(?:rest|remaining|remainder|continu\\w*|(?:complete|full|whole|corrected) (?:file|code|page|version))\\b.{0,60}[:.]'
    + '|\\b(?:file|code)\\b.{0,60}:)\\s*$',
].join('|'), 'i');

/** @param {string[]} lines @returns {string[]} the first lines that are not blank, without space at their ends */
const firstLines = (lines) => lines.filter((l) => l.trim() !== '').slice(0, RESTART_LINES).map((l) => l.trimEnd());

/**
 * Join a truncated body with its continuation, removing a repeated overlap of up to `maxOverlap` lines and any
 * fence or sentinel the continuation carries. A continuation that starts with the first lines of the file is the
 * whole file again and replaces the first part.
 *
 * `complete` says whether the model finished the file: the continuation ends with the sentinel, or it closes the code
 * block that the first answer opened. A polite refusal does neither, and must not end up in the file. `prose` says
 * that the continuation starts with a sentence to the reader instead of the next line of the file; such a result is
 * never complete, because nobody can tell where the sentence ends and the file goes on.
 * @param {string} kept
 * @param {unknown} continuationText
 * @param {number} [maxOverlap]
 * @returns {{ content: string, overlap: number, complete: boolean, restarted: boolean, prose: boolean }}
 */
export function stitchContinuation(kept, continuationText, maxOverlap = 40) {
  let cont = stripThink(continuationText).replace(/\r\n/g, '\n').split('\n');
  const prev = kept.split('\n');
  const sentinelAt = cont.findLastIndex((l) => l.trim().replace(/[`*#]/g, '') === END_SENTINEL);
  if (sentinelAt !== -1) cont = cont.slice(0, sentinelAt);
  while (cont.length && cont[cont.length - 1].trim() === '') cont.pop();
  const closed = cont.length > 0 && FENCE_CLOSE.test(cont[cont.length - 1]);
  if (closed) cont.pop();

  // The whole file again, with or without the path line, an introduction and a code block of its own.
  const start = firstLines(prev);
  const from = cont.findIndex((l) => l.trim() !== '' && l.trimEnd() === start[0]);
  if (from !== -1 && start.join('').length >= 12 && firstLines(cont.slice(from)).every((l, i) => l === start[i])
    && firstLines(cont.slice(from)).length === start.length && isIntroduction(cont.slice(0, from))) {
    const body = cont.slice(from);
    return {
      content: `${body.join('\n').replace(/\s+$/, '')}\n`, overlap: 0, restarted: true, prose: false,
      complete: countFences(body) % 2 === 0 && (sentinelAt !== -1 || closed),
    };
  }

  const firstCode = cont.findIndex((l) => l.trim() !== '');
  const prose = firstCode !== -1 && TO_THE_READER.test(cont[firstCode].trim());
  if (firstCode !== -1 && FENCE_OPEN.test(cont[firstCode]) && (countFences(prev) + countFences(cont)) % 2 === 1) {
    cont = cont.slice(firstCode + 1); // the model opened the code block again
  }
  // Still one fence too many: the model wrote prose and then a block of its own, not the rest of this file.
  const balanced = (countFences(prev) + countFences(cont)) % 2 === 0;
  const complete = !prose && balanced && (sentinelAt !== -1 || closed);
  let overlap = 0;
  for (let k = Math.min(maxOverlap, prev.length, cont.length); k > 0; k--) {
    let same = true;
    for (let j = 0; j < k; j++) {
      if (prev[prev.length - k + j].trimEnd() !== cont[j].trimEnd()) {
        same = false;
        break;
      }
    }
    if (same) {
      overlap = k;
      break;
    }
  }
  const content = `${[...prev, ...cont.slice(overlap)].join('\n').replace(/\s+$/, '')}\n`;
  return { content, overlap, complete, restarted: false, prose };
}

/** Whether the lines before a repeated file are none of its own: blank, a path, a sentence, the start of the block. */
function isIntroduction(/** @type {string[]} */ lines) {
  const written = lines.filter((l) => l.trim() !== '');
  if (written.length === 0) return true;
  if (written.length > 4) return false;
  return FENCE_OPEN.test(written[written.length - 1]) || (written.length === 1 && cleanPath(written[0]) !== null)
    || written.every((l) => TO_THE_READER.test(l.trim()));
}

/**
 * Instructions appended to generation prompts. One worked example is included because weaker models follow an
 * example far more reliably than a description.
 * @param {string} examplePath a path with the same extension as the file being requested
 * @returns {string}
 */
export function singleFileInstructions(examplePath = 'src/example.js') {
  const lang = (examplePath.split('.').pop() ?? '').toLowerCase();
  return [
    'OUTPUT FORMAT — follow it exactly:',
    '1. First line: the file path, alone on its line.',
    '2. Then ONE fenced code block containing the COMPLETE file from its first line to its last line.',
    `3. Then a line containing only ${END_SENTINEL}`,
    'Write the whole file. Never abbreviate, never write "rest of the code", never leave TODOs or stubs.',
    'Do not add explanations after the sentinel.',
    '',
    'Example of the shape:',
    examplePath,
    '```' + lang,
    '(complete file content)',
    '```',
    END_SENTINEL,
  ].join('\n');
}

/**
 * Instructions for SEARCH/REPLACE edits.
 * @returns {string}
 */
export function editInstructions() {
  return [
    'OUTPUT FORMAT — one or more edit blocks, nothing else:',
    'path/to/file.ext',
    '<<<<<<< SEARCH',
    '(lines copied EXACTLY from the current file, enough of them to be unique)',
    '=======',
    '(the lines that replace them)',
    '>>>>>>> REPLACE',
    '',
    'Rules: SEARCH must match the current file character for character, including indentation.',
    'Keep each block small. Use several blocks for several places. Never use "..." to skip lines.',
  ].join('\n');
}

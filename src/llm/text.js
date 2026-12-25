// @ts-check
/**
 * Low-level helpers for text that comes out of a language model.
 * Rule of thumb used throughout AutoForge: parse leniently, verify strictly.
 */

/**
 * Remove leaked reasoning blocks (`<think>…</think>`) that some reasoning models emit inside content.
 * Also drops everything before a lone closing tag. Leading blank lines are removed, leading indentation is not
 * (it is significant for code and continuations).
 * @param {unknown} text
 * @returns {string}
 */
export function stripThink(text) {
  return splitThink(text).text;
}

/**
 * Like `stripThink`, but also says which blank lines stood before the visible answer. When an answer continues a
 * text that was cut off, these line breaks belong to the text: without them "…ends here." and "## Next heading"
 * would be joined into one line.
 * @param {unknown} text
 * @returns {{ text: string, leading: string }}
 */
export function splitThink(text) {
  const visible = String(text ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^[\s\S]*?<\/think>/i, (m) => (m.includes('<think>') ? m : ''));
  const leading = /^(?:[ \t]*\n)+/.exec(visible)?.[0] ?? '';
  return { text: visible.slice(leading.length), leading };
}

/**
 * Repairs that are safe to apply to "almost JSON" before parsing: smart quotes used as string delimiters,
 * `//` and block comments outside strings, and trailing commas before `}` / `]`.
 * Anything riskier (unquoted keys, single quotes, truncated tails) is NOT guessed.
 * @param {string} text
 * @returns {string}
 */
export function relaxJson(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '\u201C' || ch === '\u201D') {
      // A curly quote outside a string can only be a mistyped delimiter.
      inString = true;
      out += '"';
      // find the matching curly/straight closing quote and normalise it
      let j = i + 1;
      let body = '';
      for (; j < text.length; j++) {
        const c = text[j];
        if (c === '\u201C' || c === '\u201D' || c === '"') break;
        body += c === '\\' ? '\\\\' : c;
      }
      out += body.replace(/\n/g, '\\n') + '"';
      inString = false;
      i = j;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
      continue;
    }
    if (ch === ',') {
      // trailing comma: skip it when the next non-space character closes a container
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Extract one JSON value from model output. Ladder: whole text → fenced block → longest `{…}` / `[…]` slice,
 * each tried as-is and then with `relaxJson`. Returns `undefined` when nothing parses (never guesses a
 * truncated value).
 * @param {unknown} text
 * @returns {unknown}
 */
export function extractJson(text) {
  const t = stripThink(text).trim();
  if (t === '') return undefined;
  /** @param {string} s @returns {{ v: unknown } | null} */
  const tryParse = (s) => {
    try {
      return { v: JSON.parse(s) };
    } catch {
      try {
        return { v: JSON.parse(relaxJson(s)) };
      } catch {
        return null;
      }
    }
  };
  let r = tryParse(t);
  if (r) return r.v;
  const fenceRe = /```(?:json|jsonc|json5)?[ \t]*\n?([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRe.exec(t))) {
    r = tryParse(m[1].trim());
    if (r) return r.v;
  }
  /** @type {string[]} */
  const slices = [];
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ]) {
    const a = t.indexOf(open);
    const b = t.lastIndexOf(close);
    if (a !== -1 && b > a) slices.push(t.slice(a, b + 1));
  }
  slices.sort((x, y) => y.length - x.length);
  for (const s of slices) {
    r = tryParse(s);
    if (r) return r.v;
  }
  return undefined;
}

/**
 * Trim a command / test log for a repair prompt: drop runtime-internal stack frames and experimental-feature
 * warnings, collapse blank runs, keep head and tail within the budget.
 * @param {unknown} log
 * @param {number} [maxChars]
 * @returns {string}
 */
export function trimLog(log, maxChars = 6000) {
  const kept = String(log ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => !/^\s*(at\s+)?.*\(?node:internal\//.test(l) && !/ExperimentalWarning|--trace-warnings/.test(l));
  const s = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length <= maxChars) return s;
  const head = Math.floor(maxChars * 0.5);
  const tail = maxChars - head;
  return `${s.slice(0, head)}\n[… ${s.length - maxChars} characters omitted …]\n${s.slice(-tail)}`;
}

/**
 * Conservative token estimate (about 3.6 characters per token for mixed prose and code, rounded up).
 * Used for budgeting only; real usage comes from the provider when it reports it.
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 3.6);
}

/**
 * @param {Array<{ content: string }>} messages
 * @returns {number}
 */
export function estimateMessagesTokens(messages) {
  let total = 0;
  for (const m of messages) total += estimateTokens(m.content) + 4;
  return total;
}

// @ts-check
/**
 * The structure of a statement test: every assertion, and every wait or action on a page, runs whenever the test runs,
 * and an error that one of them throws ends the test. A test with a check that is caught or left out passes although the
 * statement is false, and nothing that is measured while it runs can tell that from an honest one.
 *
 * From each check the way out is followed, bracket by bracket, up to the test or to a helper function of the file. Then
 * the calls of that helper are followed in the same way, and so is a function that is given to a helper of the file: where
 * the helper calls it.
 *
 * A loop is always accepted here, although it may have nothing to go through. Whether each check has run is measured
 * (`check-watch.js`).
 */
import { lineAt } from '../js-text.js';

/** @typedef {import('../js-structure.js').Structure} Structure */
/** @typedef {{ spec: string, clause: string, at: number }} Import */
/**
 * @typedef {{ at: number, end: number, what: string, kind: 'assertion' | 'page' | 'helper', blocks: Set<number> }} Check
 *   `at`, `end`: from its first letter to its bracket; `blocks`: the braces it was found to stand in
 */
/** @typedef {{ start: number, end: number, line: number, what: string, loop: number | null }} Written `loop`: line of the loop around it */
/** @typedef {{ name?: string, declared?: number, problem?: string }} WayOut `name`: of the helper function it ends in; neither: it always runs */

const HOOKS = ['before', 'after', 'beforeEach', 'afterEach'];
const RUNNER_METHODS = new Set(['test', 'it', ...HOOKS]);
const LOOPS = new Set(['forEach', 'map', 'flatMap']);
const EXPECTS_FAILURE = new Set(['throws', 'rejects']);
const WAITS = /\.waitFor(?:Text|TextGone|Visible|Hidden)\(\)$/;
/** It fails whenever it runs, so in an honest test it does not. */
const ALWAYS_FAILS = /(?:^|\.)fail\(\)$/;
/** No other object has these; the rest could be a method of a list or a text. */
const ONLY_OF_PAGES = 'waitFor(?:Text|TextGone|Visible|Hidden)|click|signInAsOwner';
const OF_PAGES = `${ONLY_OF_PAGES}|fill|select|check|open`;
const MOST = 6;

const ASSERT_FIRST = 'Send the request, assert the status first, then the field, each directly in the test';
const HOW = {
  assertion: ASSERT_FIRST,
  page: 'Do every step on the page directly in the test, one after the other, and then wait for what the person must see',
  helper: ASSERT_FIRST,
};
const LET_IT_FAIL = 'A check that fails must end the test';

const escaped = (/** @type {Iterable<string>} */ names) => [...names].map((name) => name.replaceAll('$', '\\$').replaceAll('.', '\\s*\\.\\s*')).join('|');

/** The names under which the file has node:assert itself, and single functions of it. @param {Import[]} imports */
function assertNames(imports) {
  const names = { whole: new Set(), single: new Set() };
  for (const { clause } of imports.filter(({ spec }) => /^(?:node:)?assert(?:\/strict)?$/.test(spec))) {
    const [braces = ''] = /\{[^}]*\}/.exec(clause) ?? [];
    for (const [, name] of clause.replace(braces, '').replace(/\bfrom\s*$/, '').matchAll(/(?:\*\s*as\s+)?([\w$]+)/g)) names.whole.add(name);
    for (const [, name, alias = name] of braces.matchAll(/([\w$]+)(?:\s+as\s+([\w$]+))?/g)) {
      if (name === 'default' || name === 'strict') names.whole.add(alias);
      else if (/^[a-z]/.test(name)) names.single.add(alias);
    }
  }
  return names;
}

/**
 * @param {Structure} source @param {Import[]} imports of the file
 * @returns {{ problems: string[], written: Written[] }} `problems`: what in a statement test may be left out or hide a
 *   failure, in sentences for the model that wrote it, empty when every check runs and counts; `written`: every assertion
 *   and every wait on a page that has to run
 */
export function readChecks(source, imports) {
  const { code, pair, parent, around, isChoice, expressionEnd, scopeOf } = source;
  const line = (/** @type {number} */ at) => `line ${lineAt(source.source, at)}`;
  const { whole, single } = assertNames(imports);
  const pages = new Set(['page', ...[...code.matchAll(/([\w$]+)\s*=\s*await\s+(?:[\w$]+|\([^;]*?\))\s*\.\s*open\s*\(/g)].map((match) => match[1])]);
  const runners = new Set(['test', 'it', ...HOOKS, ...imports.filter(({ spec }) => /^(?:node:)?test$/.test(spec))
    .flatMap(({ clause }) => [...clause.matchAll(/[\w$]+/g)].map(([name]) => name))]);
  /** @type {Map<number, string>} by position, so that they come in the order of the file */
  const problems = new Map();
  const add = (/** @type {number} */ at, /** @type {string} */ text) => { if (!problems.has(at)) problems.set(at, `${line(at)}: ${text}`); };
  const isImport = (/** @type {number} */ at) => imports.some((one) => at >= one.at && at < one.at + 6 + one.clause.length);
  /** The word that ends in front of a position. @param {number} at */
  const wordBefore = (at) => /(?<![\w$.])[\w$]+$/.exec(code.slice(Math.max(0, at - 40), at).trimEnd())?.[0] ?? '';
  const lastBefore = (/** @type {number} */ at) => {
    let i = at - 1;
    while (i >= 0 && /\s/.test(code[i])) i--;
    return i;
  };

  /* ── what hides an error ── */

  for (const { index } of code.matchAll(/(?<![\w$.])catch\s*[({]|\.\s*catch\s*(?:\?\.\s*)?\(/g)) {
    add(index, `catch must not be used in this file. ${LET_IT_FAIL}: take the catch out. try { … } finally { … } is allowed. ${ASSERT_FIRST}`);
  }
  for (const match of code.matchAll(/\.\s*then\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    const end = pair.get(open) ?? code.length;
    for (let i = open + 1; i < end; i++) {
      if (pair.has(i)) i = pair.get(i) ?? end;
      else if (code[i] === ',' && code.slice(i + 1, end).trim() !== '') add(match.index, `the second function of .then() hides an error. ${LET_IT_FAIL}: write await in front of the call instead`);
    }
  }
  for (const match of code.matchAll(/(?<![\w$.])Promise\s*\.\s*(allSettled|any|race)(?![\w$])/g)) add(match.index, `Promise.${match[1]} hides an error. ${LET_IT_FAIL}: await one after the other, or use Promise.all`);
  for (const match of code.matchAll(/(?<![\w$.])process\s*\.\s*(?:on|once|addListener|prependListener)\s*\(/g)) add(match.index, `process.on() must not be used in this file: it could hide an error. ${LET_IT_FAIL}`);

  /* ── the checks ── */

  /** @type {Check[]} */
  const checks = [];
  /** @param {number} at @param {number} end @param {string} what @param {Check['kind']} kind */
  const found = (at, end, what, kind) => checks.push({ at, end, what, kind, blocks: new Set() });
  if (whole.size > 0) {
    const names = escaped(whole);
    for (const match of code.matchAll(new RegExp(`(?<![\\w$.])(${names})(?![\\w$])(\\s*\\.\\s*strict(?![\\w$]))?`, 'g'))) {
      const after = code.slice(match.index + match[0].length);
      const isKey = /^\s*:/.test(after) && /[{,]$/.test(code.slice(0, match.index).trimEnd());
      if (isImport(match.index) || isKey) continue;
      const member = /^\s*\??\.\s*([\w$]+)\s*(\()?/.exec(after);
      if (/^\s*\(/.test(after)) {
        add(match.index, `write ${match[1]}.ok(…) or a comparison such as ${match[1]}.equal(actual, expected) in place of ${match[0].replace(/\s/g, '')}(…): only they are counted`);
        found(match.index, match.index + match[0].length, `${match[1]}()`, 'assertion');
      } else if (member?.[2] && !/^[A-Z]/.test(member[1])) found(match.index, match.index + match[0].length + member[0].length, `${match[1]}.${member[1]}()`, 'assertion');
      else if (!/^[A-Z]/.test(member?.[1] ?? '')) add(match.index, `${match[1]} must be used directly, as in ${match[1]}.equal(actual, expected), and not under another name or as a value`);
    }
  }
  for (const match of code.matchAll(/(?<![\w$.])[\w$]+\s*\.\s*assert\s*\.\s*([\w$]+)\s*\(/g)) {
    // Node.js has a function of its own for this one, which nobody else can count.
    if (match[1] === 'ok') add(match.index, `write assert.ok(…) in place of ${match[0].replace(/\s/g, '')}…): only that is counted`);
    found(match.index, match.index + match[0].length, `assert.${match[1]}()`, 'assertion');
  }
  for (const name of single) {
    for (const { index } of code.matchAll(new RegExp(`(?<![\\w$.])${escaped([name])}(?![\\w$])`, 'g'))) {
      if (isImport(index)) continue;
      if (/^\s*\(/.test(code.slice(index + name.length))) found(index, index + name.length, `${name}()`, 'assertion');
      else if (!/^\s*:/.test(code.slice(index + name.length))) add(index, `${name} must be called directly, and not used as a value`);
    }
  }
  for (const match of code.matchAll(new RegExp(`(?<![\\w$])([\\w$]+)\\s*\\??\\.\\s*(${OF_PAGES})(?![\\w$])(\\s*\\()?`, 'g'))) {
    if (!pages.has(match[1]) && !/page$/i.test(match[1]) && !new RegExp(`^(?:${ONLY_OF_PAGES})$`).test(match[2])) continue;
    if (match[3]) found(match.index, match.index + match[0].length, `${match[1]}.${match[2]}()`, 'page');
    else add(match.index, `${match[1]}.${match[2]} must be called directly, and not used as a value`);
  }
  for (const match of code.matchAll(new RegExp(`\\}\\s*=\\s*(${escaped(pages)})(?![\\w$.(])|(?<![\\w$.])(${escaped(pages)})\\s*\\[`, 'g'))) {
    add(match.index, `write ${match[1] ?? match[2]}.click(…), ${match[1] ?? match[2]}.waitForText(…) and so on directly, and not under another name`);
  }

  /* ── the way out of each ── */

  /** Whether the bracket is the condition of one of these words. @param {number} close @param {RegExp} words */
  const isHeader = (close, words) => words.test(wordBefore(pair.get(close) ?? 0));

  /**
   * What stands in front of a position in the same brackets, back to the start of its statement.
   * @param {number} from @returns {{ condition?: string, arrow?: number }}
   */
  const before = (from) => {
    const start = around[from];
    for (let i = from - 1; i > start; i--) {
      const char = code[i];
      if (char === ';' || char === ',') return {};
      if (char === ')' || char === ']') {
        const open = pair.get(i);
        if (open === undefined) return {};
        const word = char === ')' ? wordBefore(open) : '';
        if (word === 'if') return { condition: 'if' };
        // `do { … } while (…)` stands before this statement, and not around it.
        if (word === 'while') return code[lastBefore(code.lastIndexOf('while', open))] === '}' && /(?<![\w$.])do\s*$/.test(code.slice(0, pair.get(lastBefore(code.lastIndexOf('while', open))) ?? 0)) ? {} : { condition: 'while' };
        i = open;
      } else if (char === '}') {
        // The block before, unless the expression goes on behind it.
        if (!/^\s*(?:[&|?:.)\],=<>+*/%-])/.test(code.slice(i + 1, from + 1))) return {};
        i = pair.get(i) ?? start;
      } else if (char === '>' && code[i - 1] === '=') return { arrow: i - 1 };
      else if ((char === '&' || char === '|' || char === '?') && code[i - 1] === char) return { condition: char + char };
      else if (isChoice(i)) return { condition: '? :' };
      else if (char === 'e' && wordBefore(i + 1) === 'else' && !/[\w$]/.test(code[i + 1] ?? '')) return { condition: 'else' };
      else if (char === '\n') {
        const last = lastBefore(i);
        const next = /^\s*(\S?)/.exec(code.slice(i, from + 1))?.[1] ?? '';
        const goesOn = /[=(,?:&|+*/%<>!.[{-]/.test(code[last] ?? '') || /[.?:&|+*/%<>=,)(\]-]/.test(next) || /^(?:else|do|await|return|void|typeof|in|of)$/.test(wordBefore(last + 1))
          || (code[last] === ')' && isHeader(last, /^(?:if|for|while|await)$/));
        if (!goesOn) return {};
      }
    }
    return {};
  };

  /**
   * The name of a function that is an entry of an object with a name: `const checks = { refuses(site) { … } }`.
   * @param {number} start of the function @returns {{ name: string, declared: number } | null}
   */
  const memberAt = (start) => {
    const block = around[start];
    const owner = block !== -1 && code[block] === '{' ? /(?<![\w$.])(?:const|let|var)\s+([\w$]+)\s*=\s*$/.exec(code.slice(0, block))?.[1] : undefined;
    if (owner === undefined || start < block) return null;
    const key = /[{,]\s*([\w$]+)\s*:\s*$/.exec(code.slice(0, start)) ?? (/[{,]\s*$/.test(code.slice(0, start)) ? /^(?:async\s+)?([\w$]+)\s*\(/.exec(code.slice(start, start + 200)) : null);
    return key ? { name: `${owner}.${key[1]}`, declared: start } : null;
  };

  /**
   * The function whose body begins here: where it starts, and its name when it is declared.
   * @param {number} body position of `{` or of `=>` @returns {{ start: number, name?: string, declared?: number, isMethod?: boolean }}
   */
  const functionAt = (body) => {
    const end = lastBefore(code[body] === '=' || code[lastBefore(body)] !== '>' ? body : lastBefore(body) - 1);
    const open = code[end] === ')' ? pair.get(end) ?? 0 : end - (/[\w$]+$/.exec(code.slice(0, end + 1))?.[0].length ?? 1) + 1;
    const isArrow = code[body] === '=' || code[lastBefore(body)] === '>';
    const head = isArrow ? /(?:(?<![\w$.])async\s*)?$/.exec(code.slice(0, open)) : /(?:(?<![\w$.])async\s+)?(?<![\w$.])function\s*\*?\s*([\w$]*)\s*$/.exec(code.slice(0, open));
    if (!head) {
      const start = open - (/(?:(?<![\w$.])async\s+)?[\w$]+\s*$/.exec(code.slice(0, open))?.[0].length ?? 0);
      return { start, isMethod: true, ...memberAt(start) };
    }
    const member = memberAt(head.index);
    if (member) return { start: head.index, ...member };
    const variable = /(?<![\w$.])(?:const|let|var)\s+([\w$]+)\s*=\s*$/.exec(code.slice(0, head.index));
    if (variable) return { start: head.index, name: variable[1], declared: variable.index + variable[0].indexOf(variable[1], 3) };
    const isDeclared = !isArrow && head[1] !== '' && !/[(,=:[?&|!]$/.test(code.slice(0, head.index).trimEnd());
    return isDeclared ? { start: head.index, name: head[1], declared: head.index + head[0].lastIndexOf(head[1]) } : { start: head.index };
  };

  /** Where the pieces between two brackets begin that commas separate. @param {number} open @param {number} close */
  const piecesIn = (open, close) => {
    const starts = [open + 1];
    for (let i = open + 1; i < close; i++) {
      if (pair.has(i)) i = pair.get(i) ?? close;
      else if (code[i] === ',') starts.push(i + 1);
    }
    return starts;
  };

  /**
   * Where a function of the file calls what it is given.
   * @param {string} name of the function @param {number} open bracket of its call @param {number} at position of what is given
   * @returns {Array<{ at: number, name: string }>} empty when it does not, or when it cannot be followed
   */
  const callsOfGiven = (name, open, at) => {
    const made = new RegExp(`(?<![\\w$.])(?:function\\s+${escaped([name])}|(?:const|let|var)\\s+${escaped([name])}\\s*=\\s*(?:async\\s*)?(?:function\\s*)?)\\s*\\(`).exec(code);
    if (!made || code.slice(open, at).includes('...')) return [];
    const first = made.index + made[0].length - 1;
    const close = pair.get(first) ?? first;
    const [, arrow = '', brace] = /^\s*(=>\s*)?(\{)?/.exec(code.slice(close + 1)) ?? [];
    const parameters = piecesIn(first, close).map((start, i, all) => code.slice(start, (all[i + 1] ?? close + 1) - 1).trim());
    const parameter = parameters[piecesIn(open, at).length - 1] ?? '';
    if ((arrow === '' && !brace) || !/^[\w$]+$/.test(parameter)) return [];
    const body = close + 1 + (/^\s*(?:=>\s*)?/.exec(code.slice(close + 1))?.[0].length ?? 0);
    const end = brace ? pair.get(body) ?? body : expressionEnd(body);
    return [...code.slice(body, end).matchAll(new RegExp(`(?<![\\w$.])${escaped([parameter])}\\s*\\(`, 'g'))].map(({ index }) => ({ at: body + index, name: parameter }));
  };

  /** Calls of functions that a helper was given. @type {Set<number>} */
  const followed = new Set();
  /**
   * Whether a function that is written, or named, at a position is certain to be called there.
   * @param {number} at @param {Check} check @returns {{ next: number } | { problem: string }}
   */
  const handedOver = (at, check) => {
    const open = around[at];
    const call = open !== -1 && code[open] === '(' ? /(\.\s*)?(?!(?:await|return|void|typeof)\s*$)(?<![\w$])([\w$]+)\s*$/.exec(code.slice(Math.max(0, open - 60), open)) : null;
    if (open !== -1 && code[open] === '(' && !call && /^\s*\(/.test(code.slice((pair.get(open) ?? open) + 1))) return { next: open }; // (async () => { … })()
    if (call) {
      const [, dot, name] = call;
      if (dot ? RUNNER_METHODS.has(name) || LOOPS.has(name) : runners.has(name)) return { next: open };
      // There a page that cannot do it is what is expected. An assertion inside would be turned into its opposite.
      if (dot && EXPECTS_FAILURE.has(name) && check.kind === 'page') return { next: open };
      const calls = dot ? [] : callsOfGiven(name, open, at);
      for (const one of calls.filter((each) => !followed.has(each.at))) {
        followed.add(one.at);
        found(one.at, one.at, `${one.name}()`, 'helper');
      }
      if (calls.length > 0) return { next: open };
    }
    return { problem: `${check.what} is inside a function that is only ${call ? `given to ${call[2]}()` : 'stored'}, so it may never run` };
  };

  /** @param {Check} check @returns {WayOut} */
  const wayOut = (check) => {
    let at = check.at;
    for (;;) {
      const { condition, arrow } = before(at);
      if (condition) return { problem: `${check.what} stands behind a condition (${condition}), so it may never run` };
      const block = around[at];
      let body = arrow;
      if (body === undefined) {
        if (block === -1) return {};
        if (code[block] === '{') {
          check.blocks.add(block);
          const last = lastBefore(block);
          const word = wordBefore(last + 1);
          const header = code[last] === ')' ? wordBefore(pair.get(last) ?? 0) : '';
          if (word === 'else' || /^(?:if|while|switch|catch)$/.test(header)) return { problem: `${check.what} stands behind a condition (${header || word}), so it may never run` };
          if (code[last] === '>' && code[last - 1] === '=') body = block;
          else if (code[last] === ')' && !/^(?:for|await)$/.test(header)) body = block;
        }
      }
      if (body === undefined) {
        at = block;
        continue;
      }
      const { start, name, declared, isMethod } = functionAt(body);
      if (name !== undefined) return { name, declared };
      if (isMethod) return { problem: `${check.what} is inside a method, so it may never run` };
      const out = handedOver(start, check);
      if ('problem' in out) return out;
      at = out.next;
    }
  };

  /** @type {Set<number>} */
  const helpers = new Set();
  for (const check of checks) { // the calls of helpers are added while this runs
    const { problem, name, declared = -1 } = wayOut(check);
    if (problem) add(check.at, `${problem}. ${HOW[check.kind]}. Repeat something for several values only with for (… of …)`);
    if (name === undefined || helpers.has(declared)) continue;
    helpers.add(declared);
    let isUsed = false;
    for (const { index, 0: written } of code.matchAll(new RegExp(`(?<![\\w$.])${escaped([name])}(?![\\w$])`, 'g'))) {
      const after = code.slice(index + written.length);
      if (index === declared || /^\s*:/.test(after)) continue;
      isUsed = true;
      /** @type {Check} */
      const use = { at: index, end: index, what: `${name}()`, kind: 'helper', blocks: new Set() };
      if (/^\s*\(/.test(after)) checks.push(use);
      else {
        const given = handedOver(index, use);
        if ('problem' in given) add(index, `${name} holds checks and is not called here, only passed on. Call it directly: ${name}(…)`);
        else checks.push(use);
      }
    }
    if (!isUsed) add(declared, `${name}() holds checks and is never called: call it in the test, or take it out`);
  }

  /* ── leaving before a check ── */

  /** @param {number} at @param {number} until @param {number} block */
  const leftOut = (at, until, block) => checks.find((check) => check.at > until && check.blocks.has(block) && !ALWAYS_FAILS.test(check.what) && check.at > at);
  for (const { index } of code.matchAll(/(?<![\w$.])return(?![\w$]|\s*:)/g)) {
    const scope = scopeOf(index);
    for (let block = around[index]; block !== -1 && block !== scope; block = parent.get(block) ?? -1) {
      if (code[block] === '{' && wordBefore(block) === 'finally') add(index, `return inside of finally hides an error. ${LET_IT_FAIL}: take it out`);
    }
    const check = leftOut(index, expressionEnd(index + 6), scope);
    if (check) add(index, `return leaves before ${check.what} in ${line(check.at)}, so that check may never run. ${HOW[check.kind]}, without a return before them`);
  }
  for (const match of code.matchAll(/(?<![\w$.])(break|continue)(?![\w$]|\s*:)/g)) {
    let block = around[match.index];
    while (block !== -1 && !(code[block] === '{' && (wordBefore(block) === 'do' || (code[lastBefore(block)] === ')' && /^(?:for|await|while)$/.test(wordBefore(pair.get(lastBefore(block)) ?? 0)))))) block = parent.get(block) ?? -1;
    const check = block === -1 ? undefined : leftOut(match.index, match.index, block);
    if (check) add(match.index, `${match[1]} leaves before ${check.what} in ${line(check.at)}, so that check may never run. ${HOW[check.kind]}`);
  }

  /** The innermost loop around a position. @param {number} at @returns {number | null} its line */
  const loopAround = (at) => {
    const loops = [...code.matchAll(/(?<![\w$.])for\s*(?:await\s*)?\(|\.\s*(?:forEach|map|flatMap)\s*\(/g)].filter((match) => {
      const open = match.index + match[0].length - 1;
      const close = pair.get(open) ?? open;
      if (match[0].startsWith('.')) return at > open && at < close;
      const body = close + 1 + (/^\s*/.exec(code.slice(close + 1))?.[0].length ?? 0);
      return at > close && at < (code[body] === '{' ? pair.get(body) ?? body : Math.max(body + 1, expressionEnd(body)));
    });
    return loops.length > 0 ? lineAt(source.source, loops[loops.length - 1].index) : null;
  };
  const written = checks.filter(({ kind, what }) => (kind === 'assertion' && !ALWAYS_FAILS.test(what)) || (kind === 'page' && WAITS.test(what)))
    .map(({ at, end, what }) => ({ start: at, end, line: lineAt(source.source, at), what, loop: loopAround(at) }));
  return { problems: [...problems].sort(([a], [b]) => a - b).slice(0, MOST).map(([, text]) => text), written };
}

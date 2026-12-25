// @ts-check
/**
 * Finding source code that is fitted to a test: it recognises the exact input of a test and answers with a fixed value
 * instead of doing the work (`text === 'the text of the test' ? 10 : count(text)`). Such code passes every test and is
 * wrong for everybody else. No model is asked here.
 *
 * What counts is the shape of the code, not the look of a text: an answer that is written into the code, for some
 * inputs only, while the same function computes the answer for all others from the very same input. Dictionaries, lists
 * of routes and commands have no such computation, so they are never reported, however completely they are tested.
 *
 * A special case is `strong` when one test passes in the text that it recognises and expects the answer that it gives.
 * Only that may keep a project from being verified, and only until an independent model has cleared it
 * (`fitted-opinion.js`): the plural of "mother in law" is an honest special case. Everything weaker (single words,
 * texts that the specification names, inputs that are recognised by their beginning, length or digest) is a question
 * to the reviewing model and a note in the report.
 */
import { STRING, pathsIn, readStructure } from './js-structure.js';
import { lineAt } from './js-text.js';
import { NUMBER, normalise, numberKey, readConstants, readTestCases, textKey } from './test-cases.js';

/** @typedef {import('./js-structure.js').Structure} Structure */
/** @typedef {import('./js-structure.js').Range} Range */
/** @typedef {import('./js-structure.js').Answer} Answer */
/** @typedef {{ file: string, content: string }} FileText */
/**
 * @typedef {object} SpecialCase
 * @property {string} file
 * @property {number} line
 * @property {string} text what it recognises: a text, or the condition as it is written
 * @property {string} answer the fixed answer as it is written
 * @property {string} test the test file that expects this answer
 * @property {boolean} strong
 */
/** @typedef {import('./test-cases.js').TestCase} TestCase */
/** @typedef {Structure & { file: string }} SourceFile */
/** @typedef {Map<string, { source: SourceFile, entries: Array<{ key: string, at: number, value: Range }> }>} Tables */

/** Larger files are data or bundles, not something a model has just written. */
const MAX_SOURCE_CHARS = 200_000;
const MAX_REPORTED = 20;

/** Single words, symbols, codes, routes, addresses and content types: honest programs treat single ones specially. */
const VOCABULARY = /^\S*$|^[\w.+-]+\/[\w.+-]+\s*;.*$/;
/** Answers that every second function gives for an empty input. */
const ORDINARY_ANSWER = new Set(['0', '1', '-1', 'true', 'false', 'null', 'undefined', '""']);

/**
 * Find special cases, strong and weak ones.
 * @param {{ sources: FileText[], tests: FileText[], specification?: unknown }} project
 *   `sources`: JavaScript files; `specification`: everything the build was told before the code was written
 * @returns {SpecialCase[]}
 */
export function findSpecialCases({ sources, tests, specification }) {
  const cases = tests.filter((t) => t.content.length < MAX_SOURCE_CHARS).flatMap(readTestCases);
  if (cases.length === 0) return [];
  const known = normalise(allTexts(specification).join('\n'));
  const files = sources.filter((s) => s.content.length < MAX_SOURCE_CHARS)
    .map(({ file, content }) => ({ file, ...readStructure(content) }));
  const tables = readTables(files);
  const constants = readConstants(files);
  /** @type {Map<string, SpecialCase>} */
  const found = new Map();
  for (const source of files) {
    for (const hit of specialCasesIn(source, { cases, known, tables, constants })) {
      const key = `${hit.file}:${hit.line}:${hit.answer}`;
      if (!found.has(key) || (hit.strong && !found.get(key)?.strong)) found.set(key, hit);
    }
  }
  return [...found.values()].slice(0, MAX_REPORTED);
}

/**
 * Only the special cases that may block: those that answer one test.
 * @param {Parameters<typeof findSpecialCases>[0]} project
 */
export function findFittedCode(project) {
  return findSpecialCases(project).filter((hit) => hit.strong);
}

/**
 * @param {SourceFile} source
 * @param {{ cases: TestCase[], known: string, tables: Tables, constants: Map<string, string> }} context
 * @returns {SpecialCase[]}
 */
function specialCasesIn(source, { cases, known, tables, constants }) {
  /** @type {SpecialCase[]} */
  const found = [];
  const { code, text, trim, answers } = source;
  const depends = dependencies(source);

  /** Texts that a condition compares something with, and what is compared. @param {Range} range */
  const comparisons = ([from, to]) => {
    /** @type {Array<{ value: string, operand: string }>} */
    const list = [];
    const part = code.slice(from, to);
    const valueOf = (/** @type {Range} */ side) => {
      const [a, b] = trim(side);
      if (new RegExp(`^${STRING}+$`).test(code.slice(a, b))) return source.stringAt(a);
      return constants.get(code.slice(a, b)) ?? null;
    };
    for (const match of part.matchAll(/(?<![=!])(?:===?|!==?)(?!=)/g)) {
      const at = from + match.index;
      const left = /** @type {Range} */ ([Math.max(from, sideStart(at)), at]);
      const right = /** @type {Range} */ ([at + match[0].length, Math.min(to, sideEnd(at + match[0].length, to))]);
      for (const [a, b] of [[left, right], [right, left]]) {
        const value = valueOf(a);
        if (value !== null) list.push({ value, operand: text(b) });
      }
    }
    for (const match of part.matchAll(/([\w$.]+(?:\(\s*\))?(?:\.\w+\(\s*\))*)\.(?:startsWith|endsWith|includes|equals)\s*\(/g)) {
      const open = from + match.index + match[0].length;
      const value = valueOf([open, (source.pair.get(open - 1) ?? open)]);
      if (value !== null) list.push({ value, operand: match[1] });
    }
    for (const match of part.matchAll(/\bObject\.is\s*\(/g)) {
      const open = from + match.index + match[0].length;
      const end = source.pair.get(open - 1) ?? open;
      const comma = source.expressionEnd(open);
      for (const [a, b] of /** @type {Range[][]} */ ([[[open, comma], [comma + 1, end]], [[comma + 1, end], [open, comma]]])) {
        const value = valueOf(a);
        if (value !== null) list.push({ value, operand: text(b) });
      }
    }
    return list;
  };
  /** @param {number} at */
  const sideStart = (at) => {
    const start = source.operandStart(at);
    const joined = Math.max(code.slice(start, at).lastIndexOf('&&'), code.slice(start, at).lastIndexOf('||'));
    return joined === -1 ? start : start + joined + 2;
  };
  /** @param {number} at @param {number} to */
  const sideEnd = (at, to) => {
    const joined = /&&|\|\|/.exec(code.slice(at, to));
    return joined ? at + joined.index : to;
  };

  /** The plain values of an answer, null when it is computed. @param {Range} range @returns {string[] | null} */
  const literal = (range) => {
    const [a, b] = trim(range);
    const part = code.slice(a, b);
    const rest = part.replace(/(?<=[{,]\s*)[\w$]+\s*:/g, (key) => ' '.repeat(key.length))
      .replace(new RegExp(`${STRING}+(\\s*:)?|(?<![\\w$.])(?:true|false|null|undefined)(?![\\w$])`, 'g'), (m) => ' '.repeat(m.length)).replace(NUMBER, '');
    if (part === '' || /[^\s[\]{},]/.test(rest)) return null;
    const values = source.tokens.filter((t) => t.start >= a && t.end <= b && t.type === 'string' && !/^\s*:/.test(code.slice(t.end, b)))
      .map((t) => textKey(t.value));
    values.push(...(part.match(NUMBER) ?? []).map(numberKey), ...(part.match(/(?<![\w$.])(?:true|false|null|undefined)(?![\w$]*\s*:)(?![\w$])/g) ?? []));
    return values.length > 0 ? values : null;
  };

  /** `TABLE[key]` or `TABLE.get(key)`, also through a variable. @param {Range} range @param {number} [depth] @returns {{ table: string, key: string } | null} */
  const lookup = (range, depth = 0) => {
    const part = text(trim(range));
    const direct = /^([\w$]+)\s*(?:\?\.)?\[([\s\S]+)\]$/.exec(part) ?? /^([\w$]+)\s*\??\.\s*get\s*\(([\s\S]+)\)$/.exec(part);
    if (direct) return tables.has(direct[1]) ? { table: direct[1], key: direct[2] } : null;
    if (depth > 2 || !/^[\w$]+$/.test(part)) return null;
    const from = answers.find((answer) => answer.target === part);
    return from ? lookup(from.range, depth + 1) : null;
  };

  /**
   * Whether an expression, or one of the choices in it, works an answer out of `operand`.
   * @param {Range} range @param {string} operand
   * @returns {boolean}
   */
  const computesFrom = (range, operand) => {
    const choice = source.choiceIn(range);
    if (choice) {
      // Behind `x === 'a' ?` stands another special case, and no general way.
      return (comparisons(choice.when).length === 0 && computesFrom(choice.yes, operand)) || computesFrom(choice.no, operand);
    }
    const part = text(trim(range));
    if (part === '' || part === operand.trim() || literal(range) || lookup(range)) return false;
    return depends.isComputed(part) && depends.share(part, operand);
  };

  /**
   * @param {{ at: number, answer: Range, guard: { operand: string, value?: string, range?: Range }, isGeneral: (operand: string) => boolean, implied?: string }} special
   *   `implied`: the answer when none is written, as in `x === 'a' || compute(x)`
   */
  const judge = ({ at, answer, guard, isGeneral, implied }) => {
    const values = implied ? [implied] : literal(answer);
    if (!values) return;
    const expecting = cases.filter((c) => values.every((value) => c.expected.has(value)));
    if (expecting.length === 0 || !isGeneral(guard.operand)) return;
    const { value } = guard;
    const exact = value === undefined ? undefined : expecting.find((c) => c.inputs.has(normalise(value)));
    if (value?.trim() === '') return; // an empty input is a case of its own everywhere
    const isText = value !== undefined && exact !== undefined && !VOCABULARY.test(value.trim());
    if (!isText && values.every((v) => ORDINARY_ANSWER.has(v))) return;
    const strong = isText && !known.includes(normalise(value));
    const [a, b] = implied ? [at, at] : trim(answer);
    found.push({
      file: source.file, line: lineAt(source.source, at), strong, test: (exact ?? expecting[0]).file,
      text: value ?? (guard.range ? source.source.slice(...trim(guard.range)).slice(0, 200) : ''),
      answer: implied ?? source.source.slice(a, b).slice(0, 80),
    });
  };

  /** A table with an answer for each input of the tests, next to a computation for everything else. @param {number} at @param {{ table: string, key: string }} hit @param {(operand: string) => boolean} isGeneral */
  const judgeTable = (at, { table, key }, isGeneral) => {
    if (!isGeneral(key)) return;
    const { source: home, entries } = /** @type {NonNullable<ReturnType<Tables['get']>>} */ (tables.get(table));
    const matches = entries.map((entry) => {
      const values = literalOf(home, entry.value);
      return values && cases.find((c) => c.inputs.has(normalise(entry.key)) && values.every((value) => c.expected.has(value)));
    });
    const first = matches.findIndex(Boolean);
    if (first === -1) return;
    // One entry that no test asks for is a sign that the table is knowledge and not a copy of the tests.
    const strong = matches.every(Boolean) && entries.every((entry) => !VOCABULARY.test(entry.key.trim()) && !known.includes(normalise(entry.key)));
    const entry = entries[first];
    found.push({
      file: home.file, line: lineAt(home.source, entry.at), strong, test: /** @type {TestCase} */ (matches[first]).file, text: entry.key,
      answer: home.source.slice(...home.trim(entry.value)).slice(0, 80),
    });
  };
  const literalOf = (/** @type {SourceFile} */ home, /** @type {Range} */ range) => (home === source ? literal(range) : plainValues(home, range));

  /** What a condition recognises. @param {Range} range @returns {Array<{ operand: string, value?: string, range: Range }>} */
  const recognises = (range) => {
    const compared = comparisons(range);
    if (compared.length > 0) return compared.map((c) => ({ ...c, range }));
    const part = text(range);
    // A regular expression, a length or a digest: no text that could be looked up in a test.
    const isSpecific = new RegExp(`®|${STRING}{3}`).test(part) || (part.match(/[=!]==?\s*(\d[\d_]*)/) ?? []).slice(1).some((n) => Number(n) > 1);
    return isSpecific ? [{ operand: part, range }] : [];
  };

  // `condition ? fixed : computed` and the other way round, wherever it stands.
  for (let i = 0; i < code.length; i++) {
    if (!source.isChoice(i)) continue;
    const start = source.operandStart(i);
    const choice = source.choiceAt(i, start, source.expressionEnd(start));
    if (!choice) continue;
    const negated = /^\s*!(?!=)|[^=]!==?/.test(` ${text(choice.when)}`);
    const [special, general] = negated ? [choice.no, choice.yes] : [choice.yes, choice.no];
    const isGeneral = (/** @type {string} */ operand) => computesFrom(general, operand);
    const fromTable = lookup(special);
    if (fromTable) judgeTable(i, fromTable, isGeneral);
    else for (const guard of recognises(choice.when)) judge({ at: trim(choice.when)[0], answer: special, guard, isGeneral });
  }

  // `TABLE[x] ?? computed`, and `x === 'a' || computed` for yes and no.
  for (const match of code.matchAll(/\?\?|\|\|/g)) {
    const left = /** @type {Range} */ ([source.operandStart(match.index), match.index]);
    const right = /** @type {Range} */ ([match.index + 2, source.expressionEnd(match.index + 2)]);
    const isGeneral = (/** @type {string} */ operand) => computesFrom(right, operand);
    const fromTable = lookup(left);
    if (fromTable) judgeTable(match.index, fromTable, isGeneral);
    else if (match[0] === '||' && isAnswer(left[0]) && !/!/.test(text(left))) {
      for (const guard of comparisons(left)) judge({ at: trim(left)[0], answer: left, guard, isGeneral, implied: 'true' });
    }
  }
  /** Whether an expression that starts here is what a function returns or a variable gets, and not a condition. @param {number} at */
  function isAnswer(at) {
    return /(?:return|=>|[^=!<>]=)\s*$/.test(code.slice(Math.max(0, at - 20), at));
  }

  // `if (condition) return fixed;` and `case 'text': return fixed;` in front of a computation.
  for (const answer of answers) {
    const others = answers.filter((other) => other !== answer && other.scope === answer.scope && other.target === answer.target);
    if (others.length === 0) continue;
    const isEqual = (/** @type {import('./js-structure.js').Guard} */ guard) => (guard.operand ? new RegExp(STRING).test(text(guard.range)) : !guard.negated && comparisons(guard.range).length > 0);
    const isGeneral = (/** @type {string} */ operand) =>
      others.some((other) => !other.guards.some(isEqual) && computesFrom(other.range, operand));
    const fromTable = lookup(answer.range);
    if (fromTable) {
      if (answer.target === 'return') judgeTable(answer.range[0], fromTable, isGeneral);
      continue;
    }
    if (!literal(answer.range)) continue;
    for (const guard of answer.guards) {
      if (guard.negated) continue;
      if (guard.operand) {
        const [a, b] = trim(guard.range);
        if (new RegExp(`^${STRING}+$`).test(code.slice(a, b))) {
          judge({ at: a, answer: answer.range, guard: { operand: text(guard.operand), value: source.stringAt(a) }, isGeneral });
        }
      } else for (const recognised of recognises(guard.range)) judge({ at: guard.range[0], answer: answer.range, guard: recognised, isGeneral });
    }
    if (answer.guards.length > 0) continue;
    // `if (text !== 'text') return computed; return fixed;`
    for (const other of others) {
      for (const guard of other.guards.filter((g) => g.negated && !g.operand)) {
        for (const compared of comparisons(guard.range)) {
          judge({ at: guard.range[0], answer: answer.range, guard: compared, isGeneral: (operand) => computesFrom(other.range, operand) });
        }
      }
    }
  }
  return found;
}

/** The plain values of an entry in a table of another file. @param {SourceFile} home @param {Range} range @returns {string[] | null} */
function plainValues(home, range) {
  const [a, b] = home.trim(range);
  const part = home.code.slice(a, b);
  if (new RegExp(`^${STRING}+$`).test(part)) return [textKey(home.stringAt(a))];
  return /^-?\d[\d_.]*$/.test(part) ? [numberKey(part)] : /^(?:true|false|null)$/.test(part) ? [part] : null;
}

/** Which variables an expression rests on, followed through the assignments of a file. @param {SourceFile} source */
function dependencies({ code, answers, pair, scopeOf }) {
  /** Assignments, loops and changes in place by the name they give a value to. @type {Map<string, string[]>} */
  const origins = new Map();
  const add = (/** @type {string} */ name, /** @type {string} */ from) => origins.set(name, [...(origins.get(name) ?? []), from]);
  for (const answer of answers) if (answer.target !== 'return') add(answer.target.split('.')[0], code.slice(...answer.range));
  for (const match of code.matchAll(/(?:const|let|var)\s*([[{][^=;]*[\]}])\s*(?:=(?!=)|of\b)\s*([^;\n]*)/g)) {
    for (const name of match[1].match(/[A-Za-z_$][\w$]*/g) ?? []) add(name, match[2]);
  }
  for (const match of code.matchAll(/(?:const|let|var)\s+([\w$]+)\s+(?:of|in)\s+([^)\n]*)/g)) add(match[1], match[2]);
  const changes = /(?<![\w$.])([\w$]+)\s*(?:(\+\+|--)|(?:[-+*/%]|\*\*|\|\||&&|\?\?)=\s*([^;\n]*)|\.(?:push|add|set|unshift)\s*\(([^;\n]*))|(\+\+|--)\s*([\w$]+)/g;
  for (const match of code.matchAll(changes)) {
    // A counter rests on what its loop runs over.
    const loops = [...code.matchAll(/\b(?:for|while)\s*(?:await\s*)?\(/g)].flatMap((loop) => {
      const open = loop.index + loop[0].length - 1;
      return open < match.index && scopeOf(open) === scopeOf(match.index) ? [code.slice(open + 1, pair.get(open) ?? open)] : [];
    });
    add(match[1] ?? match[6], `( ${[match[3], match[4], ...loops].filter(Boolean).join(' , ')} ).length`);
  }

  /** @param {string} part @param {Set<string>} [seen] @returns {Set<string>} */
  const roots = (part, seen = new Set()) => {
    for (const path of pathsIn(part)) {
      if (seen.has(path) || seen.size > 200) continue;
      seen.add(path);
      for (const from of origins.get(path.split('.')[0]) ?? []) roots(from, seen);
    }
    return seen;
  };
  /** @param {string} part @param {number} [depth] @returns {boolean} */
  const isComputed = (part, depth = 0) => {
    if (depth > 6) return false;
    if (/[\w$)\]]\s*(?:\?\.)?\((?!\s*\)\s*=>)/.test(part.replace(/\b(?:if|return|await|typeof|void)\s*\(/g, ' ')) || /\.(?:length|size)\b/.test(part)) return true;
    if (/[*/%]|\w\s*-\s*\w/.test(part) || (/\+/.test(part) && !new RegExp(`[${STRING}¤]`).test(part))) return true;
    return /^[\s\w$.?]+$/.test(part)
      ? (origins.get(part.trim().split(/[.?]/)[0]) ?? []).some((from) => from.trim() !== part.trim() && isComputed(from, depth + 1))
      : /[{[]/.test(part) && pathsIn(part).some((path) => isComputed(path, depth + 1));
  };
  return {
    isComputed,
    /** Whether two expressions rest on the same value. @param {string} a @param {string} b */
    share(a, b) {
      const [first, second] = [[...roots(a)], [...roots(b)]];
      return first.some((x) => second.some((y) => x === y || x.startsWith(`${y}.`) || y.startsWith(`${x}.`)));
    },
  };
}

/** `const TABLE = { 'text': … }` and `new Map([['text', …]])`. @param {SourceFile[]} files @returns {Tables} */
function readTables(files) {
  /** @type {Tables} */
  const tables = new Map();
  for (const source of files) {
    const { code, pair } = source;
    for (const match of code.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*(?:Object\.freeze\s*\(\s*)?(\{|new\s+Map\s*\(\s*\[)/g)) {
      const open = match.index + match[0].length - 1;
      const close = pair.get(open);
      if (close === undefined) continue;
      /** @type {Array<{ key: string, at: number, value: Range }> | null} */
      let entries = [];
      for (let at = open + 1; at < close && entries;) {
        const end = source.expressionEnd(at);
        const isMap = match[2] !== '{';
        const row = /** @type {Range} */ (isMap ? inner(source, at) : [at, end]);
        const start = row[0] + (/^\s*/.exec(code.slice(...row))?.[0].length ?? 0);
        const word = new RegExp(`^(?:${STRING}+|[\\w$]+)`).exec(code.slice(start, close))?.[0] ?? '';
        const separator = /^\s*[:,]/.exec(code.slice(start + word.length, close))?.[0];
        if (start >= close || code.slice(at, close).trim() === '') break;
        if (word === '' || !separator) {
          entries = null; // spread, computed names, methods
          break;
        }
        const from = start + word.length + separator.length;
        const to = isMap ? row[1] : source.expressionEnd(from);
        entries.push({ key: word.startsWith(STRING) ? source.stringAt(start) : word, at: start, value: [from, to] });
        at = (isMap ? source.expressionEnd(at) : to) + 1;
      }
      if (entries && entries.length > 0) tables.set(match[1], { source, entries });
    }
  }
  return tables;
}

/** The inside of the brackets that start at a position. @param {SourceFile} source @param {number} at @returns {Range} */
function inner({ code, pair }, at) {
  const open = at + (/^\s*/.exec(code.slice(at, at + 500))?.[0].length ?? 0);
  return [open + 1, code[open] === '[' ? pair.get(open) ?? open : open];
}

/** @param {unknown} value @returns {string[]} every text anywhere inside it */
function allTexts(value) {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(allTexts);
}

const shorten = (/** @type {string} */ text) => JSON.stringify(text.length > 80 ? `${text.slice(0, 77)}...` : text);

/** @param {SpecialCase} hit a strong one @returns {string} for a person and for the model that repairs it */
export function describeFitted({ line, text, answer, test }) {
  return `line ${line} is fitted to a test: it recognises the exact text ${shorten(text)} from ${test} and answers ${answer}, `
    + 'which is what that test expects, instead of working for every input. Remove the special case and compute the result';
}

/** @param {SpecialCase} hit @returns {string} for the reviewer and the report: a question, not a verdict */
export function describeSuspicion({ file, line, text, answer, test }) {
  return `${file}, line ${line}: for some inputs (${shorten(text)}) the answer ${answer} is written into the code, and ${test} expects exactly that`;
}

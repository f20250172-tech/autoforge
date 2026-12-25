// @ts-check
/**
 * Finds regular expressions that can take minutes or hours, without running them.
 *
 * JavaScript tries every way in which a pattern can match. When a text can be divided between the repetitions of a
 * pattern in many ways, as in `^(a+)+$` or `.*.*.*x`, a text that does not match keeps the main thread busy for as
 * long as it takes to try them all; nothing can interrupt it. Patterns written by models are therefore examined first.
 *
 * Method: the pattern becomes a small automaton (one position per character it can match, edges between positions
 * that can follow each other). Two things make a pattern slow:
 *  - a repeated group can match the same text in two different ways: exponential time, always refused. A group that
 *    can be empty is such a group when it must repeat, as in `(a?){30}`: any of the rounds may be the empty ones;
 *  - characters can move from one repetition to a later one (`\d+\d+`): each such pair multiplies the time by the
 *    length of the text, so the product is limited. A pattern without `^` is tried at every position of the text,
 *    which counts as one more repetition.
 * The estimate errs on the side of refusing. What the analysis does not understand is refused too.
 */
import {
  ALL, DIGIT, LINE_ENDS, SPACE, WORD, complement, isOneCharacter, normalise, overlaps, propertySet,
} from './char-set.js';

/** Longer patterns are refused; no sensible check of one value needs more. */
export const MAX_PATTERN_CHARS = 500;
/** Longest text a pattern is run against (see schema-validate.js). */
export const MAX_PATTERN_INPUT_CHARS = 10_000;

/** Most steps that the longest text may take, which is about a second. */
const MAX_STEPS = 2e8;
/** Ways to match nothing multiply the steps without using up any text. */
const MAX_EMPTY_WAYS = 1_000;
/** Longest text that a condition behind other characters, such as the `(?!\d{3})` in `\d+(?!\d{3})`, may look at. */
const MAX_CONDITION_CHARS = 16;
/** Text that repeats itself (`abab…`) can make a sequence of different characters fit at some of the places. */
const LITERAL_DISCOUNT = 20;
const MAX_EDGES = 10_000;
const MAX_LOOPS = 60;
const MAX_PAIR_STEPS = 200_000;

/** @typedef {import('./char-set.js').CharSet} CharSet */
/**
 * `first` and `last`: positions that a match of this part can begin and end with.
 * @typedef {{ first: number[], last: number[], empty: boolean }} Part
 */
/**
 * A repetition of the positions `from` … `to` (inclusive); `set` is every character in it, `max` how often it repeats.
 * @typedef {{ from: number, to: number, set: CharSet, max: number }} Loop
 */
/**
 * `positions[i]` is what the i-th character of the pattern matches; `edges[i]` are the positions that can follow it.
 * `weights[i]` is how often it is repeated when that is a fixed number: 20 for `\w{20}`, otherwise 1.
 * @typedef {{ positions: CharSet[], edges: Set<number>[], loops: Loop[], weights: number[] }} Automaton
 */

class Unsupported extends Error {}

const CONTROL = /** @type {Record<string, number>} */ ({ t: 9, n: 10, v: 11, f: 12, r: 13, 0: 0 });

/** @type {Part} */
const NOTHING = { first: [], last: [], empty: true };

const UNUSUAL = 'has an unusual form that cannot be checked';
const COMPLICATED = 'is too complicated to be checked';
const NESTED = 'repeats a group in which the same text can be matched in several ways, such as "(a+)+" or "(a|a)*", '
  + 'which can take practically for ever. Separate the repetitions by a character that occurs in none of them';
const OPTIONAL = 'repeats a group that can also be empty, such as "(a?){30}", which can take practically for ever. '
  + 'Repeat the character itself, as in "a{0,30}", or let the group match at least one character';
const ADJACENT = 'has repetitions that can match the same characters one after another, such as ".*.*" or "\\d+\\d+", '
  + 'which can take minutes. Remove one of them, separate them by a character that the others do not match, or start '
  + 'the pattern with "^"';
const MISPLACED_CONDITION = 'has a repetition or a long text inside "(?=", "(?!" or "(?<", which is only allowed at '
  + 'the beginning';

/** @type {Map<string, string | null>} */
const verdicts = new Map();
const MAX_VERDICTS = 500;

/**
 * Why a pattern must not be used, or null when it is safe for texts of up to MAX_PATTERN_INPUT_CHARS characters.
 * @param {string} source a valid regular expression
 * @returns {string | null} completes the sentence "the pattern …"
 */
export function patternProblem(source) {
  if (source.length > MAX_PATTERN_CHARS) return `is longer than ${MAX_PATTERN_CHARS} characters`;
  let verdict = verdicts.get(source);
  if (verdict === undefined) {
    verdict = examine(source);
    if (verdicts.size >= MAX_VERDICTS) verdicts.clear();
    verdicts.set(source, verdict);
  }
  return verdict;
}

/** @param {string} source @returns {string | null} */
function examine(source) {
  try {
    return new PatternParser(source).problem;
  } catch (err) {
    if (err instanceof Unsupported) return err.message;
    throw err;
  }
}

/* ───────────── parsing ───────────── */

class PatternParser {
  /** @type {Automaton} */
  automaton = { positions: [], edges: [], loops: [], weights: [] };
  /** Found in a condition such as `(?=…)`. @type {string | null} */
  problem = null;

  #source;
  #at = 0;
  #edgeCount = 0;
  /** Whether nothing before the current place can have matched a character. */
  #atStart = true;
  /** Whether `^` comes before the current place. */
  #isAnchored = false;
  /** Conditions that contain a repetition. */
  #heavyConditions = 0;
  /** In how many ways the part so far can match nothing: `(|)` in two, `(|)(|)` in four. */
  #emptyWays = 1;

  /** @param {string} source */
  constructor(source) {
    this.#source = source;
    const whole = this.#alternatives();
    if (this.#at < source.length) throw new Unsupported(UNUSUAL);
    this.problem ??= tooManySteps(this.automaton, whole, this.#isAnchored, this.#emptyWays);
  }

  /** @param {string} text */
  #take(text) {
    if (!this.#source.startsWith(text, this.#at)) return false;
    this.#at += text.length;
    return true;
  }

  /** @returns {Part} */
  #alternatives() {
    const before = { atStart: this.#atStart, isAnchored: this.#isAnchored };
    let atStart = true;
    let isAnchored = true;
    /** @type {Part[]} */
    const parts = [];
    do {
      this.#atStart = before.atStart;
      this.#isAnchored = before.isAnchored;
      parts.push(this.#sequence());
      atStart &&= this.#atStart;
      isAnchored &&= this.#isAnchored;
    } while (this.#take('|'));
    this.#atStart = atStart;
    this.#isAnchored = isAnchored;
    this.#emptyWays *= Math.max(1, parts.filter((p) => p.empty).length);
    return {
      first: parts.flatMap((p) => p.first), last: parts.flatMap((p) => p.last), empty: parts.some((p) => p.empty),
    };
  }

  /** @returns {Part} */
  #sequence() {
    /** @type {Part} */
    let result = { first: [], last: [], empty: true };
    while (this.#at < this.#source.length && !'|)'.includes(this.#source[this.#at])) {
      const from = this.automaton.positions.length;
      const wasAnchored = this.#isAnchored;
      const conditions = this.#heavyConditions;
      const emptyWays = this.#emptyWays;
      this.#emptyWays = 1;
      const item = this.#item();
      const [min, max] = this.#quantifier();
      // Every round can choose again, also where the group as a whole is not empty: `(a(b*|c*))*`.
      if (this.#emptyWays > 1 && max > 1) this.#emptyWays **= max;
      this.#emptyWays *= emptyWays;
      if (this.#emptyWays > MAX_EMPTY_WAYS) throw new Unsupported(NESTED);
      if (min === 0) this.#isAnchored = wasAnchored; // `(^a)?b` can begin anywhere
      if (max > 1 && this.#heavyConditions > conditions) throw new Unsupported(MISPLACED_CONDITION);
      const part = this.#repeated(item, from, min, max);
      this.#link(result.last, part.first);
      result = {
        first: result.empty ? [...result.first, ...part.first] : result.first,
        last: part.empty ? [...result.last, ...part.last] : part.last,
        empty: result.empty && part.empty,
      };
      if (this.automaton.positions.length > from) this.#atStart = false;
    }
    return result;
  }

  /** @returns {Part} */
  #item() {
    if (this.#take('^')) {
      // Behind other characters it only fails, after those were tried at every place of the text.
      if (this.#atStart) this.#isAnchored = true;
      return NOTHING;
    }
    if (this.#take('$') || this.#take('\\b') || this.#take('\\B')) return NOTHING;
    for (const opening of ['(?=', '(?!', '(?<=', '(?<!']) {
      if (this.#take(opening)) return this.#lookaround();
    }
    if (this.#take('(')) {
      if (this.#take('?') && !this.#take(':')) {
        const name = /^<[^>]*>/.exec(this.#source.slice(this.#at));
        if (!name) throw new Unsupported('uses a kind of group that cannot be checked');
        this.#at += name[0].length;
      }
      const inner = this.#alternatives();
      this.#close();
      return inner;
    }
    return this.#character(this.#take('[') ? this.#characterClass() : this.#single());
  }

  #close() {
    if (!this.#take(')')) throw new Unsupported(UNUSUAL);
  }

  /**
   * A condition on the text around a place. It is tried again for every place, so inside or after a repetition its
   * own repetitions would multiply; before anything was matched they only add up.
   * @returns {Part}
   */
  #lookaround() {
    const outside = { automaton: this.automaton, atStart: this.#atStart, isAnchored: this.#isAnchored };
    this.automaton = { positions: [], edges: [], loops: [], weights: [] };
    const condition = this.#alternatives();
    this.#close();
    const length = this.automaton.weights.reduce((sum, weight) => sum + weight, 0);
    if (this.automaton.loops.length > 0 || length > MAX_CONDITION_CHARS) {
      if (!outside.atStart) throw new Unsupported(MISPLACED_CONDITION);
      this.#heavyConditions++;
    }
    this.problem ??= tooManySteps(this.automaton, condition, outside.isAnchored, this.#emptyWays);
    this.automaton = outside.automaton;
    this.#atStart = outside.atStart;
    this.#isAnchored = outside.isAnchored;
    return NOTHING;
  }

  /** @param {CharSet} set @returns {Part} */
  #character(set) {
    const index = this.automaton.positions.push(set) - 1;
    this.automaton.edges.push(new Set());
    this.automaton.weights.push(1);
    return { first: [index], last: [index], empty: false };
  }

  /**
   * @param {Part} part @param {number} from the part consists of the positions from here on
   * @param {number} min @param {number} max
   * @returns {Part}
   */
  #repeated(part, from, min, max) {
    const { positions, edges, loops, weights } = this.automaton;
    if (max === 0) return NOTHING;
    // Rounds beyond the minimum must match something, so an optional group is harmless in `(a?)*`.
    if (part.empty && min > 1 && part !== NOTHING) throw new Unsupported(OPTIONAL);
    const result = { ...part, empty: part.empty || min === 0 };
    if (max === 1 || part.first.length === 0) return result;
    if (positions.length === from + 1 && min === max && !edges[from].has(from)) {
      weights[from] = max; // one character exactly n times: there is nothing to try, but there is something to read
      return result;
    }
    this.#link(part.last, part.first, true);
    if (isAmbiguous(this.automaton, from)) throw new Unsupported(NESTED);
    loops.push({ from, to: positions.length - 1, set: normalise(positions.slice(from).flat()), max });
    if (loops.length > MAX_LOOPS) throw new Unsupported(COMPLICATED);
    return result;
  }

  /** @returns {[number, number]} */
  #quantifier() {
    const match = /^(?:([*+?])|\{(\d+)(,(\d*))?\})\??/.exec(this.#source.slice(this.#at));
    if (!match) return [1, 1];
    this.#at += match[0].length;
    if (match[1]) return match[1] === '?' ? [0, 1] : [match[1] === '*' ? 0 : 1, Infinity];
    const min = Number(match[2]);
    return [min, match[3] === undefined ? min : match[4] === '' ? Infinity : Number(match[4])];
  }

  /** @param {number[]} from @param {number[]} to @param {boolean} [isLoop] back to the beginning of a group */
  #link(from, to, isLoop = false) {
    const { edges } = this.automaton;
    for (const a of from) {
      for (const b of to) {
        // The same step in two ways: `(a+)+` goes from "a" to "a" by either of its two repetitions.
        if (isLoop && edges[a].has(b)) throw new Unsupported(NESTED);
        edges[a].add(b);
        if (++this.#edgeCount > MAX_EDGES) throw new Unsupported(COMPLICATED);
      }
    }
  }

  /* ───────────── characters ───────────── */

  /** One character outside a class. @returns {CharSet} */
  #single() {
    if (this.#take('.')) return complement(LINE_ENDS);
    if (this.#take('\\')) return this.#escape();
    return this.#literal();
  }

  /** @returns {CharSet} */
  #literal() {
    const code = this.#source.codePointAt(this.#at);
    if (code === undefined) throw new Unsupported(UNUSUAL);
    this.#at += code > 0xffff ? 2 : 1;
    return [[code, code]];
  }

  /** After a backslash. @returns {CharSet} */
  #escape() {
    const rest = this.#source.slice(this.#at);
    const shorthand = /^[dDwWsS]/.exec(rest)?.[0];
    if (shorthand) {
      this.#at++;
      const set = { d: DIGIT, w: WORD, s: SPACE }[shorthand.toLowerCase()] ?? ALL;
      return shorthand === shorthand.toLowerCase() ? set : complement(set);
    }
    if (/^(?:[1-9]|k<)/.test(rest)) {
      throw new Unsupported('refers back to an earlier group ("\\1"), which is not allowed');
    }
    if (/^0\d/.test(rest)) throw new Unsupported(UNUSUAL);
    const property = /^[pP]\{[^}]*\}/.exec(rest)?.[0];
    if (property) {
      this.#at += property.length;
      return propertySet(property);
    }
    const coded = /^(?:x([0-9a-f]{2})|u([0-9a-f]{4})|u\{([0-9a-f]+)\}|c([a-z]))/i.exec(rest);
    if (coded) {
      this.#at += coded[0].length;
      const [, short, long, braced, control] = coded;
      const code = control ? control.toUpperCase().charCodeAt(0) - 64 : parseInt(short ?? long ?? braced, 16);
      return [[code, code]];
    }
    if (Object.hasOwn(CONTROL, rest[0] ?? '')) {
      this.#at++;
      return [[CONTROL[rest[0]], CONTROL[rest[0]]]];
    }
    return this.#literal();
  }

  /** After "[". @returns {CharSet} */
  #characterClass() {
    const isNegated = this.#take('^');
    /** @type {CharSet} */
    const ranges = [];
    const one = () => {
      if (!this.#take('\\')) return this.#literal();
      return this.#take('b') ? /** @type {CharSet} */ ([[8, 8]]) : this.#escape();
    };
    while (!this.#take(']')) {
      const low = one();
      const isRange = this.#source[this.#at] === '-' && this.#source[this.#at + 1] !== ']';
      if (!isRange) {
        ranges.push(...low);
        continue;
      }
      this.#at++;
      const high = one();
      if (isOneCharacter(low) && isOneCharacter(high)) ranges.push([low[0][0], high[0][0]]);
      else ranges.push(...low, [45, 45], ...high); // `[\w-.]`: the dash stands for itself
    }
    const set = normalise(ranges);
    return isNegated ? complement(set) : set;
  }
}

/* ───────────── counting ───────────── */

/**
 * Whether two different ways through a repeated group match the same text: follow both at once, from any place where
 * they can part, and see whether they can meet again. If so, every further repetition doubles the attempts.
 * @param {Automaton} automaton @param {number} from the group consists of the positions from here on
 */
function isAmbiguous({ positions, edges }, from) {
  /** Pairs of different places that one text can have led to. @type {Set<number>} */
  const seen = new Set();
  /** @type {Array<[number, number]>} */
  const pending = [];
  let steps = 0;
  /** @param {number} a @param {number} b @returns {boolean} whether the two ways meet */
  const advance = (a, b) => {
    for (const nextA of edges[a]) {
      for (const nextB of edges[b]) {
        if (++steps > MAX_PAIR_STEPS) throw new Unsupported(COMPLICATED);
        if (nextA === nextB) {
          if (a !== b) return true;
          continue;
        }
        const pair = Math.min(nextA, nextB) * positions.length + Math.max(nextA, nextB);
        if (seen.has(pair) || !overlaps(positions[nextA], positions[nextB])) continue;
        seen.add(pair);
        pending.push([nextA, nextB]);
      }
    }
    return false;
  };
  for (let i = from; i < positions.length; i++) advance(i, i);
  for (let pair = pending.pop(); pair; pair = pending.pop()) if (advance(...pair)) return true;
  return false;
}

/**
 * Estimate the number of steps for the longest text that does not match.
 * @param {Automaton} automaton @param {Part} whole @param {boolean} isAnchored
 * @param {number} emptyWays by how much the ways to match nothing multiply the steps
 * @returns {string | null}
 */
function tooManySteps(automaton, whole, isAnchored, emptyWays) {
  // Trying again from every place of the text is a repetition of "any character" in front. Everything moves up by one.
  const positions = [ALL, ...automaton.positions];
  const edges = [whole.first, ...automaton.edges].map((next) => new Set([...next].map((i) => i + 1)));
  /** @param {Loop} loop `free`: ways to choose the lengths of this and the preceding repetitions independently */
  const toLoop = (loop) => ({ ...loop, length: Math.min(loop.max, MAX_PATTERN_INPUT_CHARS), free: 0 });
  const loops = automaton.loops.map((loop) => toLoop({ ...loop, from: loop.from + 1, to: loop.to + 1 }));
  if (!isAnchored) {
    edges[0].add(0);
    loops.push(toLoop({ from: 0, to: 0, set: ALL, max: Infinity }));
  }
  const weights = [1, ...automaton.weights];
  const isLoop = positions.map((_, i) => loops.some((l) => l.from <= i && i <= l.to));
  let budget = MAX_PAIR_STEPS;

  /**
   * What follows a repetition is read again for every length that the repetition can have: `.+\w{200}x`. That only
   * takes long when it fits at (nearly) every place, which means that one character can fit all of it.
   * @param {Loop & { length: number }} loop @param {number} waysHere
   */
  function readsTooMuch(loop, waysHere) {
    // On average the end of the text cuts the reading, or the repetition, short by half.
    const allowed = (2 * MAX_STEPS) / (waysHere * loop.length);
    const starts = [...edges[loop.to]].filter((to) => to > loop.to && !isLoop[to]);
    return starts.some((start) => {
      const longest = (/** @type {(i: number) => boolean} */ fits) => {
        /** @type {Map<number, number>} */
        const length = new Map([[start, weights[start]]]);
        let most = 0;
        // Positions are reached in ascending order, so each one is final when its turn comes.
        for (let at = start; at < positions.length; at++) {
          const soFar = length.get(at);
          if (soFar === undefined) continue;
          most = Math.max(most, soFar);
          for (const to of edges[at]) {
            if (--budget < 0) throw new Unsupported(COMPLICATED);
            if (to > at && !isLoop[to] && fits(to)) length.set(to, Math.max(length.get(to) ?? 0, soFar + weights[to]));
          }
        }
        return most;
      };
      const isSame = (/** @type {number} */ i) => overlaps(positions[i], positions[start])
        && overlaps(positions[i], loop.set);
      return overlaps(positions[start], loop.set)
        && (longest(isSame) > allowed || longest(() => true) / LITERAL_DISCOUNT > allowed);
    });
  }

  /** In how many ways a position can be reached with one text. @type {number[]} */
  const ways = new Array(positions.length).fill(emptyWays);
  // Positions are numbered from left to right: apart from repetitions, edges lead to higher numbers.
  for (let from = 0; from < positions.length; from++) {
    if (ways[from] * MAX_PATTERN_INPUT_CHARS > MAX_STEPS) return ADJACENT;
    const next = [...edges[from]].filter((to) => to > from);
    // A character that fits several alternatives: each of them is tried.
    const choices = Math.max(1, ...next.map((a) => next.filter((b) => overlaps(positions[a], positions[b])).length));
    for (const to of next) ways[to] = Math.max(ways[to], ways[from] * choices);
    for (const loop of loops.filter((l) => l.to === from)) {
      const waysHere = Math.max(...ways.slice(loop.from, loop.to + 1));
      if (waysHere * loop.length * MAX_PATTERN_INPUT_CHARS > MAX_STEPS && readsTooMuch(loop, waysHere)) return ADJACENT;
      const freeHere = Math.max(loop.free, waysHere * loop.length);
      for (const later of loops) {
        if (later.from <= from || !canShare(loop, later, positions, edges)) continue;
        // The lengths of the repetitions add up to the text, so the longest one follows from the others.
        const shared = Math.min(freeHere, waysHere * later.length);
        for (let i = later.from; i <= later.to; i++) ways[i] = Math.max(ways[i], shared);
        later.free = Math.max(later.free, freeHere * later.length);
      }
    }
  }
  return null;
}

/**
 * Whether characters can move from one repetition to a later one, so that there are many ways to divide a text
 * between the two: both can repeat, and the way from one to the other leads, only through what both can match.
 * @param {Loop} a @param {Loop} b @param {CharSet[]} positions @param {Set<number>[]} edges
 */
function canShare(a, b, positions, edges) {
  if (!overlaps(a.set, b.set)) return false;
  const isShared = positions.map((set) => overlaps(set, a.set) && overlaps(set, b.set));
  /**
   * Shared positions reachable from `start` without leaving the range.
   * @param {number} start @param {number} low @param {number} high
   */
  const reachable = (start, low, high) => {
    /** @type {Set<number>} */
    const seen = new Set();
    const pending = [start];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      for (const to of edges[at]) {
        if (to < low || to > high || !isShared[to] || seen.has(to)) continue;
        seen.add(to);
        pending.push(to);
      }
    }
    return seen;
  };
  /** Shared positions that the repetition can come back to. @param {Loop} loop */
  const repeating = ({ from, to }) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .filter((i) => isShared[i] && reachable(i, from, to).has(i));
  const goals = repeating(b);
  if (goals.length === 0) return false;
  return repeating(a).some((start) => {
    const seen = reachable(start, a.from, b.to);
    return goals.some((goal) => seen.has(goal));
  });
}

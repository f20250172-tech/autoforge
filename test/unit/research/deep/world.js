/**
 * A small world for whole runs of the bot: a web, tools and a language model whose behaviour a test decides.
 *
 * The model answers from what stands in its prompt, as an honest and careful model would: it names the sentences that
 * hold a fact of the story, and confirms a claim unless the story says otherwise. Everything else is the real code. All
 * places, programs and numbers are made up.
 */
import assert from 'node:assert/strict';
import { createFakeClock } from '../../../../src/core/clock.js';
import { ForgeError } from '../../../../src/core/errors.js';
import { createEventBus } from '../../../../src/core/events.js';
import { createLogger } from '../../../../src/core/log.js';
import { createSettingsStore } from '../../../../src/core/settings.js';
import { createEngine } from '../../../../src/engine/engine.js';
import { createMockLlm } from '../../../../src/llm/mock.js';
import { createResearchBase } from '../../../../src/research/kb.js';
import { headingsOf } from '../../../../src/research/deep/phrases.js';
import { stemsOf } from '../../../../src/research/deep/queries.js';
import { isQuoteFrom } from '../../../../src/research/quotes.js';
import { registerResearchKind } from '../../../../src/research/researcher.js';
import { createTestDb } from '../../../helpers/db.js';

/**
 * @typedef {{ says: string | string[], asked: RegExp, claim: string, value?: string, unit?: string, year?: string,
 *   thing?: string }} Fact
 *   `says`: beginning or part of the sentences it rests on; `asked`: open points that it answers;
 *   `thing`: of a list, what it is about
 * @typedef {object} Story
 * @property {string} question
 * @property {object} plan what the model answers for the plan
 * @property {object} [rest] and for the plan after the premise was looked up
 * @property {Array<{ slot: string, query: string, new?: string }>} [gaps]
 * @property {Record<string, { title: string, text: string, contentType?: string } | Error>} pages by address
 * @property {(query: string) => string[]} [finds] addresses for a query; all pages without it
 * @property {Fact[]} facts
 * @property {(claim: string, quote: string) => { covered: boolean, notCovered: string[] }} [judge]
 * @property {(question: string, pair: { page: string, quote: string, claim: string }) =>
 *   { answer: 'yes' | 'no' | 'not said', limit?: string, when?: 'now' | 'past' | 'planned' }} [answer] the short answers
 *   of the checking call; without it nobody looked at them
 * @property {(claim: string) => string} [shorten]
 * @property {(claims: Array<{ id: string, text: string }>, prompt: string) => object[]} [write]
 */

/** Where a stage can be answered with nonsense. */
export const PURPOSES = ['plan', 'gaps', 'read', 'check', 'shorten', 'conflicts', 'write'].map((name) => `research.deep.${name}`);

/** @param {Story} story */
function fakeWeb(story) {
  return {
    /** @type {string[]} */ searches: [],
    /** @type {string[]} */ fetches: [],
    /** @param {string} query @param {{ limit?: number }} [options] */
    async search(query, { limit = 10 } = {}) {
      this.searches.push(query);
      const urls = story.finds ? story.finds(query) : Object.keys(story.pages);
      return urls.slice(0, limit).map((url) => {
        const page = story.pages[url];
        return { title: page && !(page instanceof Error) ? page.title : 'A page', url, snippet: '', engine: 'fake' };
      });
    },
    /** @param {string} url */
    async fetchPage(url) {
      this.fetches.push(url);
      const page = story.pages[url];
      if (page instanceof Error) throw page;
      if (!page) throw new ForgeError(`${url} answered HTTP 404 instead of a page.`, { code: 'E_FETCH_STATUS' });
      return { url, contentType: 'text/html', bytes: page.text.length, html: '<html></html>', ...page };
    },
  };
}

/**
 * Installed tools: what the registry offers, without processes.
 * @param {Array<{ name: string, offers: object, inputSchema?: object, projectId?: string, run: Function }>} tools
 */
export const fakeCapabilities = (tools) => ({
  /** @type {Array<{ name: string, input: any }>} */ calls: [],
  list: () => tools.map(({ name, offers, inputSchema, projectId }) => ({
    name, status: 'active', origin: projectId ? { projectId } : {}, version: '1.0.0',
    manifest: { name, title: name, kind: 'tool', tools: [{ name: 'ask', offers: { goodFor: ['general'], hosts: [], contract: 'x', ...offers }, inputSchema }] },
  })),
  /** @param {string} name @param {string} tool @param {any} input @param {{ signal?: AbortSignal, timeoutMs?: number }} options */
  async invokeTool(name, tool, input, options) {
    this.calls.push({ name, input });
    return /** @type {any} */ (tools.find((one) => one.name === name)).run(input, options);
  },
});

/* ───────────── the model ───────────── */

const textOf = (/** @type {any} */ request) => request.messages[1].content;

/** @param {Story} story @param {string} prompt */
function readAnswer(story, prompt) {
  const lines = [...prompt.matchAll(/^\[(\d+)\] (.*)$/gm)].map(([, n, text]) => ({ n: Number(n), text }));
  const points = [...prompt.matchAll(/^(S\d+\.\d+): (.*)$/gm)].map(([, id, ask]) => ({ id, ask }));
  return { items: story.facts.flatMap(({ says, asked, claim, value = null, unit = null, year = null, thing }) => {
    const sentences = [says].flat().flatMap((part) => lines.find(({ text }) => text.includes(part))?.n ?? []);
    if (sentences.length < [says].flat().length) return [];
    return points.filter(({ ask }) => asked.test(ask))
      .map(({ id }) => ({ slot: id, sentences, claim, value, unit, year, thing }));
  }) };
}

/** @param {string} prompt */
export const pairsIn = (prompt) => [...prompt.matchAll(/^Pair (\d+)\nPage: (.*)\nQuote: <quote>([^]*?)<\/quote>\nClaim: <claim>([^]*?)<\/claim>/gm)]
  .map(([, pair, page, quote, claim]) => ({ pair: Number(pair), page, quote, claim }));

/** What the checking call is asked about the short answers of the pairs. @param {string} prompt */
export const questionsIn = (prompt) => [...prompt.matchAll(/^Pair (\d+): (.*\?)$/gm)]
  .map(([, pair, question]) => ({ pair: Number(pair), question }));

/** Whether a checking call is the last look at the finished sentences. @param {string} system */
export const isLastLook = (system) => system.includes('sentences of a finished report');

/** How many words two texts share. @param {string} text @param {string} other */
const shared = (text, other) => stemsOf(text).filter((stem) => stemsOf(other).includes(stem)).length;

/**
 * The verdict of the last look, with its reasons, in the form in which real models give them: the sentence is taken
 * apart where it joins things, and beside each piece stands the statement that is closest to it.
 * @param {{ claim: string, quote: string }} pair
 * @param {boolean} covered
 */
export function factsFor({ claim, quote }, covered) {
  if (!covered) return [{ claim, quote: 'nothing', same: false }];
  const lines = quote.split('\n').filter(Boolean);
  const pieces = claim.split(/[,;:]\s(?:and |while |und |während )?|\s(?:and|while|und|während)\s/).filter(Boolean);
  const closest = (/** @type {string} */ text, /** @type {string[]} */ others) =>
    others.toSorted((a, b) => shared(text, b) - shared(text, a))[0];
  const chosen = lines.map((line) => ({ claim: closest(line, pieces), quote: line, same: true }));
  const rest = pieces.filter((piece) => !chosen.some((one) => one.claim === piece));
  return [...chosen, ...rest.map((piece) => ({ claim: piece, quote: closest(piece, lines), same: true }))];
}

/** @param {Story} story @param {ReturnType<typeof createMockLlm>} llm @param {Set<string>} confirmed */
function scriptHonestModel(story, llm, confirmed) {
  llm.on({ purpose: 'research.deep.plan' }, (request) =>
    JSON.stringify(/was looked up first/.test(textOf(request)) ? story.rest ?? story.plan : story.plan));
  llm.on({ purpose: 'research.deep.gaps' }, () => JSON.stringify({ queries: (story.gaps ?? []).map((gap) => ({ new: 'other words', ...gap })) }));
  llm.on({ purpose: 'research.deep.read' }, (request) => JSON.stringify(readAnswer(story, textOf(request))));
  llm.on({ purpose: 'research.deep.check' }, (request) => JSON.stringify({
    pairs: pairsIn(textOf(request)).map(({ pair, claim, quote }) => {
      const verdict = story.judge?.(claim, quote) ?? { covered: true, notCovered: [] };
      if (verdict.covered) confirmed.add(claim);
      const isLast = isLastLook(/** @type {any} */ (request).messages[0].content);
      return { pair, ...verdict, ...(isLast && { facts: factsFor({ claim, quote }, verdict.covered) }) };
    }),
    ...(story.answer && { answers: questionsIn(textOf(request)).map(({ pair, question }) => {
      const about = /** @type {any} */ (pairsIn(textOf(request)).find((one) => one.pair === pair));
      return { pair, words: about.quote, limit: '', when: 'now', ...story.answer?.(question, about) };
    }) }),
  }));
  llm.on({ purpose: 'research.deep.shorten' }, (request) => JSON.stringify({
    pairs: pairsIn(textOf(request)).map(({ pair, claim }) => ({ pair, claim: story.shorten?.(claim) ?? '' })),
  }));
  llm.on({ purpose: 'research.deep.conflicts' }, (request) => JSON.stringify({
    disagreements: [...textOf(request).matchAll(/^Disagreement (\d+)/gm)].map(([, number]) => ({ number: Number(number), reason: 'not known', sentence: '' })),
  }));
  llm.on({ purpose: 'research.deep.write' }, (request) => {
    const prompt = textOf(request);
    const claims = [...prompt.matchAll(/^(c\d+) \([^)]*\): (.*)$/gm)].map(([, id, text]) => ({ id, text }));
    const sentences = story.write?.(claims, prompt) ?? claims.map(({ id, text }) => ({ sentence: text, claims: [id] }));
    return JSON.stringify({ sentences, notUsed: [] });
  });
}

/* ───────────── the world ───────────── */

/**
 * @param {import('node:test').TestContext} t
 * @param {Story} story
 * @param {{ tools?: Parameters<typeof fakeCapabilities>[0], research?: object, script?: (llm: ReturnType<typeof createMockLlm>) => void }} [options]
 *   `script`: answers that come before those of the honest model
 */
export function createWorld(t, story, { tools = [], research, script } = {}) {
  const clock = createFakeClock(Date.UTC(2026, 10, 3, 12));
  const db = createTestDb(clock);
  const bus = createEventBus();
  const settings = createSettingsStore(db, clock);
  if (research) settings.set('research', research);
  const llm = createMockLlm();
  const web = fakeWeb(story);
  const capabilities = fakeCapabilities(tools);
  const kb = createResearchBase({ db, clock, web });
  /** What the checking call confirmed. @type {Set<string>} */
  const confirmed = new Set();
  script?.(llm);
  scriptHonestModel(story, llm, confirmed);
  const newEngine = () => {
    const engine = createEngine({
      db, bus, clock, logger: createLogger({ scope: 'test', level: 'error' }),
      getServices: () => /** @type {any} */ ({ db, bus, clock, settings, llm, web, research: kb, capabilities }),
      sleepFn: async (ms) => clock.advance(ms),
    });
    registerResearchKind(engine);
    t.after(() => engine.shutdown());
    return engine;
  };
  const engine = newEngine();
  t.after(() => db.close());
  /** @param {object} [input] */
  const create = (input) => engine.createRun({
    kind: 'research', title: 'Research', input: { question: story.question, depth: 'deep', ...input },
  }).id;
  return {
    clock, db, bus, settings, llm, web, capabilities, kb, confirmed, engine, newEngine, create,
    /** Runs to the end, checks the note and gives the output. @param {object} [input] */
    async run(input) {
      const run = await engine.runToCompletion(create(input));
      assert.equal(run.status, 'succeeded', `${run.error?.code} ${run.error?.message}`);
      checkNote(/** @type {any} */ (run.output), { kb, confirmed, question: story.question });
      return /** @type {any} */ (run.output);
    },
  };
}

/* ───────────── the check of a finished note ───────────── */

/** Lines that the program writes itself and that say nothing about the subject. */
const OF_THE_PROGRAM = new RegExp(`^(?:${[
  '\\*\\*Please note:\\*\\*', 'This is what the sources say', 'We did not find an answer', 'We could not search',
  'Web access is turned off', 'The list holds what', 'We could not find out why', 'They seem to ', 'The language model gave no usable',
  'We could not read what we found', 'We count as “', 'We could not find out whether', 'Not counted, because',
  'a source says that it is not “', 'not “', 'The sources we found do not decide', 'This report makes no choice',
  'Das sagen die Quellen', 'Wir haben keine Antwort gefunden', 'Die Liste enthält', 'Nicht mitgezählt',
  '\\*\\*Bitte beachten:\\*\\*', 'The question itself stayed open: ', 'Die Frage selbst bleibt offen: ',
  'The question takes something for granted, and we found nothing',
  'Die Frage setzt etwas voraus, und wir haben nichts',
  'We found no source that ', 'Wir haben keine Quelle gefunden, die ', 'Wir konnten nicht herausfinden',
  'What we found does not fit the question', 'Was wir gefunden haben, passt',
  'Compare this with what the register ', 'Zum Vergleich, was das Register ',
].join('|')})`);
/**
 * What the program copies itself from the entry of a register or a project, with a day or a version from the quotation.
 */
const COPIED = new RegExp(`^(?:${['The register(?: \\S+)? shows version ', 'The code of \\S+ was last changed on ',
  'Im Register(?: \\S+)? steht Version ', 'Der Code von \\S+ wurde zuletzt am '].join('|')})`);
const FRAME = new Set(/** @type {const} */ (['sure', 'missing', 'evidence', 'made']).flatMap(headingsOf));

/**
 * No sentence without a checked claim, and no quote that is not on its page: read from the finished note, not from what
 * the program thinks of it.
 * @param {{ noteId: string, answerMd: string, citations: any[], report: any }} output
 * @param {{ kb: any, confirmed: Set<string>, question: string }} world
 */
export function checkNote({ noteId, answerMd, citations, report }, { kb, confirmed, question }) {
  const note = kb.listNotes({}).find((/** @type {any} */ { id }) => id === noteId);
  assert.equal(note?.answerMd, answerMd);
  assert.deepEqual(note.citations, citations);
  const pageOf = (/** @type {any} */ { sourceId }) => kb.getSource(sourceId)?.text ?? '';
  for (const citation of citations) {
    for (const piece of citation.quote.split(' [...] ')) {
      assert.ok(isQuoteFrom(piece, pageOf(citation)), `not on ${citation.uri}: ${piece}`);
    }
  }
  // A claim was confirmed by the checking call, or it is a quote.
  for (const { text, citations: numbers } of report.claims) {
    const isQuote = COPIED.test(text) || citations.some((citation) => numbers.includes(citation.n) && isQuoteFrom(text.replace(' [...] ', ' '), citation.quote.replace(' [...] ', ' ')));
    assert.ok(confirmed.has(text) || isQuote, `nobody confirmed: ${text}`);
    assert.ok(numbers.length > 0, `without a source: ${text}`);
  }
  // The report writes "2026-03-09" of a register as "9 March 2026".
  // Behind a statement from an old page the program puts its year, which stands in the title of the page.
  const plain = (/** @type {string} */ text) => text.replace(/\s*\[\d+\]/g, '')
    .replace(/ \((?:partly as of|as of|zum Teil Stand|Stand) \d{4}\)/, '')
    .replace(/\b(\d{4}-\d\d-\d\d)\b/g, (day) => new Date(day).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' }))
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const checked = new Set([...confirmed, ...report.claims.map((/** @type {any} */ { text }) => text)].map(plain));
  for (const section of answerMd.trim().split(/^## /m).slice(1)) {
    const [title, ...lines] = section.trim().split('\n');
    if (FRAME.has(title)) continue;
    for (const line of lines.filter((text) => text.trim() !== '' && !/^\|(?:---| Name)/.test(text))) {
      if (OF_THE_PROGRAM.test(line)) continue;
      // The last cell of the list counts sources, and the answer counts things: the program counts both.
      const said = line.replace(/^\| (.*) \| \d+ \|$/, '$1').replace(/^- /, '')
        .replace(/^(?:We found|Gefunden haben wir) \d+: /, '');
      // In a sentence about several things each has its number behind its name, so only its end makes a new one.
      const pieces = said.replace(/(\[\d+\][.!?”"]+|[.!?]”(?: ?\[\d+\])+) (?=[^[|])/g, '$1\n').split(line.startsWith('|') ? / \| / : '\n');
      // Without a fact that was asked for, the row has its sources behind the statement and not behind the name.
      const isNamedLater = line.startsWith('| ') && !/\[\d+\]/.test(pieces[0]) && /\[\d+\]$/.test(pieces[1] ?? '');
      for (const sentence of isNamedLater ? pieces.slice(1) : pieces) {
        if (OF_THE_PROGRAM.test(sentence) || /^(?:not found|nicht gefunden)$/.test(sentence)) continue;
        const numbers = [...sentence.matchAll(/\[(\d+)\]/g)].map(([, n]) => Number(n));
        // A sentence of the writer is one of the checked statements, or somebody has looked at it again.
        // What is not counted on a list stands below it as "name: reason".
        const reason = /^(?:The list|Die Liste)/.test(title) ? sentence.replace(/^[^|:]+: (?=\S)/, '') : sentence;
        if (OF_THE_PROGRAM.test(reason)) continue;
        const own = plain(reason.replace(/^(?:But another source|Another one|The same page also|The page on \S+ also) says: /, '')
          .replace(/^A paper that was withdrawn said: /, ''));
        const isMade = /^(?:\||- \*\*)/.test(line) || said !== line.replace(/^- /, '') || / steht auf \S+(?:, nicht wörtlich)?: /.test(sentence);
        assert.ok(isMade || checked.has(own), `nobody looked at this sentence: ${sentence}`);
        assert.ok(numbers.length > 0 && numbers.every((n) => citations[n - 1]?.n === n), `without a source: ${sentence}`);
        const known = [question, ...numbers.map((n) => `${citations[n - 1].quote} ${citations[n - 1].title}`)].join(' ');
        for (const [figure] of sentence.replace(/\[\d+\]/g, '').matchAll(/\d[\d.,]*\d|\d/g)) {
          // "1,500 metres" is "1.500 Meter" in a German report.
          const other = figure.replace(/[.,]/g, (sign) => (sign === '.' ? ',' : '.'));
          assert.ok(known.includes(figure) || known.includes(other), `${figure} stands in no source: ${sentence}`);
        }
      }
    }
  }
}

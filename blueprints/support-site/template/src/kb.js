// @ts-check
/**
 * Knowledge base: articles that answer questions in the chat, and their search (SPEC §4 "kb").
 * Owns the table kb_articles; the full-text index `kb_fts` follows it through triggers.
 *
 * The FAQ of site.config.json is copied into the table at every start. An admin may switch such an article off, tag
 * it or give it another answer; its question stays tied to the file, because the public page shows the same FAQ.
 */
import { asId, cleanText, pick } from './customers.js';
import { clamp, HttpError, validationError } from './util.js';

/** @typedef {import('./app.js').App} App */

/**
 * @typedef {{ id: number, question: string, answer: string, tags: string, enabled: number,
 *   source: 'config' | 'admin', created_at: number, updated_at: number }} Article row of `kb_articles`
 * @typedef {{ id: number, question: string, answer: string, score: number }} SearchHit
 *   `score` is 0–1: roughly the share of the query's meaningful words that the article covers
 * @typedef {{ question?: string, answer?: string, tags?: string | string[], enabled?: boolean | 0 | 1 }} ArticleInput
 *
 * @typedef {object} KbService
 * @property {(query: string, limit?: number) => SearchHit[]} search  best first, enabled articles only; default 4
 * @property {() => Article[]} list
 * @property {(input: ArticleInput) => Article} create
 * @property {(id: number, patch: ArticleInput) => Article} update
 * @property {(id: number) => void} remove
 * @property {() => { added: number, updated: number, removed: number }} syncFromConfig
 */

const MAX_QUESTION = 300;
const MAX_ANSWER = 4000;
const MAX_TAGS = 300;
const MAX_TOKENS = 16;

/** Credit for a word found in the question or tags, in the answer, and for a word that only begins alike. */
const WEIGHT_TITLE = 1;
const WEIGHT_ANSWER = 0.6;
const WEIGHT_SIMILAR = 0.7;

/** Words that say nothing about the topic. Without them "do you have…" would match every other question. */
const STOPWORDS = new Set(('a about all also am an and any are as at be been but by can could did do does for from get '
  + 'give had has have hello hey hi how i if in is it its just know let like me much my need no not of on or our '
  + 'please she so some tell than thank thanks that the their them then there these they this to too us want was we '
  + 'were what when where which who will with would yes you your d ll m re s t ve').split(' '));

/** @param {string} text @returns {string[]} lower-case words without accents */
function words(text) {
  // Only Latin accents are dropped, as the index does; the vowel signs of Indic scripts are part of the word.
  return text.normalize('NFKD').replace(/[\u0300-\u036f]+/g, '').normalize('NFC').toLowerCase()
    .match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
}

/** @param {string} text @returns {string[]} distinct words that carry the topic, or all when there are none */
function keywords(text) {
  const all = [...new Set(words(text))];
  const meaningful = all.filter((word) => !STOPWORDS.has(word));
  return (meaningful.length > 0 ? meaningful : all).slice(0, MAX_TOKENS);
}

/** Whether one word continues the other: "deliver" / "delivery". @param {string} a @param {string} b */
function similar(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

/** Identity of a question, whatever its spacing, case and final punctuation. @param {string} question */
const questionKey = (question) => question.toLowerCase().replace(/[\s?!.]+/g, ' ').trim();

/** @param {App} app @returns {KbService} */
function createKbService(app) {
  const { db, clock, config } = app;

  /** @returns {Article[]} */
  const list = () => /** @type {any[]} */ (db.all('SELECT * FROM kb_articles ORDER BY id'));

  /** @param {unknown} id @returns {Article} */
  const need = (id) => {
    const article = db.get('SELECT * FROM kb_articles WHERE id = ?', asId(id));
    if (!article) throw new HttpError(404, 'This article does not exist.');
    return /** @type {any} */ (article);
  };

  /**
   * @param {string} question @param {string} answer @param {string} tags @param {boolean} enabled
   * @param {'config' | 'admin'} source
   */
  const insert = (question, answer, tags, enabled, source) => db.run(
    'INSERT INTO kb_articles (question, answer, tags, enabled, source, created_at, updated_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
    question, answer, tags, enabled, source, clock.now(), clock.now(),
  ).lastInsertRowid;

  /** @returns {{ added: number, updated: number, removed: number }} */
  const syncFromConfig = () => db.tx(() => {
    const result = { added: 0, updated: 0, removed: 0 };
    const articles = list();
    const overridden = new Set(articles.filter((a) => a.source === 'admin').map((a) => questionKey(a.question)));
    const left = articles.filter((a) => a.source === 'config');
    for (const { q, a } of config.faq) {
      const key = questionKey(q);
      if (overridden.has(key)) continue; // the owner wrote a better answer; two would contradict each other
      const index = left.findIndex((article) => questionKey(article.question) === key);
      if (index < 0) {
        insert(q, a, '', true, 'config');
        result.added++;
        continue;
      }
      const [article] = left.splice(index, 1);
      if (article.question === q && article.answer === a) continue;
      db.run(
        'UPDATE kb_articles SET question = ?, answer = ?, updated_at = ? WHERE id = ?',
        q, a, clock.now(), article.id,
      );
      result.updated++;
    }
    for (const article of left) {
      db.run('DELETE FROM kb_articles WHERE id = ?', article.id);
      result.removed++;
    }
    return result;
  });

  return {
    list,
    syncFromConfig,

    create(input) {
      const { question, answer, tags, enabled } = readArticle(input);
      return db.tx(() => {
        const id = insert(question, answer, tags, enabled, 'admin');
        syncFromConfig(); // the new article may replace one from the file
        return need(id);
      });
    },

    update(id, patch) {
      return db.tx(() => {
        const article = need(id);
        const next = readArticle(patch, article);
        let { source } = article;
        if (source === 'config' && next.question !== article.question) {
          throw new HttpError(409, 'This question comes from site.config.json. Change it there, or switch this article '
            + 'off and add a new one.');
        }
        if (source === 'config' && next.answer !== article.answer) source = 'admin'; // or the next start would undo it
        db.run(
          'UPDATE kb_articles SET question = ?, answer = ?, tags = ?, enabled = ?, source = ?, '
            + 'updated_at = ? WHERE id = ?',
          next.question, next.answer, next.tags, next.enabled, source, clock.now(), article.id,
        );
        syncFromConfig();
        return need(article.id);
      });
    },

    remove(id) {
      db.tx(() => {
        const article = need(id);
        if (article.source === 'config') {
          throw new HttpError(409, 'This article comes from site.config.json and would return at the next start. '
            + 'Switch it off instead, or remove it from the file.');
        }
        db.run('DELETE FROM kb_articles WHERE id = ?', article.id);
        syncFromConfig(); // brings back the original when this was a replacement
      });
    },

    search(query, limit = 4) {
      const max = Number.isFinite(limit) ? clamp(Math.trunc(limit), 1, 50) : 4;
      const tokens = keywords(cleanText(query, 1000));
      if (tokens.length === 0) return [];

      /**
       * Ids of enabled articles with this word (or another form of it) in the given columns.
       * @param {string} columns @param {string} token @returns {Set<number>}
       */
      const matching = (columns, token) => new Set(db.all(
        'SELECT a.id FROM kb_fts f JOIN kb_articles a ON a.id = f.rowid WHERE kb_fts MATCH ? AND a.enabled = 1',
        // Tokens hold letters, marks and digits only; quoting also disarms the operators AND, OR, NOT and NEAR.
        `{${columns}} : "${token}"`,
      ).map((row) => row.id));
      const index = tokens.map((token) => ({
        token, title: matching('question tags', token), answer: matching('answer', token),
      }));

      /** @type {SearchHit[]} */
      const hits = [];
      for (const article of list()) {
        if (!article.enabled) continue;
        const title = [...new Set([...keywords(article.question), ...words(article.tags)])];
        const body = words(article.answer);
        let credit = 0;
        let titleHits = 0;
        for (const { token, title: inTitle, answer: inAnswer } of index) {
          const exact = inTitle.has(article.id);
          const near = !exact && title.some((word) => similar(word, token));
          if (exact || near) titleHits++;
          credit += Math.max(
            exact ? WEIGHT_TITLE : 0,
            near ? WEIGHT_TITLE * WEIGHT_SIMILAR : 0,
            inAnswer.has(article.id) ? WEIGHT_ANSWER : 0,
            !exact && !near && body.some((word) => similar(word, token)) ? WEIGHT_ANSWER * WEIGHT_SIMILAR : 0,
          );
        }
        if (credit === 0) continue;
        // Of two articles that cover the query, the one that is about nothing else is the better answer.
        const focus = Math.min(1, titleHits / Math.max(1, keywords(article.question).length));
        const score = clamp(0.85 * (credit / tokens.length) + 0.15 * focus, 0, 1);
        hits.push({
          id: article.id, question: article.question, answer: article.answer, score: Math.round(score * 1000) / 1000,
        });
      }
      return hits.sort((a, b) => b.score - a.score || a.id - b.id).slice(0, max);
    },
  };
}

/**
 * Validate the fields of an article; missing ones keep the current value.
 * @param {Record<string, any>} input @param {Article} [current]
 * @returns {{ question: string, answer: string, tags: string, enabled: boolean }}
 */
function readArticle(input, current) {
  /** @param {string} key @param {number} max */
  const text = (key, max) => {
    const value = pick(input, key);
    if (value === undefined) return current ? /** @type {any} */ (current)[key] : '';
    return cleanText(value, max, { multiline: key === 'answer' });
  };
  const rawTags = pick(input, 'tags');
  const question = text('question', MAX_QUESTION);
  const answer = text('answer', MAX_ANSWER);
  const tags = Array.isArray(rawTags)
    ? cleanText(rawTags.map((tag) => cleanText(tag, 60)).filter(Boolean).join(', '), MAX_TAGS) : text('tags', MAX_TAGS);
  const enabled = pick(input, 'enabled') ?? (current ? current.enabled : true);
  /** @type {Record<string, string>} */
  const problems = {};
  if (!question) problems.question = 'Enter a question.';
  if (!answer) problems.answer = 'Enter an answer.';
  if (![true, false, 0, 1].includes(enabled)) problems.enabled = 'Must be true or false.';
  if (Object.keys(problems).length > 0) throw validationError(problems);
  return { question, answer, tags, enabled: Boolean(enabled) };
}

/**
 * Attaches `app.services.kb` and copies the FAQ into the database.
 * @param {App} app
 */
export function install(app) {
  const kb = createKbService(app);
  app.services.kb = kb;
  kb.syncFromConfig();
}

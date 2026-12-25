// @ts-check
/**
 * Research base: a searchable store of web pages, files, texts and research notes (ARCHITECTURE.md §9).
 *
 * Every source is cut into overlapping chunks. A chunk exists twice, in `kb_chunks` and in the full-text index
 * `kb_fts` (rowid = chunk id); SQLite does not link the two, so both are always changed in one transaction. The copies
 * of AutoForge's lessons have an index of their own, `kb_lesson_fts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, ForgeError, NotFoundError, ValidationError, errorMessage } from '../core/errors.js';
import { isProbablyBinary } from '../core/fsx.js';
import { clamp, isPlainObject, newId, safeJsonParse, sha256 } from '../core/util.js';
import { estimateTokens } from '../llm/text.js';

/**
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').KbHit} KbHit
 * @typedef {import('../types.js').KbNote} KbNote
 * @typedef {import('../types.js').KbSource} KbSource
 * @typedef {import('../types.js').ResearchBase} ResearchBase
 * @typedef {import('../types.js').WebClient} WebClient
 */

/** Collection used when the caller names none. */
export const DEFAULT_COLLECTION = 'general';

/**
 * AutoForge keeps copies of its lessons here (src/lessons/service.js). They are texts about customers, messages and
 * pages, so they fit almost every question and would take the places of what a person saved. That is why every query
 * leaves them out unless it names the collection. Leaving them out of the result is not enough: the rank of a passage
 * depends on how rare its words are in the whole index, so they are in another one. Sources that people put into this
 * collection are no copies.
 */
export const LESSONS_COLLECTION = 'lessons';
/** How a lesson's copy is named: `lesson:<id>`. */
export const LESSON_URI_PREFIX = 'lesson:';
/** For rows `s` of kb_sources. */
const IS_LESSON_COPY = `(s.collection = '${LESSONS_COLLECTION}'
  AND substr(s.uri, 1, ${LESSON_URI_PREFIX.length}) = '${LESSON_URI_PREFIX}')`;
/** Only the named collection, or everything but the copies of lessons. */
const IN_SCOPE = `(CASE WHEN :collection IS NULL THEN NOT ${IS_LESSON_COPY} ELSE s.collection = :collection END)`;

/**
 * Created here and not by a migration, because nothing else reads it and it can be filled again from the chunks. Same
 * columns and words as `kb_fts` in src/core/schema.js.
 */
const LESSON_INDEX_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS kb_lesson_fts USING fts5 (
  title, text, source_id UNINDEXED, collection UNINDEXED, tokenize = 'porter unicode61')`;
const LESSON_CHUNKS = `SELECT c.id FROM kb_chunks c JOIN kb_sources s ON s.id = c.source_id WHERE ${IS_LESSON_COPY}`;

const CHUNK_CHARS = 1200;
const OVERLAP_CHARS = 150;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TITLE_CHARS = 300;
const MAX_QUERY_TERMS = 64;
const DEFAULT_HITS = 8;
const MAX_HITS = 50;
const SOURCE_KINDS = ['url', 'file', 'text', 'note'];

/**
 * Private key inside `kb_sources.meta`: how many leading characters each chunk shares with the one before it.
 * The schema has no column for the full text, and without this it could not be rebuilt exactly from the chunks.
 */
const OVERLAPS_KEY = '_overlaps';

const SOURCE_COLUMNS = `s.id, s.kind, s.uri, s.title, s.collection, s.content_hash, s.bytes, s.meta, s.created_at,
  s.updated_at, (SELECT COUNT(*) FROM kb_chunks c WHERE c.source_id = s.id) AS chunk_count`;

/**
 * @param {{ db: Db, clock: Clock, web?: Pick<WebClient, 'fetchPage'> }} deps `web` is needed by `addUrl` only
 * @returns {ResearchBase}
 */
export function createResearchBase({ db, clock, web }) {
  separateLessons(db);

  /** @type {ResearchBase['addText']} */
  function addText(input) {
    if (!isPlainObject(input) || typeof input.text !== 'string') {
      throw new ValidationError('A research source needs its content as text.', [
        { path: 'text', message: 'must be text' },
      ]);
    }
    const kind = input.kind ?? 'text';
    if (!SOURCE_KINDS.includes(kind)) {
      throw new ValidationError(`Unknown source kind "${kind}". Use one of: ${SOURCE_KINDS.join(', ')}.`);
    }
    const text = normalizeText(input.text);
    const uri = String(input.uri ?? '').trim();
    const title = cleanTitle(input.title) || cleanTitle(uri) || 'Untitled';
    if (text === '') {
      throw new ValidationError(`"${title}" contains no text, so there is nothing to store.`, [
        { path: 'text', message: 'must not be empty' },
      ]);
    }
    const collection = collectionName(input.collection);
    const hash = sha256(text);
    const spans = chunkSpans(text);
    /** @type {Record<string, unknown>} */
    const meta = { ...(input.meta ?? {}) };
    delete meta[OVERLAPS_KEY];
    if (spans.length > 1) {
      meta[OVERLAPS_KEY] = spans.map((span, i) => (i === 0 ? 0 : spans[i - 1].end - span.start));
    }
    const metaJson = toJson(meta);
    const index = collection === LESSONS_COLLECTION && uri.startsWith(LESSON_URI_PREFIX) ? 'kb_lesson_fts' : 'kb_fts';

    const id = db.tx(() => {
      const existing = db.get('SELECT id FROM kb_sources WHERE collection = ? AND content_hash = ?', [
        collection,
        hash,
      ]);
      if (existing) return /** @type {string} */ (existing.id);
      const now = clock.now();
      const sourceId = newId('src', now);
      db.run(
        `INSERT INTO kb_sources (id, kind, uri, title, collection, content_hash, bytes, meta, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [sourceId, kind, uri, title, collection, hash, Buffer.byteLength(text), metaJson, now, now],
      );
      spans.forEach(({ start, end }, ord) => {
        const chunk = text.slice(start, end);
        const { lastInsertRowid } = db.run('INSERT INTO kb_chunks (source_id, ord, text, tokens) VALUES (?, ?, ?, ?)', [
          sourceId,
          ord,
          chunk,
          estimateTokens(chunk),
        ]);
        db.run(`INSERT INTO ${index} (rowid, title, text, source_id, collection) VALUES (?, ?, ?, ?, ?)`, [
          lastInsertRowid,
          title,
          chunk,
          sourceId,
          collection,
        ]);
      });
      return sourceId;
    });
    const source = findSource(id);
    if (!source) throw new ForgeError(`The source "${title}" disappeared while it was being stored. Try again.`);
    return source;
  }

  /** @param {string} id @returns {KbSource | undefined} */
  function findSource(id) {
    const row = db.get(`SELECT ${SOURCE_COLUMNS} FROM kb_sources s WHERE s.id = ?`, [id]);
    return row ? toSource(row) : undefined;
  }

  return {
    addText,

    async addUrl(url, options = {}) {
      if (!web) throw new ConfigError('This research base has no web client, so it cannot add web pages.');
      const page = await web.fetchPage(url);
      if (page.text.trim() === '') {
        throw new ValidationError(`${page.url} has no readable text (it may need JavaScript), so nothing was stored.`);
      }
      return addText({
        kind: 'url',
        uri: page.url,
        title: page.title || page.url,
        text: page.text,
        collection: options.collection,
        meta: { contentType: page.contentType },
      });
    },

    addFile(filePath, options = {}) {
      const file = path.resolve(filePath);
      return addText({
        kind: 'file',
        uri: file,
        title: options.title || path.basename(file),
        text: readTextFile(file),
        collection: options.collection,
      });
    },

    search(query, options = {}) {
      const match = toFtsQuery(query);
      if (match === '') return [];
      const limit = toLimit(options.limit, DEFAULT_HITS, MAX_HITS);
      const collection = options.collection || null;
      // bm25() is negative, and lower is better.
      const find = (/** @type {'kb_fts' | 'kb_lesson_fts'} */ index) => db.all(
        `SELECT f.rowid AS chunk_id, f.source_id, s.title, s.uri, s.collection, f.text,
                snippet(${index}, 1, '[', ']', '…', 32) AS snippet, bm25(${index}, 3.0, 1.0) AS rank
         FROM ${index} f JOIN kb_sources s ON s.id = f.source_id
         WHERE ${index} MATCH :match AND ${IN_SCOPE}
         ORDER BY rank, f.rowid LIMIT :limit`,
        { match, collection, limit },
      );
      const rows = collection === LESSONS_COLLECTION
        ? [...find('kb_fts'), ...find('kb_lesson_fts')]
          .sort((a, b) => Number(a.rank) - Number(b.rank) || Number(a.chunk_id) - Number(b.chunk_id)).slice(0, limit)
        : find('kb_fts');
      return rows.map((/** @type {any} */ row) => ({
        chunkId: row.chunk_id,
        sourceId: row.source_id,
        title: row.title,
        uri: row.uri,
        collection: row.collection,
        snippet: row.snippet,
        text: row.text,
        score: -row.rank,
      }));
    },

    getSource(id) {
      const row = db.get(`SELECT ${SOURCE_COLUMNS} FROM kb_sources s WHERE s.id = ?`, [id]);
      if (!row) return undefined;
      const overlaps = parseObject(row.meta)[OVERLAPS_KEY];
      const chunks = db.all('SELECT text FROM kb_chunks WHERE source_id = ? ORDER BY ord', [id]);
      const text = chunks
        .map((chunk, i) => String(chunk.text).slice(Array.isArray(overlaps) ? Number(overlaps[i]) || 0 : 0))
        .join('');
      return { ...toSource(row), text };
    },

    listSources(options = {}) {
      return db
        .all(
          `SELECT ${SOURCE_COLUMNS} FROM kb_sources s WHERE ${IN_SCOPE}
           ORDER BY s.created_at DESC, s.id DESC LIMIT :limit OFFSET :offset`,
          {
            collection: options.collection || null,
            limit: toLimit(options.limit, 100, 500),
            offset: Math.max(0, Math.trunc(Number(options.offset)) || 0),
          },
        )
        .map(toSource);
    },

    removeSource(id) {
      return db.tx(() => {
        for (const index of ['kb_fts', 'kb_lesson_fts']) {
          db.run(`DELETE FROM ${index} WHERE rowid IN (SELECT id FROM kb_chunks WHERE source_id = ?)`, [id]);
        }
        db.run('DELETE FROM kb_chunks WHERE source_id = ?', [id]);
        return db.run('DELETE FROM kb_sources WHERE id = ?', [id]).changes > 0;
      });
    },

    saveNote(note) {
      const now = clock.now();
      /** @type {KbNote} */
      const saved = {
        id: newId('note', now),
        topic: note.topic,
        question: note.question,
        answerMd: note.answerMd,
        citations: note.citations ?? [],
        collection: collectionName(note.collection),
        runId: note.runId ?? null,
        createdAt: now,
      };
      db.run(
        `INSERT INTO kb_notes (id, topic, question, answer_md, citations, collection, run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          saved.id,
          saved.topic,
          saved.question,
          saved.answerMd,
          JSON.stringify(saved.citations),
          saved.collection,
          saved.runId,
          now,
        ],
      );
      return saved;
    },

    listNotes(options = {}) {
      return db
        .all(
          `SELECT * FROM kb_notes WHERE (:collection IS NULL OR collection = :collection)
           ORDER BY created_at DESC, id DESC LIMIT :limit`,
          { collection: options.collection || null, limit: toLimit(options.limit, 100, 500) },
        )
        .map((/** @type {any} */ row) => ({
          id: row.id,
          topic: row.topic,
          question: row.question,
          answerMd: row.answer_md,
          citations: safeJsonParse(row.citations, []),
          collection: row.collection,
          runId: row.run_id ?? null,
          createdAt: row.created_at,
        }));
    },

    stats() {
      // What people see is what they saved; the copies of lessons are counted apart.
      const row = /** @type {{ sources: number, chunks: number, notes: number, lessons: number }} */ (
        db.get(`SELECT (SELECT COUNT(*) FROM kb_sources s WHERE NOT ${IS_LESSON_COPY}) AS sources,
                       (SELECT COUNT(*) FROM kb_chunks c JOIN kb_sources s ON s.id = c.source_id
                        WHERE NOT ${IS_LESSON_COPY}) AS chunks,
                       (SELECT COUNT(*) FROM kb_notes) AS notes,
                       (SELECT COUNT(*) FROM kb_sources s WHERE ${IS_LESSON_COPY}) AS lessons`)
      );
      const collections = db
        .all('SELECT collection FROM kb_sources UNION SELECT collection FROM kb_notes ORDER BY collection')
        .map((r) => String(r.collection));
      return { ...row, collections };
    },
  };
}

/**
 * Give the copies of lessons their own index. A version of AutoForge before this one put them into the common index, and
 * may do so again when somebody goes back to it for a while.
 * @param {Db} db
 */
function separateLessons(db) {
  db.exec(LESSON_INDEX_SQL);
  const isMixed = db.get(`SELECT 1 FROM kb_fts WHERE rowid IN (${LESSON_CHUNKS}) LIMIT 1`);
  if (!isMixed) return;
  db.tx(() => {
    db.run(`DELETE FROM kb_fts WHERE rowid IN (${LESSON_CHUNKS})`);
    db.run(`INSERT INTO kb_lesson_fts (rowid, title, text, source_id, collection)
            SELECT c.id, s.title, c.text, s.id, s.collection FROM kb_chunks c JOIN kb_sources s ON s.id = c.source_id
            WHERE ${IS_LESSON_COPY} AND c.id NOT IN (SELECT rowid FROM kb_lesson_fts)`);
  });
}

/**
 * Cut text into overlapping chunks, preferring paragraph, then line or sentence, then word boundaries. Text without
 * any boundary is cut hard, but never between the halves of a surrogate pair.
 * @param {string} text
 * @returns {string[]} exact slices of `text`, in order
 */
export function chunkText(text) {
  return chunkSpans(text).map(({ start, end }) => text.slice(start, end));
}

/** @param {string} text @returns {Array<{ start: number, end: number }>} */
function chunkSpans(text) {
  /** @type {Array<{ start: number, end: number }>} */
  const spans = [];
  let start = 0;
  while (text.length - start > CHUNK_CHARS) {
    const end = chunkEnd(text, start);
    spans.push({ start, end });
    start = overlapStart(text, end);
  }
  if (start < text.length) spans.push({ start, end: text.length });
  return spans;
}

/** @param {string} text @param {number} start @returns {number} more than half a chunk after `start` */
function chunkEnd(text, start) {
  const from = start + CHUNK_CHARS / 2;
  const window = text.slice(from, start + CHUNK_CHARS);
  const paragraph = window.lastIndexOf('\n\n');
  if (paragraph !== -1) return from + paragraph + 2;
  const boundary = lastMatchEnd(window, /\n|[.!?…]["')\]]*\s|[。！？]/g) || lastMatchEnd(window, /\s/g);
  return boundary ? from + boundary : avoidSplitPair(text, start + CHUNK_CHARS);
}

/** Where the chunk after the one ending at `end` begins. @param {string} text @param {number} end */
function overlapStart(text, end) {
  const from = end - OVERLAP_CHARS;
  const window = text.slice(from, end);
  for (const boundary of [/\n|[.!?…]["')\]]*\s|[。！？]/g, /\s/g]) {
    for (const match of window.matchAll(boundary)) {
      const at = match.index + match[0].length;
      // A boundary at the very end would leave no overlap at all.
      if (window.slice(at).trim() !== '') return from + at;
    }
  }
  return avoidSplitPair(text, from);
}

/** @param {string} text @param {RegExp} pattern global @returns {number} 0 when nothing matches */
function lastMatchEnd(text, pattern) {
  let end = 0;
  for (const match of text.matchAll(pattern)) end = match.index + match[0].length;
  return end;
}

/** @param {string} text @param {number} index @returns {number} `index`, or one less when it would split a pair */
function avoidSplitPair(text, index) {
  return /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(index - 1, index + 1)) ? index - 1 : index;
}

/**
 * Turn free text into an FTS5 query: every word becomes a quoted string, joined with OR. Quoted strings hold only
 * letters, digits and combining marks, so nothing in the input can act as query syntax.
 * @param {unknown} query
 * @returns {string} empty when the query has no searchable word
 */
export function toFtsQuery(query) {
  /** @type {Set<string>} */
  const terms = new Set();
  for (const [word] of String(query ?? '').matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) {
    if (/^(?:AND|OR|NOT|NEAR)$/.test(word)) continue;
    terms.add(word.toLowerCase());
    if (terms.size === MAX_QUERY_TERMS) break;
  }
  return [...terms].map((term) => `"${term}"`).join(' OR ');
}

/** @param {string} text @returns {string} */
function normalizeText(text) {
  // Lone surrogates cannot be stored as UTF-8, and SQLite text functions stop at a NUL character.
  const wellFormed = /** @type {string & { toWellFormed(): string }} */ (text).toWellFormed();
  return wellFormed.replace(/\r\n?/g, '\n').replaceAll('\0', '').trim();
}

/** @param {unknown} title @returns {string} */
function cleanTitle(title) {
  return normalizeText(String(title ?? '').slice(0, MAX_TITLE_CHARS)).replace(/\s+/g, ' ');
}

/** @param {string | undefined} name @returns {string} */
function collectionName(name) {
  return String(name ?? '').trim() || DEFAULT_COLLECTION;
}

/** @param {unknown} value @param {number} fallback @param {number} max @returns {number} */
function toLimit(value, fallback, max) {
  const n = Math.trunc(Number(value ?? fallback));
  return clamp(Number.isNaN(n) ? fallback : n, 1, max);
}

/** @param {unknown} json @returns {Record<string, unknown>} */
function parseObject(json) {
  const value = safeJsonParse(/** @type {string} */ (json), {});
  return isPlainObject(value) ? value : {};
}

/** @param {Record<string, unknown>} meta @returns {string} */
function toJson(meta) {
  try {
    return JSON.stringify(meta);
  } catch (err) {
    throw new ValidationError(`The source metadata cannot be stored as JSON: ${errorMessage(err)}`);
  }
}

/** @param {any} row @returns {KbSource} */
function toSource(row) {
  const { [OVERLAPS_KEY]: _overlaps, ...meta } = parseObject(row.meta);
  return {
    id: row.id,
    kind: row.kind,
    uri: row.uri,
    title: row.title,
    collection: row.collection,
    contentHash: row.content_hash,
    bytes: row.bytes,
    meta,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    chunkCount: row.chunk_count,
  };
}

/** @param {string} file absolute path @returns {string} */
function readTextFile(file) {
  /** @type {Buffer} */
  let data;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new ValidationError(`${file} is not a file. Add the files inside it one by one.`);
    if (stat.size > MAX_FILE_BYTES) {
      throw new ValidationError(
        `${file} is too large for the research base (${(stat.size / 1024 / 1024).toFixed(1)} MB; the limit is 2 MB). ` +
          'Split it into smaller files.',
      );
    }
    data = fs.readFileSync(file);
  } catch (err) {
    if (err instanceof ForgeError) throw err;
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') throw new NotFoundError(`file ${file}`);
    throw new ForgeError(`Cannot read ${file}: ${errorMessage(err)}`, { code: 'E_FILE_READ', details: { file } });
  }
  try {
    if (!isProbablyBinary(data) && !data.includes(0)) return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    // Not valid UTF-8: reported below, like any other content that cannot be read as text.
  }
  throw new ValidationError(`${file} is not a UTF-8 text file. Convert it to text (UTF-8) first.`);
}

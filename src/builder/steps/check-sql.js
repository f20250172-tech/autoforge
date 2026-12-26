// @ts-check
/**
 * The check `sql`: SQLite reads every fixed SQL text of the step's modules, without running it, on an empty database
 * that has all tables of the project. A wrong name of a table or column is then known with the names that are right,
 * and not only as an answer 500 in some test.
 *
 * Judged is only what is a complete statement for certain: a text that is given to the database directly, or that is the
 * whole value of a constant which is used for nothing else. A text in a list, one that depends on a condition, or one that
 * a function returns may be a part of another. A wrong name in it is still an answer 500 in the tests.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { removeDir, resolveInside } from '../../core/fsx.js';
import { runCommand } from '../../core/proc.js';
import { safeJsonParse } from '../../core/util.js';
import { trimLog } from '../../llm/text.js';
import { isFoundationFile } from '../foundation.js';
import { readProjectFile } from '../generate.js';
import { readStructure } from '../js-structure.js';
import { lineAt } from '../js-text.js';
import { listProjectFiles } from '../projects.js';
import { checkOf, notChecked } from './check-result.js';

/** @typedef {import('../generate.js').BuildEnv} BuildEnv */
/** @typedef {import('../../types.js').Failure} Failure */
/** @typedef {import('../../types.js').CheckResult} CheckResult */
/** @typedef {{ file: string, line: number, sql: string }} FixedSql */

export const SQL_CHECK = 'sql';
const PREPARE_MS = 30_000;

/** SQL in capitals. "Select a date", "DELETE" (a method) and "UPDATE REQUIRED" are no SQL. */
const IS_SQL = /^\s*(?:SELECT\s[\s\S]*?\sFROM\s|INSERT\s+(?:OR\s+[A-Z]+\s+)?INTO\s|UPDATE\s+(?:OR\s+[A-Z]+\s+)?\S+\s[\s\S]*?\bSET\s|DELETE\s+FROM\s|WITH\s+(?:RECURSIVE\s+)?\w+\s*(?:\([^)]*\)\s*)?AS\s)/;
/** In whatever letters it is written: it is given to the database directly. */
const BEGINS_LIKE_SQL = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH)\s/i;
const GIVEN_TO_DATABASE = /(?<![\w$])db\s*\.\s*(?:run|get|all)\s*\(\s*$/;

/** `const ALL = '…'`, and a member of an object: `{ one: '…' }`. */
const HAS_NAME = /(?:(?<![\w$.])const\s+([\w$]+)\s*=|[{,]\s*([\w$]+)\s*:)\s*\(?\s*$/;
const OBJECT_NAME = /(?<![\w$.])const\s+([\w$]+)\s*=\s*(?:Object\s*\.\s*freeze\s*\(\s*)?$/;
const PASSED_ON = /(?<![\w$.])(?:import|export)\s*(?:[\w$]+\s*,\s*)?\{[^{}]*$/;
const ENDS = /^\s*\)?(?:\s*[;,})\]]|[^\S\n]*(?:\n|$))/;

/**
 * The complete SQL statements in the texts of some modules.
 * @param {Array<{ file: string, content: string }>} modules
 * @param {Array<{ file: string, content: string }>} [others] modules that may use their constants
 * @returns {FixedSql[]}
 */
export function fixedSql(modules, others = []) {
  const read = modules.map(({ file, content }) => ({ file, content, ...readStructure(content) }));
  const codes = [...read.map(({ code }) => code), ...others.map(({ content }) => readStructure(content).code)];
  /** Every place of a name, with the code before and after it. @param {string} name */
  const placesOf = (name) => codes.flatMap((code) => [...code.matchAll(new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`, 'g'))]
    .map((match) => ({ before: code.slice(0, match.index), after: code.slice(match.index + name.length) })));
  /** Whether everything with this name goes to the database as it is. @param {string} name */
  const isOnlyGiven = (name) => placesOf(name).every(({ before, after }) => {
    const isDeclared = /(?<![\w$.])const\s+$/.test(before) || (/^\s*:/.test(after) && /[{,]\s*$/.test(before));
    return isDeclared || PASSED_ON.test(before) || (GIVEN_TO_DATABASE.test(before.replace(/(?:[\w$]+\s*\.\s*)+$/, '')) && /^\s*[,)]/.test(after));
  });
  /** Whether an object is only asked for its members. @param {string} name */
  const isOnlyRead = (name) => placesOf(name).every(({ before, after }) => /^\s*\.\s*[\w$]/.test(after) || /(?<![\w$.])const\s+$/.test(before) || PASSED_ON.test(before));
  return read.flatMap(({ file, content, code, tokens, around }) => tokens.flatMap(({ type, start, end, value }) => {
    if (type !== 'string' || !BEGINS_LIKE_SQL.test(value)) return [];
    const before = code.slice(0, start);
    const after = code.slice(end);
    const statement = [{ file, line: lineAt(content, start), sql: value }];
    if (GIVEN_TO_DATABASE.test(before)) return /^\s*[,)]/.test(after) ? statement : [];
    if (!IS_SQL.test(value) || /^\s*(?:\+|\.|\?|\[)/.test(after) || !ENDS.test(after)) return [];
    const named = HAS_NAME.exec(before);
    if (named?.[1] !== undefined) return isOnlyGiven(named[1]) ? statement : [];
    const object = OBJECT_NAME.exec(code.slice(0, Math.max(0, around[start])))?.[1];
    return named?.[2] !== undefined && object !== undefined && isOnlyRead(object) && isOnlyGiven(named[2]) ? statement : [];
  }));
}

/**
 * Runs in the project: opens an empty database the way the service does. The answer goes into a file, because what the
 * project prints could look like one.
 */
const PREPARE = `
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadFeatures } from './lib/features.js';
import { DATABASE_FILE, openDatabase } from './lib/database.js';
const [folder, question, answer] = process.argv.slice(1);
const features = await loadFeatures();
openDatabase(folder, [], Date.now(), () => {}, features).close();
const db = new DatabaseSync(folder + '/' + DATABASE_FILE);
const refused = JSON.parse(fs.readFileSync(question, 'utf8')).map((sql) => {
  try {
    db.prepare(sql);
    return null;
  } catch (err) {
    return String(err?.message ?? err);
  }
});
const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') ORDER BY rowid").all()
  .map(({ name }) => name).filter((name) => !/^(?:lib|sqlite)_/.test(name))
  .map((name) => name + '(' + db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(name).map((column) => column.name).join(', ') + ')');
db.close();
fs.writeFileSync(answer, JSON.stringify({ refused, tables }));
process.exit(0);
`;

/**
 * @param {BuildEnv} env @param {string[]} texts
 * @returns {Promise<{ refused: Array<string | null>, tables: string[] } | { problem: string }>}
 */
async function prepare(env, texts) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'forge-sql-'));
  try {
    const [data, question, answer] = ['data', 'question.json', 'answer.json'].map((name) => path.join(dir, name));
    await fsp.writeFile(question, JSON.stringify(texts));
    const res = await runCommand({
      cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', PREPARE, data, question, answer],
      cwd: env.projectDir, timeoutMs: PREPARE_MS, signal: env.signal,
    });
    const found = safeJsonParse(fs.existsSync(answer) ? fs.readFileSync(answer, 'utf8') : '', /** @type {any} */ (null));
    if (res.code === 0 && Array.isArray(found?.refused)) return found;
    const message = res.stderr.split('\n').find((line) => /^\w*Error\b.*:/.test(line)) ?? res.stderr;
    return { problem: res.timedOut ? 'it did not answer in time' : trimLog(message, 500) || 'it gave no answer' };
  } finally {
    await removeDir(dir);
  }
}

/**
 * The modules for the server that the step wrote, or all of them; `others`: those that were there already.
 * @param {BuildEnv} env
 */
async function serverModules(env) {
  const files = [...new Set([...env.own ?? [], ...await listProjectFiles(env.projectDir)])];
  const all = files.filter((file) => /\.m?js$/.test(file) && !/^(?:public|test)\//.test(file) && !isFoundationFile(env, file)).sort()
    .flatMap((file) => {
      const content = readProjectFile(env.projectDir, file);
      return content === null ? [] : [{ file, content }];
    });
  const isJudged = (/** @type {{ file: string }} */ { file }) => !env.own || env.own.has(file);
  return { modules: all.filter(isJudged), others: all.filter((one) => !isJudged(one)) };
}

/**
 * @param {BuildEnv} env
 * @returns {Promise<{ check: CheckResult, failures: Failure[] }>}
 */
export async function checkSql(env) {
  const started = Date.now();
  const { modules, others } = await serverModules(env);
  const texts = fixedSql(modules, others);
  if (texts.length === 0) return { check: checkOf(SQL_CHECK, started, [], 'the modules have no fixed SQL text'), failures: [] };
  if (!['lib/features.js', 'lib/database.js'].every((file) => fs.existsSync(resolveInside(env.projectDir, file)))) {
    return { check: notChecked(SQL_CHECK, 'the project has no database of the foundation to try its SQL on'), failures: [] };
  }
  const result = await prepare(env, texts.map(({ sql }) => sql));
  // Why the project does not start is said by the tests and the smoke run.
  if ('problem' in result) return { check: notChecked(SQL_CHECK, `the database of the project could not be made: ${result.problem}`), failures: [] };
  const failures = texts.flatMap(({ file, line, sql }, i) => {
    const message = result.refused[i];
    if (message === null) return [];
    return [{
      check: SQL_CHECK, title: `${file}: SQLite refuses an SQL text: ${message}`, files: [file], ownFault: true,
      detail: `${file}:${line} ${message}\nThe text: ${sql.replace(/\s+/g, ' ').trim().slice(0, 400)}\n`
        + `The tables of the project with their columns: ${result.tables.join('; ').slice(0, 2500) || 'there are none: a table is made in feature.migrations'}`,
    }];
  }).slice(0, 20);
  return { check: checkOf(SQL_CHECK, started, failures, `SQLite accepts all ${texts.length} fixed SQL text(s)`), failures };
}

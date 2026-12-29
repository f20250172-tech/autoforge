// @ts-check
/**
 * The folder of one measurement. Every report and every mark is a file of its own, written as soon as it is there, so
 * a measurement that takes days of free model calls can stop at any time and goes on where it stopped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ConfigError, ConflictError, errorMessage } from '../../core/errors.js';
import { writeFileAtomic } from '../../core/fsx.js';
import { acquireDaemonLock } from '../../scheduler/lock.js';
import { judgeSlug } from './judge-model.js';

/**
 * @typedef {import('./code-checks.js').CodeChecks} CodeChecks
 * @typedef {import('./code-checks.js').Handover} Handover
 * @typedef {import('./judge.js').Judgement} Judgement
 * @typedef {import('./questions.js').LiveValues} LiveValues
 * @typedef {import('./questions.js').Question} Question
 * @typedef {'small' | 'medium' | 'large'} Size
 *
 * @typedef {object} Bot what is measured
 * @property {string} version of AutoForge
 * @property {string} code a short form of all files of the research bot
 * @property {string[]} tools installed tools that it asks, with their version
 * @property {string[]} models that may answer, in this order
 *
 * @typedef {object} Plan
 * @property {number} createdAt
 * @property {'smoke' | 'all'} kind
 * @property {number} runs per question
 * @property {Size} size of a research
 * @property {string[]} judges "provider/model"
 * @property {string} set fingerprint of the questions
 * @property {string} [measuring] fingerprint of the program that measures, with the prompt of the judge. Measurements
 *   from before 28 December 2026 have none
 * @property {Bot} bot
 *
 * @typedef {{ question: Question, run: number }} Task `run` from 1
 *
 * @typedef {object} RunRecord
 * @property {string} question id
 * @property {number} run
 * @property {number} attempt
 * @property {'finished' | 'broken' | 'disturbed' | 'not measured'} state `broken`: no report came out, and that counts
 *   as nothing found; `disturbed`: the web or the models did not work, so it says nothing about the bot and is tried
 *   once more; `not measured`: that failed in the same way, so there will be no result
 * @property {string} why '' when it finished
 * @property {LiveValues | null} live
 * @property {Omit<Handover, 'pages'> | null} output its pages are in a file of their own
 * @property {CodeChecks | null} checks
 * @property {number} startedAt
 * @property {number} endedAt
 *
 * @typedef {{ question: string, run: number, attempt: number, runId: string, live: LiveValues | null,
 *   startedAt: number }} Pending the research that is going on
 *
 * @typedef {{ done: Record<string, Judgement>, result: import('./calibrate.js').Calibration | null }} CalibrationFile
 *   `result` is null as long as reports are missing
 *
 * @typedef {ReturnType<typeof openFolder>} Folder
 */

const FORMAT = 1;
const PLAN = 'measurement.json';
const PENDING = 'going-on.json';
const LOCK = 'running.lock';

/** @param {string} dir @returns {boolean} */
export const isMeasurement = (dir) => fs.existsSync(path.join(dir, PLAN));

/** Nothing is in it but the lock of a measurement that stopped before it began. @param {string} dir */
export const isFree = (dir) => !fs.existsSync(dir)
  || (fs.statSync(dir).isDirectory() && fs.readdirSync(dir).every((name) => name === LOCK));

/**
 * Makes a folder that nobody else has. Two measurements that start in the same minute would choose the same name, so
 * the first free name is the one that can really be made.
 * @param {string} parent
 * @param {string} name
 * @returns {string}
 */
export function makeOwnFolder(parent, name) {
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  for (let n = 1; ; n += 1) {
    const dir = path.join(parent, n === 1 ? name : `${name}-${n}`);
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      return dir;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST') throw err;
    }
  }
}

/** @param {string} file @returns {any} null when there is no such file */
function read(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ConfigError(`${file} is damaged: ${errorMessage(err)}. Delete it, and this part is measured again.`);
  }
}

/** @param {string} file @param {unknown} value */
const write = (file, value) => writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);

/**
 * @param {string} dir
 */
export function openFolder(dir) {
  // The reports of these questions lie apart, so that nobody opens them by chance: see docs/MEASURING.md.
  const nameOf = (/** @type {Task} */ { question, run }) => path.join(
    question.split === 'held-out' ? 'not-to-be-read' : 'reports', `${question.id}-${run}`,
  );
  const reportFile = (/** @type {Task} */ task) => path.join(dir, `${nameOf(task)}.json`);
  const judgeDir = (/** @type {string} */ judge) => path.join(dir, 'judges', judgeSlug(judge));
  const markFile = (/** @type {string} */ judge, /** @type {Task} */ task) => (
    path.join(judgeDir(judge), `${nameOf(task)}.json`));
  return {
    dir,

    /**
     * Only one window may work on a measurement. Whoever has no lock may read, but not write.
     * @returns {{ release(): void }}
     */
    lock() {
      try {
        return acquireDaemonLock(path.join(dir, LOCK));
      } catch (err) {
        if (!(err instanceof ConflictError)) throw err;
        throw new ConflictError('Somebody is working on this measurement right now, in another window.');
      }
    },
    /** The reports answer the questions of the test. They must not get into a repository. */
    keepOutOfGit() {
      fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
    },

    /** @returns {Plan} */
    plan() {
      const plan = read(path.join(dir, PLAN));
      if (plan?.format !== FORMAT) throw new ConfigError(`${dir} holds no measurement that this version can read.`);
      return plan;
    },
    /** @param {Plan} plan */
    async savePlan(plan) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      await write(path.join(dir, PLAN), { format: FORMAT, ...plan });
      this.keepOutOfGit();
    },

    /** @returns {Pending | null} */
    pending: () => read(path.join(dir, PENDING)),
    /** @param {Pending | null} pending */
    async savePending(pending) {
      if (pending) await write(path.join(dir, PENDING), pending);
      else fs.rmSync(path.join(dir, PENDING), { force: true });
    },

    /** @param {Task} task @returns {RunRecord | null} */
    report: (task) => read(reportFile(task)),
    /** @param {Task} task @param {RunRecord} record @param {Handover['pages']} pages */
    async saveReport(task, record, pages) {
      const packed = gzipSync(JSON.stringify(pages));
      await writeFileAtomic(path.join(dir, `${nameOf(task)}.pages.json.gz`), packed);
      await write(reportFile(task), record);
    },
    /** @param {Task} task @returns {Handover['pages']} the texts of the pages of a report, by address */
    pages: (task) => JSON.parse(
      gunzipSync(fs.readFileSync(path.join(dir, `${nameOf(task)}.pages.json.gz`))).toString('utf8'),
    ),

    /** Only what is written about a report changes, not its pages. @param {Task} task @param {RunRecord} record */
    saveRecord: (task, record) => write(reportFile(task), record),

    /** @param {string} judge @param {Task} task @returns {Judgement | null} */
    judgement: (judge, task) => read(markFile(judge, task)),
    /** @param {string} judge @param {Task} task @param {Judgement} judgement */
    saveJudgement: (judge, task, judgement) => write(markFile(judge, task), judgement),
    /** @param {Task} task A new report needs new marks. */
    removeJudgements(task) {
      const all = path.join(dir, 'judges');
      // These are names of folders already, not names of judges.
      const folders = fs.existsSync(all) ? fs.readdirSync(all) : [];
      for (const folder of folders) fs.rmSync(path.join(all, folder, `${nameOf(task)}.json`), { force: true });
    },

    /**
     * The calibration of a judge, also one that is half done.
     * @param {string} judge
     * @returns {CalibrationFile}
     */
    calibration: (judge) => read(path.join(judgeDir(judge), 'calibration.json')) ?? { done: {}, result: null },
    /** @param {string} judge @param {CalibrationFile} calibration */
    saveCalibration: (judge, calibration) => write(path.join(judgeDir(judge), 'calibration.json'), calibration),
  };
}

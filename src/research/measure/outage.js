// @ts-check
/**
 * What to do when something outside of the bot is broken.
 *
 * Without the internet, with a wrong key or with a search engine that refuses programs every research comes to nothing.
 * That says nothing about the bot, so it must not be counted, and no call should be spent on more of it. One question
 * whose source is closed fails each time, too, but it says nothing about the others: so only different questions count.
 */
import { ForgeError } from '../../core/errors.js';

/**
 * @typedef {import('./folder.js').Folder} Folder
 * @typedef {import('./folder.js').RunRecord} RunRecord
 * @typedef {import('./folder.js').Task} Task
 */

const MOST_IN_A_ROW = 3;
const NOTHING_FOUND = 'No search on the web found anything. Perhaps the search engine refuses programs at the moment.';
const NOTHING_OPENED = 'No page could be opened, although the search had results. Perhaps this network lets the search '
  + 'through and blocks other websites.';

/** @param {RunRecord} record @returns {boolean} whether the reason may lie outside of the bot */
export const isUseless = ({ state, output }) => (
  state === 'disturbed' || state === 'not measured' || output?.foundNothing === true || output?.openedNothing === true);

/** @param {RunRecord} record that came to nothing @returns {RunRecord} so that it is not counted, and asked again */
export const asDisturbed = (record) => ({
  ...record, state: 'disturbed', why: record.why || (record.output?.foundNothing ? NOTHING_FOUND : NOTHING_OPENED),
});

/** @param {Task[]} row reports that came to nothing, one after the other @returns {boolean} */
export const isOutage = (row) => questionsIn(row) >= MOST_IN_A_ROW;

/** @param {Task[]} row */
const questionsIn = (row) => new Set(row.map(({ question }) => question.id)).size;

/**
 * The row as it was when the measurement stopped, from the saved reports.
 *
 * Whoever sees that the internet is gone presses Ctrl+C after the first or the second report. Without a stop the third
 * one would have shown that it was an outage, and nothing would have been counted. So these reports are not counted
 * either, and are asked once more.
 *
 * A row that was long enough goes on as well. Whoever starts again too early would else get two more reports from the
 * same outage, and they would count. So the first one that comes to nothing stops the measurement again, and the first
 * good one ends the row.
 * @param {Folder} folder
 * @param {Task[]} tasks of the whole measurement
 * @returns {Promise<Task[]>}
 */
export async function rowAtStart(folder, tasks) {
  const done = tasks.flatMap((task) => {
    const record = folder.report(task);
    return record ? [{ task, record }] : [];
  }).sort((a, b) => a.record.endedAt - b.record.endedAt);
  const lastGood = done.findLastIndex(({ record }) => !isUseless(record));
  const row = done.slice(lastGood + 1).map(({ task }) => task);
  const isComplete = done.length === tasks.length && done.every(({ record }) => record.state !== 'disturbed');
  // A row that is long enough was put aside already, or the program ended just before it could.
  if (!isComplete || isOutage(row)) await reopen(folder, row);
  return row;
}

/**
 * @param {Folder} folder
 * @param {Task[]} row
 * @returns {Promise<never>}
 */
export async function giveUp(folder, row) {
  await reopen(folder, row);
  const why = folder.report(row[row.length - 1])?.why;
  throw new ForgeError(`The research failed with ${questionsIn(row)} different questions in a row, so something is `
    + `wrong that has nothing to do with them. ${why} These reports are not counted, and are asked again when you go `
    + 'on. Before that, look whether this computer reaches the internet, and whether "forge doctor" finds a problem. '
    + 'If both are fine, wait an hour or two: search engines and free models often refuse only for a while.');
}

/** @param {Folder} folder @param {Task[]} tasks */
async function reopen(folder, tasks) {
  for (const task of tasks) {
    const record = /** @type {RunRecord} */ (folder.report(task));
    if (record.state === 'disturbed') continue;
    await folder.saveRecord(task, asDisturbed(record));
  }
}

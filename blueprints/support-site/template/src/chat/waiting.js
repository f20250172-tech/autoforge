// @ts-check
/**
 * Who waits for a person: the one rule for the alerts, the bundles, the reminders and the list in the admin area
 * (SPEC §15 "Waiting for a person"). Whoever needs to know asks here, so that no path can forget a case.
 *
 * A chat waits when the last message of the customer got no answer and none is coming, or when the customer was promised
 * somebody of the team. The chat engine puts such a chat into the status `pending_human` (see `awaitTeam` there). It
 * stays there until the team answers, hands it back to the assistant or closes it, whatever the customer writes next.
 * Opening the chat is enough only when the last message of the customer has an answer and the assistant goes on. A chat that somebody of the team has taken
 * over waits whenever it has a message that nobody of the team has opened.
 */

/** Condition (SQL) for rows of `conversations`. @param {string} [alias] of the table */
export const waitsForPerson = (alias = 'conversations') => `(${alias}.status = 'pending_human' `
  + `OR (${alias}.status = 'open' AND ${alias}.mode = 'human' AND ${alias}.unread_admin > 0))`;

/** @param {import('../db.js').Db} db @param {number} id conversation */
export const isWaiting = (db, id) => (
  db.get(`SELECT 1 AS yes FROM conversations WHERE id = ? AND ${waitsForPerson()}`, id) !== undefined);

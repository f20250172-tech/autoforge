// @ts-check
import { DEFAULT_COLLECTION } from './kb.js';

/**
 * Stores the answer of a run as a note. A crash between saving the note and recording the step must not leave two.
 * @param {import('../types.js').RunContext} ctx
 * @param {{ question: string, answerMd: string, citations: import('../types.js').KbNote['citations'],
 *   collection: string | undefined }} answer
 * @returns {string} id of the note
 */
export function saveOnce(ctx, { question, answerMd, citations, collection }) {
  const { research } = ctx.services;
  const existing = research.listNotes({ collection, limit: 50 }).find((note) => note.runId === ctx.runId);
  if (existing) return existing.id;
  const topic = question.replace(/\s+/g, ' ').slice(0, 120);
  const note = { topic, question, answerMd, citations, collection: collection ?? DEFAULT_COLLECTION };
  return research.saveNote({ ...note, runId: ctx.runId }).id;
}

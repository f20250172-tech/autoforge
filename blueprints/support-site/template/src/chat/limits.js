// @ts-check
/**
 * When the assistant stops answering a person on WhatsApp by itself.
 *
 * Every reply there costs money or uses up the month's free messages, and the other side may be a program: an away
 * message that answers our answer would go on for ever. All counts come from the stored messages, so a restart changes
 * nothing. What the team writes and updates about orders do not count.
 */
import { safeJsonParse } from '../util.js';

/** @typedef {import('./engine.js').Conversation} Conversation */

/**
 * @typedef {'limit_hour' | 'limit_day' | 'same_text' | 'not_sure'} StopReason   also the reason of `chat.handoff`
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Automatic replies to one person, over all their conversations. */
export const REPLIES_PER_HOUR = 15;
export const REPLIES_PER_DAY = 40;
/** The same text for the third time in a row comes from a program, or from somebody the assistant cannot help. */
export const SAME_TEXTS = 3;
/** After this many "I'm not sure" in a row a person takes over. */
export const UNSURE_ANSWERS = 3;

/** @param {string} body */
const simplified = (body) => body.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * @param {object} deps
 * @param {import('../db.js').Db} deps.db
 * @param {{ now(): number }} deps.clock
 * @param {(conversation: Conversation) => { sql: string, params: Record<string, any> }} deps.samePerson
 *   condition for the conversations `c` of one person
 */
export function createReplyLimits({ db, clock, samePerson }) {
  /**
   * The newest messages of a conversation since the assistant was switched on there.
   * @param {Conversation} conversation @param {'in' | 'out'} direction @param {number} count
   */
  const newest = ({ id, state }, direction, count) => db.all(
    'SELECT body, sender, meta FROM messages WHERE conversation_id = ? AND direction = ? AND id > ? AND created_at > ? '
      + 'ORDER BY id DESC LIMIT ?',
    id, direction, state.countFrom, clock.now() - DAY_MS, count,
  ).map((row) => ({ body: String(row.body), sender: row.sender, meta: safeJsonParse(row.meta, {}) }));

  return {
    /**
     * Why no further automatic reply may go to this person now.
     * @param {Conversation} conversation with the message to answer already stored
     * @returns {StopReason | null}
     */
    reached(conversation) {
      if (conversation.channel !== 'whatsapp') return null;
      const { sql, params } = samePerson(conversation);
      const now = clock.now();
      const sent = db.get(
        'SELECT COUNT(*) AS day, COALESCE(SUM(m.created_at > :hour), 0) AS hour FROM messages m '
          + "JOIN conversations c ON c.id = m.conversation_id WHERE c.channel = 'whatsapp' AND (c.id = :id OR "
          + `${sql}) AND m.direction = 'out' AND m.sender = 'bot' AND m.created_at > :day`,
        { ...params, id: conversation.id, hour: now - HOUR_MS, day: now - DAY_MS },
      );
      if (Number(sent?.day) >= REPLIES_PER_DAY) return 'limit_day';
      if (Number(sent?.hour) >= REPLIES_PER_HOUR) return 'limit_hour';
      const texts = newest(conversation, 'in', SAME_TEXTS);
      // Pictures and messages that were only stored got no answer, so they are no sign of a loop.
      const repeated = texts.length === SAME_TEXTS && texts.every(({ body, meta }) => (
        meta.autoReply !== false && simplified(body) === simplified(texts[0].body)));
      return repeated ? 'same_text' : null;
    },

    /**
     * Whether another "I'm not sure" would be one too many.
     * @param {Conversation} conversation
     */
    unsureTooOften(conversation) {
      if (conversation.channel !== 'whatsapp') return false;
      const answers = newest(conversation, 'out', UNSURE_ANSWERS - 1);
      return answers.length === UNSURE_ANSWERS - 1
        && answers.every(({ sender, meta }) => sender === 'bot' && meta.fallback === true);
    },
  };
}

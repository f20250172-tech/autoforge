// @ts-check
/**
 * When the assistant stops answering a person on WhatsApp by itself.
 *
 * Every reply there costs money or uses up the month's free messages, and the other side may be a program: an away
 * message that answers our answer would go on for ever. All counts come from the stored messages, so a restart changes
 * nothing. What the team writes and updates about orders do not count.
 *
 * People run into these limits, too: a customer who sends the tracking code again and again, or is simply impatient. So
 * a stop is told to the person once, a stop because of repeated text or of the hourly limit ends by itself, and while
 * it lasts everything but the repeated text reaches the owner (src/notify/index.js).
 */
import { safeJsonParse } from '../util.js';

/** @typedef {import('./engine.js').Conversation} Conversation */

/**
 * @typedef {'limit_hour' | 'limit_day' | 'same_text' | 'not_sure'} StopReason   also the reason of `chat.handoff`
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Automatic replies to one person, over all their conversations. The message that says that the team takes over comes
 * on top, once per stop.
 */
export const REPLIES_PER_HOUR = 15;
export const REPLIES_PER_DAY = 40;
/** The same text for the third time in a row comes from a program, or from somebody the assistant cannot help. */
export const SAME_TEXTS = 3;
/** Only within this time: a tracking code sent every few hours is an honest question each time. */
export const SAME_TEXT_MS = 30 * 60 * 1000;
/** After this time a stop because of repeated text or of the hourly limit is over, whatever the person writes. */
export const STOP_ENDS_MS = 3 * HOUR_MS;
/** Stops that end by themselves. */
const PASSING = ['same_text', 'limit_hour'];
/** Confirmations of "stop" and "start" in one conversation in 24 hours. The wish itself is always carried out. */
export const CONSENT_ANSWERS_PER_DAY = 6;
/** After this many "I'm not sure" in a row a person takes over. */
export const UNSURE_ANSWERS = 3;

/** @param {string} body */
const simplified = (body) => body.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether a text is the one that brought the assistant to a stop: probably another program that goes on by itself.
 * @param {import('../db.js').Db} db @param {{ state?: Partial<Conversation['state']> }} conversation
 * @param {string} body
 */
export function repeatsStop(db, { state }, body) {
  const cause = db.get('SELECT body FROM messages WHERE id = ?', state?.stoppedBy ?? 0)?.body;
  return typeof cause === 'string' && simplified(cause) === simplified(body);
}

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
    'SELECT body, sender, meta, created_at FROM messages WHERE conversation_id = ? AND direction = ? AND id > ? '
      + 'AND created_at > ? ORDER BY id DESC LIMIT ?',
    id, direction, state.countFrom, clock.now() - DAY_MS, count,
  ).map((row) => ({
    body: String(row.body), sender: row.sender, meta: safeJsonParse(row.meta, {}), at: Number(row.created_at),
  }));

  /**
   * The limits in numbers, which no text of the person ends.
   * @param {Conversation} conversation @returns {'limit_hour' | 'limit_day' | null}
   */
  const atCeiling = (conversation) => {
    const { sql, params } = samePerson(conversation);
    const now = clock.now();
    const sent = db.get(
      'SELECT COUNT(*) AS day, COALESCE(SUM(m.created_at > :hour), 0) AS hour FROM messages m '
        + "JOIN conversations c ON c.id = m.conversation_id WHERE c.channel = 'whatsapp' AND (c.id = :id OR "
        + `${sql}) AND m.direction = 'out' AND m.sender = 'bot' AND m.created_at > :day`,
      { ...params, id: conversation.id, hour: now - HOUR_MS, day: now - DAY_MS },
    );
    if (Number(sent?.day) >= REPLIES_PER_DAY) return 'limit_day';
    return Number(sent?.hour) >= REPLIES_PER_HOUR ? 'limit_hour' : null;
  };

  return {
    /**
     * Whether the assistant may go on after a stop, now that this text has arrived.
     * @param {Conversation} conversation @param {string} body
     */
    isOver(conversation, body) {
      const { stopped, stoppedAt } = conversation.state;
      if (stopped === null || !PASSING.includes(stopped) || atCeiling(conversation) !== null) return false;
      const now = clock.now();
      // A start in the future means that the clock was set back.
      return stoppedAt > now || now - stoppedAt >= STOP_ENDS_MS || !repeatsStop(db, conversation, body);
    },

    /** Whether "stop" or "start" may be confirmed once more. @param {Conversation} conversation */
    mayConfirmConsent({ id }) {
      const sent = db.get(
        "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND sender = 'bot' AND created_at > ? "
          + "AND json_extract(meta, '$.consent') = 1", id, clock.now() - DAY_MS,
      );
      return Number(sent?.n) < CONSENT_ANSWERS_PER_DAY;
    },

    /**
     * Why no further automatic reply may go to this person now.
     * @param {Conversation} conversation with the message to answer already stored
     * @returns {StopReason | null}
     */
    reached(conversation) {
      if (conversation.channel !== 'whatsapp') return null;
      const ceiling = atCeiling(conversation);
      if (ceiling) return ceiling;
      const texts = newest(conversation, 'in', SAME_TEXTS);
      // Pictures and messages that were only stored got no answer, so they are no sign of a loop.
      const repeated = texts.length === SAME_TEXTS && texts.every(({ body, meta }) => (
        meta.autoReply !== false && simplified(body) === simplified(texts[0].body)))
        && texts[0].at - texts[SAME_TEXTS - 1].at <= SAME_TEXT_MS;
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

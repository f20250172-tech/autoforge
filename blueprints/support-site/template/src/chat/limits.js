// @ts-check
/**
 * When the assistant stops answering a person on WhatsApp by itself.
 *
 * Every reply there costs money or uses up the month's free messages, and the other side may be a program: an away
 * message that answers our answer would go on for ever. All counts come from the stored messages, so a restart changes
 * nothing. What the team writes and updates about orders do not count.
 *
 * People run into these limits, too: a customer who sends the tracking code again and again, or is simply impatient. So
 * a stop is told to the person once, while it lasts everything but the repeated text reaches the owner
 * (src/notify/index.js), and every stop ends by itself as soon as the limits have room again:
 *
 * - repeated text (`same_text`): when a different text comes, at the latest after 6 hours;
 * - 15 replies in an hour (`limit_hour`): when a different text comes, at the latest after 1 hour;
 * - 40 replies in a day (`limit_day`) and three times "I'm not sure" (`not_sure`): after 24 hours in which nothing looked
 *   like a program, which is the same text three times within 30 minutes.
 *
 * "Thank you" and "ok" are no different text: they answer the promise that a person is coming. The chat stays on the
 * list of those who wait for a person, also when the assistant answers again (waiting.js).
 */
import { detectIntent } from './rules.js';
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
/** After this time a stop is over, whatever the person writes. */
export const STOP_ENDS_MS = Object.freeze({
  same_text: 6 * HOUR_MS, limit_hour: HOUR_MS, limit_day: DAY_MS, not_sure: DAY_MS,
});
/** Stops that a different text ends before. */
const PASSING = ['same_text', 'limit_hour'];
/** While the assistant is stopped, the same text is no news for so long after the last time. */
export const SAME_AS_CAUSE_MS = 6 * HOUR_MS;
/** Most messages looked at for the signs of a program. */
const MAX_LOOKED_AT = 500;
/** Confirmations of "stop" and "start" in one conversation in 24 hours. The wish itself is always carried out. */
export const CONSENT_ANSWERS_PER_DAY = 6;
/** After this many "I'm not sure" in a row a person takes over. */
export const UNSURE_ANSWERS = 3;

/** @param {string} body */
const simplified = (body) => body.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether a text is the one that brought the assistant to a stop.
 * @param {import('../db.js').Db} db @param {{ state?: Partial<Conversation['state']> }} conversation @param {string} body
 */
function isCause(db, { state }, body) {
  const cause = db.get('SELECT body FROM messages WHERE id = ?', state?.stoppedBy ?? 0)?.body;
  return typeof cause === 'string' && simplified(cause) === simplified(body);
}

/**
 * Whether a message only repeats a text that came since the assistant stopped, or the one that stopped it: probably
 * another program that goes on by itself, and no news for the owner. Hours later the same words are a new question.
 * @param {import('../db.js').Db} db
 * @param {{ id: number, state?: Partial<Conversation['state']> }} conversation
 * @param {{ id: number, body: string, created_at: number }} message as stored
 */
export function repeatsStop(db, conversation, { id, body, created_at: at }) {
  if (!conversation.state?.stopped) return false;
  return db.all(
    "SELECT body FROM messages WHERE conversation_id = ? AND direction = 'in' AND id < ? AND id >= ? AND created_at > ?",
    conversation.id, id, conversation.state.stoppedBy ?? 0, at - SAME_AS_CAUSE_MS,
  ).some((row) => simplified(String(row.body)) === simplified(body));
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

  /**
   * When the person last wrote like a program does: the same text three times within SAME_TEXT_MS.
   * @param {Conversation} conversation @returns {number} 0: not within a day
   */
  const lastLoop = ({ id }) => {
    const texts = db.all("SELECT body, created_at AS at FROM messages WHERE conversation_id = ? AND direction = 'in' "
      + 'AND created_at > ? ORDER BY id DESC LIMIT ?', id, clock.now() - DAY_MS, MAX_LOOKED_AT)
      .map((row) => ({ body: simplified(String(row.body)), at: Number(row.at) }));
    const found = texts.findIndex(({ body, at }, i) => {
      const others = texts.slice(i + 1, i + SAME_TEXTS);
      return others.length === SAME_TEXTS - 1 && others.every((other) => other.body === body)
        && at - others[SAME_TEXTS - 2].at <= SAME_TEXT_MS;
    });
    return found < 0 ? 0 : texts[found].at;
  };

  return {
    /**
     * Whether the assistant may go on after a stop, now that this text has arrived and is stored.
     * @param {Conversation} conversation @param {string} body
     */
    isOver(conversation, body) {
      const { stopped, stoppedAt } = conversation.state;
      if (stopped === null || atCeiling(conversation) !== null) return false;
      const now = clock.now();
      if (stoppedAt > now) return true; // the clock was set back
      const lasts = STOP_ENDS_MS[/** @type {StopReason} */ (stopped)] ?? DAY_MS;
      if (!PASSING.includes(stopped)) return now - Math.max(stoppedAt, lastLoop(conversation)) >= lasts;
      if (now - stoppedAt >= lasts) return true;
      return !isCause(db, conversation, body)
        && !['thanks', 'ack', 'bye'].includes(detectIntent(body, { channel: conversation.channel }).intent);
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

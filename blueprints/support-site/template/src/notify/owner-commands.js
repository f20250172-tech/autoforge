// @ts-check
/**
 * Commands the owner sends by WhatsApp (SPEC §7 "Owner commands").
 *
 * Parsing is pure and knows nothing about the site. Which words belong to the stage and which to the note depends on
 * the configured stages, so `status` keeps them together until it is executed.
 */
import { CANCELLED } from '../config.js';
import { formatCode, normalizeCodeInput } from '../orders.js';
import { errorMessage, HttpError } from '../util.js';
import { formatPhone } from '../whatsapp/phone.js';
import { oneLine, statusLabel } from './templates.js';

/** @typedef {import('../app.js').App} App */

/**
 * @typedef {{ command: 'help' | 'orders' | 'leads' }} SimpleCommand
 * @typedef {{ command: 'status', code: string, stageAndNote: string }} StatusCommand   code in stored form
 * @typedef {{ command: 'reply', conversationId: number, text: string }} ReplyCommand
 * @typedef {{ command: 'ai', on: boolean, conversationId: number }} AiCommand
 * @typedef {{ command: 'invalid', name: 'status' | 'reply' | 'ai', problem: string }} InvalidCommand
 *   a known command with unusable arguments; `problem` is the answer
 * @typedef {{ command: 'unknown' }} UnknownCommand
 * @typedef {SimpleCommand | StatusCommand | ReplyCommand | AiCommand | InvalidCommand | UnknownCommand} OwnerCommand
 */

const MAX_ITEMS = 10;

const USAGE = Object.freeze({
  status: 'Use: status <order code> <stage> [note]\nFor example: status ABCD-2345 ready',
  reply: 'Use: reply <chat number> <text>\nFor example: reply 12 We are open until six.',
  ai: 'Use: ai on <chat number> or ai off <chat number>\nFor example: ai off 12',
});

/** Answer to `help` and to everything that is not a command. */
export const HELP_TEXT = [
  'Commands:',
  'orders – open orders',
  'leads – new enquiries',
  'status <code> <stage> [note] – update an order; the stage can be its name, the beginning of it, or its number',
  'reply <chat number> <text> – answer a chat',
  'ai on <chat number> / ai off <chat number> – automatic replies in a chat',
  'help – this list',
].join('\n');

/** @param {string} raw @returns {number | null} */
function readId(raw) {
  const digits = /^#?(\d{1,15})[:,.]?$/.exec(raw)?.[1];
  return digits && Number(digits) > 0 ? Number(digits) : null;
}

/** @param {InvalidCommand['name']} name @param {string} [problem] @returns {InvalidCommand} */
const invalid = (name, problem) => ({
  command: 'invalid', name, problem: problem ? `${problem}\n${USAGE[name]}` : USAGE[name],
});

/** @param {string} args @returns {OwnerCommand} */
function parseStatus(args) {
  if (!args) return invalid('status');
  const [, first, afterFirst] = /** @type {RegExpExecArray} */ (/^(\S+)\s*([\s\S]*)$/.exec(args));
  /** @param {string} text */
  const read = (text) => normalizeCodeInput(text.replace(/[:,;.]$/, ''));
  const code = read(first);
  if (code) return { command: 'status', code, stageAndNote: afterFirst };
  // People also type the code with a space: "status abcd 2345 ready".
  const spaced = /^(#?\w{4})\s*[-\u2010-\u2015]?\s*(\w{4}[:,;.]?)(?:\s+([\s\S]*))?$/.exec(args);
  const joined = spaced && read(spaced[1] + spaced[2]);
  if (joined) return { command: 'status', code: joined, stageAndNote: spaced[3] ?? '' };
  return invalid('status', `"${oneLine(first, 40)}" is not an order code.`);
}

/** @param {string} args @returns {OwnerCommand} */
function parseReply(args) {
  if (!args) return invalid('reply');
  const [, target, text] = /** @type {RegExpExecArray} */ (/^(\S+)\s*([\s\S]*)$/.exec(args));
  const conversationId = readId(target);
  if (conversationId === null) return invalid('reply', `"${oneLine(target, 40)}" is not a chat number.`);
  if (!text) return invalid('reply', 'The text of your reply is missing.');
  return { command: 'reply', conversationId, text };
}

/** @param {string} args @returns {OwnerCommand} */
function parseAi(args) {
  const match = /^(on|off)(?:\s+(\S+))?$/i.exec(args);
  if (!match) return invalid('ai');
  if (!match[2]) return invalid('ai', 'The chat number is missing.');
  const conversationId = readId(match[2]);
  if (conversationId === null) return invalid('ai', `"${oneLine(match[2], 40)}" is not a chat number.`);
  return { command: 'ai', on: match[1].toLowerCase() === 'on', conversationId };
}

/**
 * @param {unknown} text message as typed on a phone
 * @returns {OwnerCommand}
 */
export function parseOwnerCommand(text) {
  if (typeof text !== 'string') return { command: 'unknown' };
  const clean = text.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u0000]/g, '').trim();
  const [, word, args] = /^\/?([a-z]+)(?:[.!?:]*(?:\s+([\s\S]*))?)$/i.exec(clean) ?? [];
  const rest = (args ?? '').trim();
  switch (word?.toLowerCase()) {
    case 'help':
      return { command: 'help' };
    case 'orders':
    case 'leads':
      // "orders are late today" is a sentence, not a command.
      return rest ? { command: 'unknown' }
        : { command: /** @type {'orders' | 'leads'} */ (word.toLowerCase()) };
    case 'status':
      return parseStatus(rest);
    case 'reply':
      return parseReply(rest);
    case 'ai':
      return parseAi(rest);
    default:
      return { command: 'unknown' };
  }
}

/* ------------------------------------------------------------------------------------------ stages */

/** @typedef {{ key: string, label: string }} Stage */

/** Letter case, accents, dashes and underscores do not matter. @param {string} text */
const fold = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** @param {readonly Stage[]} stages */
const stageList = (stages) => stages.map(({ label }, i) => `${i + 1} ${label}`).concat('or: cancelled').join('\n');

/**
 * Find the stage at the beginning of a text; the rest is the note.
 *
 * The longest phrase that fits wins ("on its way" before "on"). A phrase that names one stage exactly while more
 * words lead to another one is reported as ambiguous: the wrong choice would be sent to the customer.
 * @param {string} text `<stage key | label prefix | number> [note]`
 * @param {readonly Stage[]} stages in order, without "cancelled"
 * @returns {{ stage: Stage, note: string } | { problem: string }}
 */
export function resolveStage(text, stages) {
  const words = [...text.matchAll(/\S+/g)];
  if (words.length === 0) return { problem: `The stage is missing. Stages:\n${stageList(stages)}` };
  /** @param {number} count @returns {string} what follows the first words */
  const after = (count) => text.slice(words[count - 1].index + words[count - 1][0].length)
    .replace(/^\s*(?:[-–—:,;]+\s+)?/, '').trim();

  const number = /^#?(\d+)[.):,]?$/.exec(words[0][0]);
  if (number) {
    const stage = stages[Number(number[1]) - 1];
    if (stage) return { stage, note: after(1) };
    return { problem: `There is no stage ${oneLine(number[1], 10)}. Stages:\n${stageList(stages)}` };
  }

  const all = [...stages, { key: CANCELLED, label: 'Cancelled' }].map((stage) => ({
    stage, names: [fold(stage.key), fold(stage.label)].filter(Boolean),
  }));
  /** @type {{ stage: Stage, count: number } | null} */
  let exact = null;
  /** @type {{ stages: Stage[], count: number } | null} */
  let begun = null;
  for (let count = Math.min(words.length, 12); count >= 1 && !(exact && begun); count--) {
    const phrase = fold(text.slice(0, words[count - 1].index + words[count - 1][0].length));
    if (!phrase) continue;
    const same = all.find(({ names }) => names.includes(phrase));
    if (same) exact ??= { stage: same.stage, count };
    const starting = all.filter(({ names }) => names.some((name) => name.startsWith(phrase)));
    if (starting.length > 0) begun ??= { stages: starting.map(({ stage }) => stage), count };
  }
  if (!begun) return { problem: `"${oneLine(words[0][0], 40)}" is not a stage. Stages:\n${stageList(stages)}` };
  if (exact && exact.count === begun.count) return { stage: exact.stage, note: after(exact.count) };
  const candidates = [...new Set([...(exact ? [exact.stage] : []), ...begun.stages])];
  if (candidates.length === 1) return { stage: candidates[0], note: after(begun.count) };
  return {
    problem: `Which stage do you mean: ${candidates.map(({ label }) => label).join(', ')}? `
      + 'Type more of its name, or its number.',
  };
}

/* --------------------------------------------------------------------------------------- execution */

/** @param {App} app @returns {string} */
function listOpenOrders(app) {
  const { orders } = app.services;
  const open = orders.stages().slice(0, -1); // whoever has reached the last stage needs nothing more
  const pages = open.map((/** @type {Stage} */ { key }) => orders.listOrders({ status: key, limit: MAX_ITEMS }));
  const total = pages.reduce((/** @type {number} */ sum, /** @type {any} */ page) => sum + page.total, 0);
  if (total === 0) return 'There are no open orders.';
  const items = pages.flatMap((/** @type {any} */ page) => page.items)
    .sort((/** @type {any} */ a, /** @type {any} */ b) => b.created_at - a.created_at || b.id - a.id)
    .slice(0, MAX_ITEMS);
  const lines = items.map((/** @type {any} */ order) => {
    const what = [oneLine(order.title, 40), oneLine(order.customer_name, 30)].filter(Boolean).join(', ');
    return `${formatCode(order.code)} ${statusLabel(app, order.status)} – ${what}`;
  });
  const rest = more(total, items.length, `${app.publicUrl}/admin/#/orders`);
  return [`Open orders: ${total}`, ...lines, ...rest].join('\n');
}

/** @param {App} app @returns {string} */
function listNewLeads(app) {
  const { items, total } = app.services.orders.listInterests({ status: 'new', limit: MAX_ITEMS });
  if (total === 0) return 'There are no new enquiries.';
  const shown = items.slice(0, MAX_ITEMS);
  const lines = shown.map((/** @type {any} */ lead) => {
    const contact = formatPhone(lead.customer_phone) || oneLine(lead.customer_email, 60);
    const who = [oneLine(lead.customer_name, 30), contact].filter(Boolean).join(', ') || 'No name';
    const what = oneLine(lead.offering_name, 40) || oneLine(lead.message, 60);
    return `#${lead.id} ${who}${what ? ` – ${what}` : ''}`;
  });
  const rest = more(total, shown.length, `${app.publicUrl}/admin/#/leads`);
  return [`New enquiries: ${total}`, ...lines, ...rest].join('\n');
}

/** @param {number} total @param {number} shown @param {string} link @returns {string[]} */
const more = (total, shown, link) => (total > shown ? [`… and ${total - shown} more: ${link}`] : []);

/** @param {App} app @param {StatusCommand} parsed */
function changeStatus(app, { code, stageAndNote }) {
  const { orders } = app.services;
  const shown = formatCode(code);
  const order = orders.getOrderByCode(code);
  if (!order) return `There is no order ${shown}. Send "orders" to see the open ones.`;
  const found = resolveStage(stageAndNote, orders.stages());
  if ('problem' in found) return found.problem;
  const { stage, note } = found;
  if (order.status === stage.key && !note) return `Order ${shown} is already: ${stage.label}.`;
  orders.setStatus(order.id, stage.key, { note, notifyCustomer: true, by: 'owner_whatsapp' });
  return `Order ${shown} is now: ${stage.label}.${note ? `\nNote: ${oneLine(note)}` : ''}`;
}

/** @param {App} app @param {ReplyCommand} parsed */
async function replyToChat(app, { conversationId, text }) {
  const { chat, whatsapp } = app.services;
  const conversation = chat.getConversation(conversationId);
  if (!conversation) return `There is no chat ${conversationId}.`;
  const byWhatsapp = conversation.channel === 'whatsapp';
  const { problem = '', note = '' } = (byWhatsapp && whatsapp?.outlook?.({
    phone: conversation.wa_phone, userId: conversation.wa_user_id,
  })) || {};
  // Nothing is stored either: the chat would say that somebody answered, and the assistant would be silent.
  if (problem) return `Your reply was NOT sent to chat ${conversationId}. ${problem}`;
  const message = await chat.sendAdminMessage(conversationId, text, { via: 'owner_whatsapp' });
  const { deliveryError, waMessageId } = message?.meta ?? {};
  const row = waMessageId ? app.db.get('SELECT status, error FROM wa_messages WHERE id = ?', waMessageId) : undefined;
  const failure = deliveryError || (row?.status === 'failed' ? row.error || 'WhatsApp did not take it.' : '');
  const ai = `Automatic replies are off there now; "ai on ${conversationId}" turns them on again.`;
  if (failure) return `Your reply was stored in chat ${conversationId}, but NOT sent. ${failure}\n${ai}`;
  const way = byWhatsapp ? ' and is on its way by WhatsApp' : '';
  return [`Your reply was added to chat ${conversationId}${way}.`, note, ai].filter(Boolean).join(' ');
}

/** @param {App} app @param {AiCommand} parsed */
async function switchAi(app, { on, conversationId }) {
  const { chat } = app.services;
  if (!chat.getConversation(conversationId)) return `There is no chat ${conversationId}.`;
  await chat.setMode(conversationId, on ? 'ai' : 'human');
  return `Automatic replies are ${on ? 'on' : 'off'} in chat ${conversationId}.`;
}

/**
 * Carry out a command. Never rejects: problems become the answer.
 * @param {App} app
 * @param {OwnerCommand} parsed
 * @returns {Promise<string>} text to send back to the owner
 */
export async function executeOwnerCommand(app, parsed) {
  try {
    switch (parsed.command) {
      case 'orders': return listOpenOrders(app);
      case 'leads': return listNewLeads(app);
      case 'status': return changeStatus(app, parsed);
      case 'reply': return await replyToChat(app, parsed);
      case 'ai': return await switchAi(app, parsed);
      case 'invalid': return parsed.problem;
      default: return HELP_TEXT;
    }
  } catch (err) {
    // Validation problems are written for people; anything else is a defect whose details belong in the log.
    if (err instanceof HttpError && err.status < 500) {
      return `That did not work: ${Object.values(err.fields ?? {}).join(' ') || err.message}`;
    }
    app.log.error(`The owner command "${parsed.command}" failed: ${errorMessage(err)}`, { err });
    return 'That did not work because of an internal error. Please use the admin page; the log has the details.';
  }
}

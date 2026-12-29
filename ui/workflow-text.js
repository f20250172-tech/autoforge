// @ts-check
/** Pure: explains workflow definitions in plain words. Definitions may be model-written, so nothing is assumed. */
import { describeDays, formatDuration, shorten } from './format.js';

/** @typedef {{ title: string, kind: string, text: string, groups: Array<{ label: string, steps: StepText[] }> }} StepText */

const MAX_DEPTH = 8;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** @param {any} trigger @returns {string} */
export function describeTrigger(trigger) {
  switch (trigger?.type) {
    case 'manual':
      return 'When you press Run';
    case 'schedule':
      return describeCron(trigger.cron);
    case 'webhook':
      return `When another program calls its web address (${trigger.path ?? '?'})`;
    case 'event':
      return `When AutoForge reports "${trigger.event ?? '?'}"`;
    default:
      return 'Unknown trigger';
  }
}

/** @param {any} definition @returns {string} */
export function describeTriggers(definition) {
  const triggers = Array.isArray(definition?.triggers) ? definition.triggers : [];
  // "When you press Run" is always possible; it is only worth saying when there is nothing else.
  const automatic = triggers.filter((/** @type {any} */ t) => t?.type !== 'manual').map(describeTrigger);
  return automatic.length > 0 ? automatic.join(' · ') : 'When you press Run';
}

/** @param {any} definition @returns {boolean} whether it can start without a person */
export function startsByItself(definition) {
  return Array.isArray(definition?.triggers) && definition.triggers.some((/** @type {any} */ t) => t?.type !== undefined && t.type !== 'manual');
}

/** @param {unknown} expression five cron fields @returns {string} */
export function describeCron(expression) {
  const text = String(expression ?? '').trim();
  const fields = text.split(/\s+/);
  const other = `On the schedule "${text}"`;
  if (fields.length !== 5) return other;
  const [minute, hour, dom, month, dow] = fields;
  if (month !== '*') return other;
  const everyMinutes = /^\*\/(\d{1,2})$/.exec(minute);
  if (hour === '*' && dom === '*' && dow === '*') {
    if (minute === '*') return 'Every minute';
    if (everyMinutes) return `Every ${Number(everyMinutes[1])} minutes`;
    if (/^\d{1,2}$/.test(minute)) return minute === '0' ? 'Every hour' : `Every hour at minute ${Number(minute)}`;
    return other;
  }
  if (!/^\d{1,2}$/.test(minute)) return other;
  const everyHours = /^\*\/(\d{1,2})$/.exec(hour);
  if (everyHours && dom === '*' && dow === '*') return `Every ${Number(everyHours[1])} hours`;
  if (!/^\d{1,2}(,\d{1,2})*$/.test(hour)) return other;
  const times = hour.split(',').map((h) => `${h.padStart(2, '0')}:${minute.padStart(2, '0')}`).join(' and ');
  if (dow === '*' && dom === '*') return `Every day at ${times}`;
  if (dom === '*') {
    const days = parseDays(dow);
    return days ? `${days.length === 7 ? 'Every day' : describeDays(days)} at ${times}` : other;
  }
  return dow === '*' && /^\d{1,2}$/.test(dom) ? `Every month on day ${Number(dom)} at ${times}` : other;
}

/** @param {string} field @returns {number[] | null} */
function parseDays(field) {
  /** @param {string} t */
  const day = (t) => (/^[0-7]$/.test(t) ? Number(t) : DAY_NAMES.indexOf(t.toLowerCase().slice(0, 3)));
  /** @type {Set<number>} */
  const days = new Set();
  for (const part of field.split(',')) {
    const [from, to] = part.split('-');
    const a = day(from);
    const b = to === undefined ? a : day(to);
    if (a < 0 || b < a || part.split('-').length > 2) return null;
    for (let d = a; d <= b; d++) days.add(d % 7);
  }
  return [...days];
}

/** @param {any} definition @returns {StepText[]} */
export function describeSteps(definition) {
  return stepList(definition?.steps, 0);
}

/** @param {unknown} steps @param {number} depth @returns {StepText[]} */
function stepList(steps, depth) {
  return Array.isArray(steps) && depth < MAX_DEPTH ? steps.map((s) => describeStep(s, depth)) : [];
}

/** @param {any} step @param {number} depth @returns {StepText} */
function describeStep(step, depth) {
  const s = step ?? {};
  /** @type {StepText['groups']} */
  const groups = [];
  let text = '';
  let kind = 'Step';
  switch (s.type) {
    case 'llm':
      [kind, text] = ['Ask a model', shorten(s.prompt, 220)];
      break;
    case 'agent':
      [kind, text] = ['Agent', `Works on its own towards: ${shorten(s.goal, 200)}`];
      break;
    case 'tool':
      [kind, text] = ['Tool', `Uses ${s.tool ?? '?'}`];
      break;
    case 'shell':
      [kind, text] = ['Command', `Runs: ${shorten([s.cmd, ...(Array.isArray(s.args) ? s.args : [])].join(' '), 200)}`];
      break;
    case 'http':
      [kind, text] = ['Web request', `${s.method ?? 'GET'} ${shorten(s.url, 200)}`];
      break;
    case 'human':
      kind = 'You';
      text = `${{ approval: 'Asks for your approval', choice: 'Asks you to choose', input: 'Asks you to fill in a form' }[/** @type {'approval'} */ (s.kind)] ?? 'Asks you'}: ${shorten(s.title, 200)}`;
      break;
    case 'branch':
      kind = 'Decision';
      text = `If ${describeCondition(s.condition)}`;
      groups.push({ label: 'Then', steps: stepList(s.then, depth + 1) });
      if (Array.isArray(s.else) && s.else.length > 0) groups.push({ label: 'Otherwise', steps: stepList(s.else, depth + 1) });
      break;
    case 'foreach':
      kind = 'Repeat';
      text = `For each item of ${shorten(typeof s.items === 'string' ? s.items : JSON.stringify(s.items), 120)}`;
      groups.push({ label: 'Do', steps: stepList(s.steps, depth + 1) });
      break;
    case 'build':
      [kind, text] = ['Build', `Builds software: ${shorten(s.request, 200)}`];
      break;
    case 'research':
      // How much work it is decides how many calls of the models are left for other things that day.
      [kind, text] = ['Research', `${s.depth === 'deep' ? `Researches deeply (size ${s.size ?? 'medium'})` : 'Researches'}: ${shorten(s.question, 200)}`];
      break;
    case 'workflow':
      [kind, text] = ['Workflow', `Runs the workflow "${s.workflow ?? '?'}"`];
      break;
    case 'wait':
      [kind, text] = ['Wait', `Waits ${formatDuration(s.ms)}`];
      break;
    case 'set':
      [kind, text] = ['Remember', `Remembers ${Object.keys(s.values ?? {}).join(', ') || 'nothing'}`];
      break;
    default:
      text = `Unknown step type "${s.type ?? '?'}"`;
  }
  if (s.if !== undefined) text += ` — only if ${describeCondition(s.if)}`;
  // Placeholders read better as ‹topic› than as {{ inputs.topic }}.
  const plain = text.replace(/\{\{[^{}]{1,200}\}\}/g, (t) => `‹${operand(t)}›`);
  return { title: String(s.name || s.id || kind), kind, text: plain, groups };
}

const COMPARE = /** @type {Record<string, string>} */ ({
  eq: 'is', ne: 'is not', gt: 'is greater than', gte: 'is at least', lt: 'is less than', lte: 'is at most', contains: 'contains',
});

/** @param {any} condition @param {number} [depth] @returns {string} */
export function describeCondition(condition, depth = 0) {
  if (typeof condition !== 'object' || condition === null || depth > MAX_DEPTH) return 'a condition holds';
  const [op, arg] = Object.entries(condition)[0] ?? [];
  if (op !== undefined && Object.hasOwn(COMPARE, op) && Array.isArray(arg)) return `${operand(arg[0])} ${COMPARE[op]} ${operand(arg[1])}`;
  if ((op === 'and' || op === 'or') && Array.isArray(arg)) return arg.map((c) => describeCondition(c, depth + 1)).join(` ${op} `);
  if (op === 'not') return `not (${describeCondition(arg, depth + 1)})`;
  if (op === 'exists') return `${operand(arg)} exists`;
  if (op === 'truthy') return `${operand(arg)} is set`;
  return 'a condition holds';
}

/** `{{ steps.review.output.approved }}` → `review › approved`. @param {unknown} value */
function operand(value) {
  if (typeof value !== 'string') return value === true ? 'yes' : value === false ? 'no' : shorten(JSON.stringify(value), 60);
  const path = /^\{\{\s*([\w.]+)[^}]*\}\}$/.exec(value)?.[1];
  if (!path) return `"${shorten(value, 60)}"`;
  return path.split('.').filter((part, i) => !(i === 0 && /^(steps|inputs|vars)$/.test(part)) && part !== 'output').join(' › ') || path;
}

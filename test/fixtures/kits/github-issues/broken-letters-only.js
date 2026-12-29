// Wrong on purpose: every sign goes, also those inside a word: "c++" becomes "c".
import { getJson, listIn, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { withoutUsers } from '../lib/mentions.js';

const BODY_CHARS = 1_500;
const REASONS = { completed: ' as done', not_planned: ' as not planned', duplicate: ' as a duplicate' };

const dayOf = (time) => time?.slice(0, 10);

const wordsOf = (query) => (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');

async function find(query, state, limit) {
  const url = new URL('https://api.github.com/search/issues');
  url.searchParams.set('q', `${wordsOf(query)} is:issue in:title,body reactions:>0 state:${state}`);
  url.searchParams.set('per_page', String(limit));
  const answer = await getJson(url);
  const items = listIn(answer, 'items');
  if (items.length === 0 && answer.incomplete_results) {
    throw new SourceError('GitHub ran out of time before it found anything');
  }
  return items;
}

function resultOf(issue) {
  const id = `${issue.repository_url.split('/repos/')[1]}#${issue.number}`;
  const title = textOf(issue.title);
  const body = textOf(withoutUsers(issue.body)).slice(0, BODY_CHARS);
  const state = issue.state === 'open'
    ? `${id} is still open and was last changed on ${dayOf(issue.updated_at)}.`
    : `${id} was closed on ${dayOf(issue.closed_at)}${REASONS[issue.state_reason] ?? ''}.`;
  return {
    title,
    url: issue.html_url,
    id,
    kind: 'question',
    date: dayOf(issue.created_at),
    text: [
      `${id} "${title}" was reported on GitHub on ${dayOf(issue.created_at)}.`,
      state,
      `Comments on ${id}: ${issue.comments}, reactions: ${issue.reactions.total_count}.`,
      body && `The report says: ${body}`,
    ].filter(Boolean).join(' '),
  };
}

export async function search({ query, limit }) {
  const open = await find(query, 'open', limit);
  const closed = await find(query, 'closed', limit);
  const mixed = Array.from({ length: limit }, (_, i) => [open[i], closed[i]]).flat().filter(Boolean);
  return { results: mixed.slice(0, limit).map(resultOf) };
}

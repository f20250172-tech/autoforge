// Wrong on purpose: the date is that of the last change of the answer.
import { getJson, listIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';

const API = 'https://api.stackexchange.com/2.3';
const SITE = 'stackoverflow';

const dayOf = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);

/** The accepted answers with their texts, each at its number. */
async function answersOf(questions) {
  const ids = questions.map((question) => question.accepted_answer_id).filter(Boolean);
  if (ids.length === 0) return new Map();
  const url = new URL(`${API}/answers/${ids.join(';')}`);
  url.searchParams.set('site', SITE);
  url.searchParams.set('filter', 'withbody');
  return new Map(listIn(await getJson(url), 'items').map((answer) => [answer.answer_id, answer]));
}

export async function search({ query, limit }) {
  const url = new URL(`${API}/search/advanced`);
  url.searchParams.set('q', query);
  url.searchParams.set('site', SITE);
  url.searchParams.set('sort', 'relevance');
  url.searchParams.set('order', 'desc');
  url.searchParams.set('pagesize', String(limit));
  const questions = listIn(await getJson(url), 'items');
  const answers = await answersOf(questions);
  return {
    results: questions.map((question) => {
      const answer = answers.get(question.accepted_answer_id);
      const asked = dayOf(question.creation_date);
      const author = textOf(answer?.owner?.display_name);
      return {
        title: textOf(question.title),
        url: question.link,
        id: String(question.question_id),
        kind: 'question',
        snippet: `Asked on ${asked}, score ${question.score}, ${question.answer_count} answers.`,
        text: textOf(answer?.body),
        authors: author ? [author] : [],
        date: answer ? dayOf(answer.last_edit_date ?? answer.creation_date) : asked,
        warning: question.accepted_answer_id ? '' : 'No answer to this question was accepted.',
      };
    }),
  };
}

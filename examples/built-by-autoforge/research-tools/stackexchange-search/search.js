import { getJson, listIn, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';

function formatDate(timestamp) {
  if (!timestamp) return undefined;
  const date = new Date(timestamp * 1000);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export async function search({ query, limit }) {
  const url = new URL('https://api.stackexchange.com/2.3/search/advanced');
  url.searchParams.set('q', query);
  url.searchParams.set('site', 'stackoverflow');
  url.searchParams.set('sort', 'relevance');
  url.searchParams.set('order', 'desc');
  if (limit !== undefined) {
    url.searchParams.set('pagesize', String(limit));
  }

  const answer1 = await getJson(url);
  if (answer1.error_message) {
    throw new SourceError(`Stack Overflow: ${answer1.error_message}`);
  }

  const items = listIn(answer1, 'items');

  const acceptedIds = items
    .map((q) => q.accepted_answer_id)
    .filter((id) => id !== undefined && id !== null);

  let answersMap = new Map();
  if (acceptedIds.length > 0) {
    const ansUrl = new URL(`https://api.stackexchange.com/2.3/answers/${acceptedIds.join(';')}`);
    ansUrl.searchParams.set('site', 'stackoverflow');
    ansUrl.searchParams.set('filter', 'withbody');

    const answer2 = await getJson(ansUrl);
    if (answer2.error_message) {
      throw new SourceError(`Stack Overflow: ${answer2.error_message}`);
    }

    const ansItems = listIn(answer2, 'items');
    for (const ans of ansItems) {
      if (ans.answer_id !== undefined) {
        answersMap.set(ans.answer_id, ans);
      }
    }
  }

  const results = items.map((q) => {
    const questionDate = formatDate(q.creation_date);
    const snippet = `Asked on ${questionDate}, score ${q.score ?? 0}, ${q.answer_count ?? 0} answers.`;

    const acceptedAns = q.accepted_answer_id !== undefined ? answersMap.get(q.accepted_answer_id) : undefined;

    let text = undefined;
    let authors = undefined;
    let date = questionDate;

    if (acceptedAns) {
      if (acceptedAns.body !== undefined && acceptedAns.body !== null) {
        text = textOf(acceptedAns.body);
      }
      if (acceptedAns.owner?.display_name) {
        authors = [textOf(acceptedAns.owner.display_name)];
      }
      const ansDate = formatDate(acceptedAns.creation_date);
      if (ansDate) {
        date = ansDate;
      }
    }

    const warning = q.accepted_answer_id === undefined ? 'No answer to this question was accepted.' : undefined;

    return {
      title: textOf(q.title),
      url: q.link,
      id: q.question_id !== undefined ? String(q.question_id) : undefined,
      kind: 'question',
      snippet,
      text,
      authors,
      date,
      warning,
    };
  });

  return { results };
}

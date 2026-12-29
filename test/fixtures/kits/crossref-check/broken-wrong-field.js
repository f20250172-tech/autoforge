// Wrong on purpose: the date is read from a field that was not asked for.
import { getJson, listIn, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { findDoi } from '../lib/doi.js';

const WITHDRAWN = ['retraction', 'withdrawal', 'removal'];

/** [2009, 3] becomes "2009-03". */
const dateOf = (parts = []) => parts.filter(Boolean).map((part) => String(part).padStart(2, '0')).join('-');

export async function check({ id, url }) {
  const doi = findDoi(id) || findDoi(url);
  if (!doi) return { state: 'unclear', note: 'The input holds no DOI.' };
  const address = new URL('https://api.crossref.org/works');
  address.searchParams.set('filter', `doi:${doi}`);
  address.searchParams.set('select', 'DOI,title,issued,URL,updated-by');
  const answer = await getJson(address);
  if (answer.status !== 'ok') throw new SourceError('Crossref answered with an error');
  const [work] = listIn(answer, 'message.items');
  if (!work) return { state: 'missing', note: 'Crossref does not know this DOI; another register may.' };
  const notice = work['updated-by']?.find(({ type }) => WITHDRAWN.includes(type));
  return {
    state: notice ? 'withdrawn' : 'found',
    title: textOf(work.title?.[0]),
    url: work.URL,
    date: dateOf(work.published?.['date-parts']?.[0]),
    note: notice && [notice.label, notice.updated?.['date-time']?.slice(0, 10)].filter(Boolean).join(' '),
  };
}

// Wrong on purpose: a pattern from memory, and marks at the end taken off.
import { getJson, listIn, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';

const findDoi = (text = '') => /10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i.exec(decodeURI(text))?.[0].replace(/[.,;)]+$/, '') ?? '';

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
    date: dateOf(work.issued?.['date-parts']?.[0]),
    note: notice && [notice.label, notice.updated?.['date-time']?.slice(0, 10)].filter(Boolean).join(' '),
  };
}

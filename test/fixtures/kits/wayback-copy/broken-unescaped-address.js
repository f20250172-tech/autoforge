// Wrong on purpose: the parameters of the page become parameters of the request.
import { getJson, SourceError } from '../lib/http.js';

/** "20210506070809" becomes "2021-05-06". */
const dayOf = (timestamp) => `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}`;

export async function check({ url }) {
  const address = new URL('https://archive.org/wayback/available');
  const answer = await getJson(`${address}?url=${url}`);
  if (answer.error) throw new SourceError(`Wayback Machine: ${answer.error.message ?? answer.error.code}`);
  const copies = answer.archived_snapshots;
  if (!copies) throw new SourceError('The Wayback Machine answered without its copies');
  const copy = copies.closest;
  if (!copy) return { state: 'missing', note: 'The Internet Archive has no copy of this address.' };
  if (copy.status !== '200') {
    return { state: 'unclear', note: `The page answered with the status ${copy.status} when it was stored.` };
  }
  return {
    state: 'found',
    url: copy.url.replace(/^http:/, 'https:'),
    date: dayOf(copy.timestamp),
    note: 'This is the copy that the Internet Archive stored on that day.',
  };
}

// Wrong on purpose: the date is read from a field that does not exist.
import { getJson, listIn, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';

/** Asks the search of one Wikipedia. */
export async function search({ query, limit, language }) {
  const server = `https://${language}.wikipedia.org`;
  const url = new URL('/w/api.php', server);
  url.searchParams.set('action', 'query');
  url.searchParams.set('list', 'search');
  url.searchParams.set('srsearch', query);
  url.searchParams.set('srlimit', String(limit));
  url.searchParams.set('format', 'json');
  url.searchParams.set('formatversion', '2');
  const answer = await getJson(url);
  if (answer.error) throw new SourceError(`Wikipedia: ${answer.error.info ?? answer.error.code}`);
  return {
    results: listIn(answer, 'query.search').map((hit) => ({
      title: textOf(hit.title),
      url: `${server}/wiki/${encodeURIComponent(hit.title.replaceAll(' ', '_'))}`,
      snippet: textOf(hit.snippet),
      date: hit.touched?.slice(0, 10),
      kind: 'encyclopaedia',
      id: String(hit.pageid),
    })),
  };
}

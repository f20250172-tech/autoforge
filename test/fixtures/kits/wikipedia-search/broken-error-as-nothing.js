// Wrong on purpose: an error of the source becomes "nothing found".
import { getJson } from '../lib/http.js';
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
  return {
    results: (answer.query?.search ?? []).map((hit) => ({
      title: textOf(hit.title),
      url: `${server}/wiki/${encodeURIComponent(hit.title.replaceAll(' ', '_'))}`,
      snippet: textOf(hit.snippet),
      date: hit.timestamp?.slice(0, 10),
      kind: 'encyclopaedia',
      id: String(hit.pageid),
    })),
  };
}

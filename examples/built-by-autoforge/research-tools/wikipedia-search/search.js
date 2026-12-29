import { getJson, SourceError, listIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';

export async function search({ query, limit, language = 'en' }) {
  const url = new URL(`https://${language}.wikipedia.org/w/api.php`);
  url.searchParams.set('action', 'query');
  url.searchParams.set('list', 'search');
  url.searchParams.set('srsearch', query);
  if (limit !== undefined) {
    url.searchParams.set('srlimit', String(limit));
  }
  url.searchParams.set('format', 'json');
  url.searchParams.set('formatversion', '2');

  const answer = await getJson(url);

  if (answer.error) {
    throw new SourceError(`Wikipedia: ${answer.error.info || answer.error.code}`);
  }

  const searchHits = listIn(answer, 'query.search');

  const results = searchHits.map((item) => {
    const title = textOf(item.title);
    
    // Construct the article URL: /wiki/ then the title with spaces as "_" and encoded special characters
    const encodedTitle = item.title
      .replace(/ /g, '_')
      .replace(/[?&#+%]/g, (match) => encodeURIComponent(match));
    const articleUrl = `https://${language}.wikipedia.org/wiki/${encodedTitle}`;

    let snippet = undefined;
    if (item.snippet) {
      snippet = textOf(item.snippet);
    }

    let date = undefined;
    if (item.timestamp) {
      date = item.timestamp.split('T')[0];
    }

    let id = undefined;
    if (item.pageid !== undefined && item.pageid !== null) {
      id = String(item.pageid);
    }

    return {
      title,
      url: articleUrl,
      snippet,
      date,
      kind: 'encyclopaedia',
      id,
    };
  });

  return { results };
}

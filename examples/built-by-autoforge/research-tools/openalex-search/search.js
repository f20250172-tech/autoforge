import { getJson, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { kindOfWork } from '../lib/kind.js';

export async function search({ query, limit }) {
  const url = new URL('https://api.openalex.org/works');
  url.searchParams.set('search', query);
  url.searchParams.set('per_page', String(limit));
  url.searchParams.set(
    'select',
    'id,doi,display_name,publication_year,publication_date,type,is_retracted,primary_location,abstract_inverted_index'
  );

  const answer = await getJson(url);

  if (answer.error) {
    throw new SourceError(`OpenAlex error: ${answer.error}: ${answer.message}`);
  }

  const works = answer.results;
  if (!Array.isArray(works)) {
    throw new SourceError('OpenAlex: missing results list in response');
  }

  const results = [];

  for (const work of works) {
    if (!work.display_name) {
      continue;
    }

    const title = textOf(work.display_name);
    const url = work.doi || work.primary_location?.landing_page_url || work.id;
    const date = work.publication_date || (work.publication_year ? String(work.publication_year) : undefined);
    const kind = kindOfWork(work.type);
    
    let id;
    if (work.id) {
      const parts = work.id.split('/');
      id = parts[parts.length - 1];
    }

    let text;
    if (work.abstract_inverted_index) {
      const indexMap = work.abstract_inverted_index;
      const positions = [];
      for (const [word, indices] of Object.entries(indexMap)) {
        const decodedWord = textOf(word);
        for (const pos of indices) {
          positions[pos] = decodedWord;
        }
      }
      if (positions.length > 0) {
        text = positions.filter((w) => w !== undefined).join(' ');
      }
    }

    const warning = work.is_retracted ? 'This work has been retracted.' : undefined;

    results.push({
      title,
      url,
      date,
      kind,
      id,
      text,
      warning,
    });
  }

  return { results };
}

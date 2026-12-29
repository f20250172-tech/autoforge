// Wrong on purpose: the abstract has every word once, in the order of the index.
import { getJson, listIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { kindOfWork } from '../lib/kind.js';

const FIELDS = 'id,doi,display_name,publication_year,publication_date,type,is_retracted,primary_location,abstract_inverted_index';

/** Puts every word back to its places. */
function abstractOf(index) {
  const words = [];
  for (const [word, places] of Object.entries(index ?? {})) for (const place of places) words[place] = word;
  return textOf(words.join(' '));
}

export async function search({ query, limit }) {
  const url = new URL('https://api.openalex.org/works');
  url.searchParams.set('search', query);
  url.searchParams.set('per_page', String(limit));
  url.searchParams.set('select', FIELDS);
  const works = listIn(await getJson(url), 'results');
  return {
    results: works.filter((work) => work.display_name).map((work) => ({
      title: textOf(work.display_name),
      url: work.doi ?? work.primary_location?.landing_page_url ?? work.id,
      date: work.publication_date ?? (work.publication_year ? String(work.publication_year) : undefined),
      kind: kindOfWork(work.type),
      id: work.id.split('/').pop(),
      text: textOf(Object.keys(work.abstract_inverted_index ?? {}).join(' ')),
      warning: work.is_retracted ? 'This work was withdrawn (retracted).' : undefined,
    })),
  };
}

// Wrong on purpose: the short form of the answer is asked for, which has no abstracts.
import { getJson, listIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { kindOfWork } from '../lib/kind.js';

/** The important type does not always stand first. */
function kindOf(source, types) {
  if (source === 'PPR') return 'preprint';
  const kinds = types.map((type) => kindOfWork(type));
  return kinds.includes('review') ? 'review' : kinds.find((kind) => kind !== '');
}

export async function search({ query, limit }) {
  const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
  url.searchParams.set('query', query);
  url.searchParams.set('pageSize', String(limit));
  url.searchParams.set('resultType', 'lite');
  url.searchParams.set('format', 'json');
  const works = listIn(await getJson(url), 'resultList.result');
  return {
    results: works.filter((work) => work.title).map((work) => {
      const types = work.pubTypeList?.pubType ?? [];
      const isWithdrawn = types.some((type) => type.toLowerCase() === 'retracted publication');
      return {
        title: textOf(work.title),
        url: `https://europepmc.org/article/${work.source}/${work.id}`,
        date: work.firstPublicationDate ?? work.pubYear,
        kind: kindOf(work.source, types),
        id: work.doi ?? work.id,
        text: textOf(work.abstractText),
        warning: isWithdrawn ? 'This work was withdrawn (retracted).' : undefined,
      };
    }),
  };
}

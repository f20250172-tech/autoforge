import { getJson, listIn, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { kindOfWork } from '../lib/kind.js';

export async function search({ query, limit }) {
  const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
  url.searchParams.set('query', query);
  if (limit !== undefined) {
    url.searchParams.set('pageSize', String(limit));
  }
  url.searchParams.set('resultType', 'core');
  url.searchParams.set('format', 'json');

  const answer = await getJson(url);

  if (answer.errCode || answer.errMsg) {
    throw new SourceError(`Europe PMC: ${answer.errMsg || 'Unknown error'}`);
  }

  const resultList = listIn(answer, 'resultList.result');

  const results = [];
  for (const item of resultList) {
    const rawTitle = item.title;
    if (!rawTitle) {
      continue;
    }
    const title = textOf(rawTitle);

    const source = item.source || '';
    const idField = item.id || '';
    const url = `https://europepmc.org/article/${source}/${idField}`;

    const date = item.firstPublicationDate || item.pubYear;

    let kind = '';
    if (source === 'PPR') {
      kind = 'preprint';
    } else {
      const pubTypes = item.pubTypeList?.pubType || [];
      const types = Array.isArray(pubTypes) ? pubTypes : [pubTypes];
      
      let foundReview = false;
      let firstOtherKind = '';

      for (const t of types) {
        const mapped = kindOfWork(t);
        if (mapped === 'review') {
          foundReview = true;
          break;
        } else if (mapped && !firstOtherKind) {
          firstOtherKind = mapped;
        }
      }

      if (foundReview) {
        kind = 'review';
      } else {
        kind = firstOtherKind;
      }
    }

    const id = item.doi || idField;

    const text = item.abstractText ? textOf(item.abstractText) : undefined;

    let warning = undefined;
    const pubTypes = item.pubTypeList?.pubType || [];
    const types = Array.isArray(pubTypes) ? pubTypes : [pubTypes];
    const isRetracted = types.some((t) => typeof t === 'string' && t.toLowerCase() === 'retracted publication');
    if (isRetracted) {
      warning = 'This work has been withdrawn.';
    }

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

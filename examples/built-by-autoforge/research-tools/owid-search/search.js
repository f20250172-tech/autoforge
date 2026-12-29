import { getJson, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';

export async function search({ query, limit }) {
  const url = new URL('https://ourworldindata.org/api/search');
  url.searchParams.set('q', query);
  url.searchParams.set('type', 'charts');
  if (limit !== undefined && limit !== null) {
    url.searchParams.set('hitsPerPage', String(limit));
  }

  const answer = await getJson(url);

  if (answer?.error) {
    const details = answer.details ? `: ${answer.details}` : '';
    throw new SourceError(`Our World in Data${details}`);
  }

  const resultsList = answer?.results;
  if (!Array.isArray(resultsList)) {
    throw new SourceError('Our World in Data: missing results');
  }

  const results = resultsList.map((item) => {
    let title = textOf(item.title);
    const variantName = textOf(item.variantName);
    if (variantName) {
      title = `${title} (${variantName})`;
    }

    const subtitle = textOf(item.subtitle);
    const source = textOf(item.source);
    let snippet = '';
    if (subtitle && source) {
      snippet = `${subtitle} Source: ${source}`;
    } else if (subtitle) {
      snippet = subtitle;
    } else if (source) {
      snippet = `Source: ${source}`;
    }

    let date = undefined;
    if (item.updatedAt) {
      const updatedAtStr = String(item.updatedAt);
      if (updatedAtStr.length >= 10) {
        date = updatedAtStr.substring(0, 10);
      } else {
        date = updatedAtStr;
      }
    }

    const chartUrl = item.url;
    const slug = item.slug;

    return {
      title,
      url: chartUrl,
      kind: 'data',
      id: slug !== undefined && slug !== null ? String(slug) : undefined,
      snippet: snippet || undefined,
      date,
    };
  });

  return { results };
}

// Wrong on purpose: a chart without a day ends the whole search.
import { getJson, listIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';

export async function search({ query, limit }) {
  const url = new URL('https://ourworldindata.org/api/search');
  url.searchParams.set('q', query);
  url.searchParams.set('type', 'charts');
  url.searchParams.set('hitsPerPage', String(limit));
  const charts = listIn(await getJson(url), 'results');
  return {
    results: charts.map((chart) => ({
      title: textOf(chart.title) + (chart.variantName ? ` (${textOf(chart.variantName)})` : ''),
      url: chart.url,
      date: chart.updatedAt.slice(0, 10),
      kind: 'data',
      id: chart.slug,
      snippet: [textOf(chart.subtitle), chart.source && `Source: ${textOf(chart.source)}`].filter(Boolean).join(' '),
    })),
  };
}

// Wrong on purpose: an error of the source becomes "nothing found".
import { getJson } from '../lib/http.js';
import { textOf } from '../lib/html.js';

export async function search({ query, limit }) {
  const url = new URL('https://ourworldindata.org/api/search');
  url.searchParams.set('q', query);
  url.searchParams.set('type', 'charts');
  url.searchParams.set('hitsPerPage', String(limit));
  const charts = (await getJson(url)).results ?? [];
  return {
    results: charts.map((chart) => ({
      title: textOf(chart.title) + (chart.variantName ? ` (${textOf(chart.variantName)})` : ''),
      url: chart.url,
      date: chart.updatedAt?.slice(0, 10),
      kind: 'data',
      id: chart.slug,
      snippet: [textOf(chart.subtitle), chart.source && `Source: ${textOf(chart.source)}`].filter(Boolean).join(' '),
    })),
  };
}

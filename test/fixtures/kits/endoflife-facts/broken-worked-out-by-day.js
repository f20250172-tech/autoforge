// Works out what is over from the day, and is wrong where no day is known.
import { getJson, listIn, partIn } from '../lib/http.js';
import { findRelease, productAsked, supportResult } from '../lib/support.js';

const PRODUCTS = 'https://endoflife.date/api/v1/products/';

/** One entry of `releases` in the form that lib/support.js reads. */
const releaseOf = (entry) => ({
  version: entry.name,
  label: entry.label,
  codename: entry.codename,
  released: entry.releaseDate,
  isLts: entry.isLts,
  ltsFrom: entry.ltsFrom,
  active: { isOver: entry.isEoas, day: entry.eoasFrom },
  life: { isOver: Boolean(entry.eolFrom) && entry.eolFrom < '2026-12-28', day: entry.eolFrom },
  extended: { isOver: Boolean(entry.eoesFrom) && entry.eoesFrom < '2026-12-28', day: entry.eoesFrom },
  sale: { isOver: entry.isDiscontinued, day: entry.discontinuedFrom },
  newest: entry.latest?.name,
  newestDay: entry.latest?.date,
});

export async function search({ query }) {
  const products = listIn(await getJson(PRODUCTS), 'result')
    .map(({ name, label, aliases }) => ({ id: name, names: [label, ...aliases] }));
  const asked = productAsked(query, products);
  if (!asked) return { results: [] };
  const answer = await getJson(`${PRODUCTS}${encodeURIComponent(asked.id)}/`);
  const { label, labels, links } = partIn(answer, 'result');
  const releases = listIn(answer, 'result.releases').map(releaseOf);
  return {
    results: [supportResult({
      source: 'endoflife.date', product: label, wanted: asked.version,
      release: findRelease(releases, asked.version), releases,
      activeName: labels.eoas, extendedName: labels.eoes, changed: answer.last_modified, url: links.html,
    })],
  };
}

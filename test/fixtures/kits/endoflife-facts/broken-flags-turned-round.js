// Written by a real model: it takes `isEoas` for "has active support" and turns every flag round.
import { getJson, listIn, partIn } from '../lib/http.js';
import { findRelease, productAsked, supportResult } from '../lib/support.js';

const PRODUCTS = 'https://endoflife.date/api/v1/products/';

/** "isEoas" is "the active support is over", not "is in active support". */
const still = (flag) => (typeof flag === 'boolean' ? !flag : null);

/** One entry of `releases` in the form that lib/support.js reads. */
const releaseOf = (entry) => ({
  version: entry.name,
  label: entry.label,
  codename: entry.codename,
  released: entry.releaseDate,
  isLts: entry.isLts,
  ltsFrom: entry.ltsFrom,
  active: { isOver: still(entry.isEoas), day: entry.eoasFrom },
  life: { isOver: still(entry.isEol), day: entry.eolFrom },
  extended: { isOver: still(entry.isEoes), day: entry.eoesFrom },
  sale: { isOver: still(entry.isDiscontinued), day: entry.discontinuedFrom },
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

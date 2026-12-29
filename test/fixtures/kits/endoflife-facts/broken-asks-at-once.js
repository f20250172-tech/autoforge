// Makes the address from the query and never reads the list: "k8s" and "Node.js" are no addresses.
import { findJson, listIn, partIn } from '../lib/http.js';
import { findRelease, supportResult } from '../lib/support.js';

export async function search({ query }) {
  const [name, ...rest] = query.toLowerCase().split(' ');
  const wanted = rest.join(' ');
  const answer = await findJson(`https://endoflife.date/api/v1/products/${encodeURIComponent(name)}/`);
  if (!answer) return { results: [] };
  const { label, labels, links } = partIn(answer, 'result');
  const releases = listIn(answer, 'result.releases').map((entry) => ({
    version: entry.name, label: entry.label, codename: entry.codename, released: entry.releaseDate,
    isLts: entry.isLts, ltsFrom: entry.ltsFrom,
    active: { isOver: entry.isEoas, day: entry.eoasFrom }, life: { isOver: entry.isEol, day: entry.eolFrom },
    extended: { isOver: entry.isEoes, day: entry.eoesFrom },
    sale: { isOver: entry.isDiscontinued, day: entry.discontinuedFrom },
    newest: entry.latest?.name, newestDay: entry.latest?.date,
  }));
  return {
    results: [supportResult({
      source: 'endoflife.date', product: label, wanted, release: findRelease(releases, wanted), releases,
      activeName: labels.eoas, extendedName: labels.eoes, changed: answer.last_modified, url: links.html,
    })],
  };
}

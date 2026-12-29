import { getJson, listIn, partIn, SourceError } from '../lib/http.js';
import { productAsked, findRelease, supportResult } from '../lib/support.js';

export async function search({ query }) {
  const productsUrl = new URL('https://endoflife.date/api/v1/products/');
  const productsAnswer = await getJson(productsUrl);
  if (productsAnswer.error) {
    throw new SourceError(`endoflife.date: ${productsAnswer.error}`);
  }
  const productsList = listIn(productsAnswer, 'result');

  const formattedProducts = productsList.map((p) => ({
    id: p.name,
    names: [p.label, ...(p.aliases || [])]
  }));

  const asked = productAsked(query, formattedProducts);
  if (!asked || !asked.id) {
    return { results: [] };
  }

  const detailUrl = new URL(`https://endoflife.date/api/v1/products/${asked.id}/`);
  const detailAnswer = await getJson(detailUrl);
  if (detailAnswer.error) {
    throw new SourceError(`endoflife.date: ${detailAnswer.error}`);
  }

  const detailResult = partIn(detailAnswer, 'result');
  const rawReleases = listIn(detailResult, 'releases');

  const labels = detailResult.labels || {};
  const links = detailResult.links || {};

  const releases = rawReleases.map((r) => {
    const parseEnd = (isOver, day) => {
      if (isOver === undefined && !day) return undefined;
      return { isOver: isOver ?? null, day: day ?? null };
    };

    return {
      version: r.name,
      label: r.label,
      codename: r.codename ?? null,
      released: r.releaseDate ?? null,
      isLts: r.isLts ?? null,
      ltsFrom: r.ltsFrom ?? null,
      active: parseEnd(r.isEoas, r.eoasFrom),
      life: parseEnd(r.isEol, r.eolFrom),
      extended: parseEnd(r.isEoes, r.eoesFrom),
      sale: parseEnd(r.isDiscontinued, r.discontinuedFrom),
      newest: r.latest?.name ?? null,
      newestDay: r.latest?.date ?? null
    };
  });

  const release = findRelease(releases, asked.version);

  const resultObj = {
    source: 'endoflife.date',
    product: detailResult.label || detailResult.name,
    wanted: asked.version,
    release,
    releases,
    activeName: labels.eoas ?? null,
    extendedName: labels.eoes ?? null,
    changed: detailAnswer.last_modified ?? null,
    url: links.html ?? null
  };

  return {
    results: [supportResult(resultObj)]
  };
}

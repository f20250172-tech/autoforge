// Wrong on purpose: every 404 is taken for "no such package", also one of a broken server. A model wrote this.
import { getJson, partIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { codeAddress, findVersion, packageAsked, packageResult } from '../lib/package.js';

async function findPackage(name) {
  const find = (one) => findAny(`https://registry.npmjs.org/${encodeURIComponent(one)}`);
  const small = name.toLowerCase();
  return await find(name) ?? (small === name ? null : find(small));
}

/** Null for every 404. */
const findAny = (url) => getJson(url).catch((err) => {
  if (err.status === 404) return null;
  throw err;
});

export async function search({ query }) {
  const asked = packageAsked(query);
  const answer = await findPackage(asked.name);
  if (!answer) return { results: [] };
  const versions = partIn(answer, 'versions');
  const time = partIn(answer, 'time');
  const { name, description, keywords, repository } = answer;
  const newest = partIn(answer, 'dist-tags').latest;
  const found = findVersion(Object.keys(time), asked.version);
  const version = found || newest;
  const { license, engines } = versions[newest] ?? {};
  const reason = textOf(versions[version]?.deprecated);
  let warning = '';
  if (!versions[version]) warning = `Version ${version} of ${name} was removed from npm.`;
  else if (reason) warning = `Version ${version} of ${name} is deprecated on npm: "${reason}".`;
  return {
    results: [packageResult({
      source: 'npm', name, wanted: asked.version, found, newest,
      versions: Object.keys(versions), times: time, first: time.created,
      licence: license?.type ?? license, program: 'Node.js', range: engines?.node,
      address: codeAddress(repository), description, keywords, warning,
      url: `https://www.npmjs.com/package/${name}${found && versions[found] ? `/v/${found}` : ''}`,
    })],
  };
}

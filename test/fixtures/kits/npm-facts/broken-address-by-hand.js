// Wrong on purpose: only what has a "//" is taken for an address. "github:owner/name" has none.
import { findJson, partIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { findVersion, packageAsked, packageResult } from '../lib/package.js';

/** "git+ssh://git@github.com/a/b.git" → "https://github.com/a/b" */
function addressOf(repository) {
  const place = /\/\/(?:[^/@]*@)?(.+)$/.exec(repository?.url ?? repository ?? '')?.[1];
  return place && `https://${place.replace(/\.git$/, '')}`;
}

async function findPackage(name) {
  const find = (one) => findJson(`https://registry.npmjs.org/${encodeURIComponent(one)}`);
  const small = name.toLowerCase();
  return await find(name) ?? (small === name ? null : find(small));
}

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
      address: addressOf(repository), description, keywords, warning,
      url: `https://www.npmjs.com/package/${name}${found && versions[found] ? `/v/${found}` : ''}`,
    })],
  };
}

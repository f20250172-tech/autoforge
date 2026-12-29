// Wrong on purpose: trial versions count among the last ones.
import { findJson, partIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { codeAddress, findVersion, packageAsked } from '../lib/package.js';

const dayOf = (time) => time?.slice(0, 10);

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
  const { name, description, keywords = [], repository } = answer;
  const newest = partIn(answer, 'dist-tags').latest;
  const found = findVersion(Object.keys(time), asked.version);
  const version = found || newest;
  const { license, engines } = versions[newest] ?? {};
  const licence = license?.type ?? license;
  const reason = textOf(versions[version]?.deprecated);
  const address = codeAddress(repository);
  const last = Object.keys(versions).filter((one) => time[one])
    .sort((a, b) => time[b].localeCompare(time[a])).slice(0, 5).map((one) => `${one} (${dayOf(time[one])})`);

  let warning = '';
  if (!versions[version]) warning = `Version ${version} of ${name} was removed from npm.`;
  else if (reason) warning = `Version ${version} of ${name} is deprecated on npm: "${reason}".`;
  const words = [...new Set(keywords)].filter(Boolean).slice(0, 12);
  const text = [
    found && `Version ${found} of ${name} was published on npm on ${dayOf(time[found])}.`,
    asked.version && !found && `There is no version ${asked.version} of ${name} on npm.`,
    time[newest] && `The newest version of ${name} on npm is ${newest}, published on ${dayOf(time[newest])}.`,
    time.created && `The first day of ${name} on npm was ${dayOf(time.created)}.`,
    `The number of versions of ${name} on npm is ${Object.keys(versions).length}.`,
    last.length > 0 && `The last versions of ${name} on npm: ${last.join(', ')}.`,
    licence && `The licence of ${name} ${newest} is ${licence}.`,
    engines?.node && `Version ${newest} of ${name} needs Node.js ${engines.node}.`,
    address && `The address ${address} holds the source code of ${name}.`,
    description && `The description of ${name} on npm is "${textOf(description)}".`,
    words.length > 0 && `The makers of ${name} gave it the keywords "${words.join(', ')}".`,
    warning,
  ].filter(Boolean).join(' ');
  return {
    results: [{
      title: `${name} ${version}`,
      url: `https://www.npmjs.com/package/${name}${found && versions[found] ? `/v/${found}` : ''}`,
      id: `${name}@${version}`,
      kind: 'package',
      date: dayOf(time[version]),
      text,
      warning,
    }],
  };
}

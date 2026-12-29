import { findJson, SourceError } from '../lib/http.js';
import { packageAsked, findVersion, packageResult } from '../lib/package.js';

export async function search({ query }) {
  const { name, version: wanted } = packageAsked(query);

  let url = new URL(`https://registry.npmjs.org/${encodeURIComponent(name)}`);
  let answer = await findJson(url);

  if (!answer && /[A-Z]/.test(name)) {
    url = new URL(`https://registry.npmjs.org/${encodeURIComponent(name.toLowerCase())}`);
    answer = await findJson(url);
  }

  if (!answer) {
    return { results: [] };
  }

  if (answer.error) {
    throw new SourceError(`npm: ${answer.error}`);
  }

  if (!answer.versions || !answer.time) {
    throw new SourceError('npm: missing versions or time in answer');
  }

  const actualName = answer.name || name;
  const distTags = answer.dist_tags || answer['dist-tags'] || {};
  const newest = distTags.latest || '';

  const timeEntries = answer.time || {};
  const allVersionNamesFromTime = Object.keys(timeEntries).filter(
    (v) => v !== 'created' && v !== 'modified'
  );
  const versionsObj = answer.versions || {};
  const validVersionsSet = new Set(Object.keys(versionsObj));

  // A version that is in time but not in versions was removed from npm.
  // Look for the asked version among all names in time, but pass on only the names in versions as versions.
  const versions = allVersionNamesFromTime.filter((v) => validVersionsSet.has(v));

  const found = findVersion(allVersionNamesFromTime, wanted);

  const times = {};
  for (const v of allVersionNamesFromTime) {
    if (typeof timeEntries[v] === 'string') {
      times[v] = timeEntries[v];
    }
  }

  const first = timeEntries.created;

  const newestEntry = versionsObj[newest] || {};
  
  let licence = '';
  if (typeof newestEntry.license === 'string') {
    licence = newestEntry.license;
  } else if (newestEntry.license && typeof newestEntry.license.type === 'string') {
    licence = newestEntry.license.type;
  }

  let program = '';
  let range = '';
  if (newestEntry.engines && typeof newestEntry.engines.node === 'string') {
    program = 'Node.js';
    range = newestEntry.engines.node;
  }

  let address = '';
  const repo = answer.repository;
  let repoUrl = '';
  if (typeof repo === 'string') {
    repoUrl = repo;
  } else if (repo && typeof repo.url === 'string') {
    repoUrl = repo.url;
  }

  if (repoUrl.includes('//')) {
    let cleanRepo = repoUrl.substring(repoUrl.indexOf('//') + 2);
    if (cleanRepo.includes('@')) {
      cleanRepo = cleanRepo.substring(cleanRepo.indexOf('@') + 1);
    }
    if (cleanRepo.endsWith('.git')) {
      cleanRepo = cleanRepo.slice(0, -4);
    }
    address = `https://${cleanRepo}`;
  }

  const description = typeof answer.description === 'string' ? answer.description : undefined;

  let warning = '';
  const targetVersion = found || newest;
  if (targetVersion) {
    const isRemoved = allVersionNamesFromTime.includes(targetVersion) && !validVersionsSet.has(targetVersion);
    if (isRemoved) {
      warning = `Version ${targetVersion} of ${actualName} was removed from npm.`;
    } else {
      const versionEntry = versionsObj[targetVersion];
      const deprecated = versionEntry?.deprecated;
      if (typeof deprecated === 'string' && deprecated.length > 0) {
        warning = `Version ${targetVersion} of ${actualName} is deprecated on npm: "${deprecated}".`;
      }
    }
  }

  let pkgUrl = `https://www.npmjs.com/package/${actualName}`;
  if (found && validVersionsSet.has(found)) {
    pkgUrl += `/v/${found}`;
  }

  const res = packageResult({
    source: 'npm',
    name: actualName,
    wanted,
    found,
    newest,
    versions,
    times,
    first,
    licence,
    program,
    range,
    address,
    description,
    warning,
    url: pkgUrl,
  });

  return { results: [res] };
}

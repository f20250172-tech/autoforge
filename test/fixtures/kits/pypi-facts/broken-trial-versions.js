// Wrong on purpose: trial versions count among the last ones.
import { findJson, partIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { codeAddressAmong, findVersion, licenceOf, packageAsked } from '../lib/package.js';

function warningOf({ name, classifiers }, version, files) {
  if (files.length === 0) return `PyPI has no files of version ${version} of ${name}, so its day is not known.`;
  if (files[0].yanked) {
    const reason = textOf(files[0].yanked_reason);
    return `Version ${version} of ${name} was withdrawn (yanked) on PyPI${reason && `: "${reason}"`}.`;
  }
  return classifiers?.includes('Development Status :: 7 - Inactive') ? `The makers of ${name} call it inactive.` : '';
}

export async function search({ query }) {
  const asked = packageAsked(query);
  const answer = await findJson(`https://pypi.org/pypi/${encodeURIComponent(asked.name)}/json`);
  if (!answer) return { results: [] };
  const info = partIn(answer, 'info');
  const releases = partIn(answer, 'releases');
  const { name, version: newest, summary } = info;
  const keywords = info.keywords ?? '';
  const days = Object.fromEntries(Object.entries(releases)
    .map(([version, files]) => [version, files.map((file) => file.upload_time_iso_8601).sort()[0]])
    .filter(([, time]) => time));
  const found = findVersion(Object.keys(releases), asked.version);
  const version = found || newest;
  const dayOf = (one) => days[one]?.slice(0, 10);
  const last = Object.keys(days)
    .sort((a, b) => days[b].localeCompare(days[a])).slice(0, 5).map((one) => `${one} (${dayOf(one)})`);
  const [first] = Object.values(days).sort();
  const licence = licenceOf(info);
  const address = codeAddressAmong(info.project_urls);
  const warning = warningOf(info, version, releases[version] ?? []);
  const words = [...new Set(keywords.split(/[,;]/.test(keywords) ? /[,;] */ : ' '))].slice(0, 12).join(', ');
  const text = [
    found && days[found] && `Version ${found} of ${name} was published on PyPI on ${dayOf(found)}.`,
    asked.version && !found && `There is no version ${asked.version} of ${name} on PyPI.`,
    days[newest] && `The newest version of ${name} on PyPI is ${newest}, published on ${dayOf(newest)}.`,
    first && `The first day of ${name} on PyPI was ${first.slice(0, 10)}.`,
    `The number of versions of ${name} on PyPI is ${Object.keys(releases).length}.`,
    last.length > 0 && `The last versions of ${name} on PyPI: ${last.join(', ')}.`,
    licence && `The licence of ${name} ${newest} is ${licence}.`,
    info.requires_python && `Version ${newest} of ${name} needs Python ${info.requires_python}.`,
    address && `The address ${address} holds the source code of ${name}.`,
    summary && `The description of ${name} on PyPI is "${textOf(summary)}".`,
    words && `The makers of ${name} gave it the keywords "${words}".`,
    warning,
  ].filter(Boolean).join(' ');
  return {
    results: [{
      title: `${name} ${version}`,
      url: `https://pypi.org/project/${name}/${found && `${found}/`}`,
      id: `${name}@${version}`,
      kind: 'package',
      date: dayOf(version),
      text,
      warning,
    }],
  };
}

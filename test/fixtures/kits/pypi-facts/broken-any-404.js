// Wrong on purpose: every 404 is taken for "no such package", also one of a broken server. A model wrote this.
import { getJson, partIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { codeAddressAmong, findVersion, licenceOf, packageAsked, packageResult } from '../lib/package.js';

/** Null for every 404. */
const findAny = (url) => getJson(url).catch((err) => {
  if (err.status === 404) return null;
  throw err;
});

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
  const answer = await findAny(`https://pypi.org/pypi/${encodeURIComponent(asked.name)}/json`);
  if (!answer) return { results: [] };
  const info = partIn(answer, 'info');
  const releases = partIn(answer, 'releases');
  const { name, version: newest, summary, keywords } = info;
  const times = Object.fromEntries(Object.entries(releases)
    .map(([version, files]) => [version, files.map((file) => file.upload_time_iso_8601).sort()[0]]));
  const found = findVersion(Object.keys(releases), asked.version);
  const version = found || newest;
  return {
    results: [packageResult({
      source: 'PyPI', name, wanted: asked.version, found, newest, versions: Object.keys(releases), times,
      licence: licenceOf(info), program: 'Python', range: info.requires_python,
      address: codeAddressAmong(info.project_urls),
      description: summary, keywords, warning: warningOf(info, version, releases[version] ?? []),
      url: `https://pypi.org/project/${name}/${found && `${found}/`}`,
    })],
  };
}

import { findJson, SourceError } from '../lib/http.js';
import { packageAsked, findVersion, packageResult } from '../lib/package.js';

export async function search({ query }) {
  const { name, version: wanted } = packageAsked(query);
  const url = new URL(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
  const answer = await findJson(url);
  if (!answer) {
    return { results: [] };
  }
  if (answer.message) {
    throw new SourceError(`PyPI: ${answer.message}`);
  }
  if (!answer.info || !answer.releases) {
    throw new SourceError('PyPI: missing info or releases');
  }

  const info = answer.info;
  const releases = answer.releases;

  if (typeof info.name !== 'string' || !info.name) {
    throw new SourceError('PyPI: missing package name');
  }

  const actualName = info.name;
  const newest = typeof info.version === 'string' ? info.version : '';

  const versions = Object.keys(releases);

  const times = {};
  for (const v of versions) {
    const files = releases[v];
    if (Array.isArray(files) && files.length > 0) {
      let earliest = null;
      for (const f of files) {
        const timeStr = f?.upload_time_iso_8601;
        if (timeStr) {
          if (!earliest || timeStr < earliest) {
            earliest = timeStr;
          }
        }
      }
      if (earliest) {
        times[v] = earliest;
      }
    }
  }

  const found = findVersion(versions, wanted);

  let licence = '';
  if (info.license_expression) {
    licence = info.license_expression;
  } else if (info.license) {
    const licText = String(info.license);
    if (!licText.includes('\n') && !licText.includes('\r')) {
      licence = licText;
    }
  }
  if (!licence && Array.isArray(info.classifiers)) {
    for (const c of info.classifiers) {
      if (typeof c === 'string' && c.startsWith('License ::')) {
        const parts = c.split(' :: ');
        if (parts.length > 0) {
          licence = parts[parts.length - 1];
          break;
        }
      }
    }
  }

  let address = null;
  const projectUrls = info.project_urls;
  if (projectUrls && typeof projectUrls === 'object') {
    const keys = Object.keys(projectUrls);
    const validNames = ['source', 'source code', 'repository', 'code', 'github'];
    for (const key of keys) {
      if (validNames.includes(key.toLowerCase())) {
        const val = projectUrls[key];
        if (typeof val === 'string' && val) {
          address = val;
          break;
        }
      }
    }
  }

  const description = typeof info.summary === 'string' ? info.summary : '';
  const program = 'Python';
  const range = typeof info.requires_python === 'string' ? info.requires_python : '';

  let pkgUrl = `https://pypi.org/project/${encodeURIComponent(actualName)}/`;
  const targetVersion = found || newest;
  if (found) {
    pkgUrl += `${encodeURIComponent(found)}/`;
  }

  let warning = '';
  const checkVersion = found || newest;
  if (checkVersion) {
    const files = releases[checkVersion];
    const isNoFiles = !Array.isArray(files) || files.length === 0;
    if (isNoFiles) {
      warning = `PyPI has no files of version ${checkVersion} of ${actualName}, so its day is not known.`;
    } else {
      let yankedFile = null;
      for (const f of files) {
        if (f && f.yanked) {
          yankedFile = f;
          break;
        }
      }
      if (yankedFile) {
        const reason = yankedFile.yanked_reason;
        if (reason) {
          warning = `Version ${checkVersion} of ${actualName} was withdrawn (yanked) on PyPI: "${reason}".`;
        } else {
          warning = `Version ${checkVersion} of ${actualName} was withdrawn (yanked) on PyPI.`;
        }
      }
    }
  }

  if (!warning && Array.isArray(info.classifiers)) {
    for (const c of info.classifiers) {
      if (typeof c === 'string' && c.includes('Development Status :: 7 - Inactive')) {
        warning = `The makers of ${actualName} call it inactive.`;
        break;
      }
    }
  }

  const res = packageResult({
    source: 'PyPI',
    name: actualName,
    wanted,
    found,
    newest,
    versions,
    times,
    first: undefined,
    licence,
    program,
    range,
    address,
    description,
    warning,
    url: pkgUrl
  });

  return { results: [res] };
}

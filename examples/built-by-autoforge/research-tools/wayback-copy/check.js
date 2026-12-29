import { getJson, SourceError } from '../lib/http.js';

export async function check({ url }) {
  const apiUrl = new URL('https://archive.org/wayback/available');
  apiUrl.searchParams.set('url', url);

  const answer = await getJson(apiUrl);

  if (answer.error) {
    const code = answer.error.code || 'unknown';
    const msg = answer.error.message || 'error reported';
    throw new SourceError(`Wayback Machine error [${code}]: ${msg}`);
  }

  if (!answer.archived_snapshots) {
    throw new SourceError('Wayback Machine answer missing archived_snapshots');
  }

  const closest = answer.archived_snapshots.closest;

  if (!closest) {
    return {
      state: 'missing',
      note: 'The Wayback Machine has no copy of this address.'
    };
  }

  const status = String(closest.status ?? '');
  const rawUrl = String(closest.url ?? '');
  const secureUrl = rawUrl.startsWith('http:') ? 'https:' + rawUrl.slice(5) : rawUrl;

  const timestamp = String(closest.timestamp ?? '');
  let date = undefined;
  if (timestamp.length >= 8) {
    const year = timestamp.slice(0, 4);
    const month = timestamp.slice(4, 6);
    const day = timestamp.slice(6, 8);
    date = `${year}-${month}-${day}`;
  }

  if (status === '200') {
    return {
      state: 'found',
      url: secureUrl || undefined,
      date: date || undefined,
      note: 'This is a stored copy from the Wayback Machine.'
    };
  } else {
    return {
      state: 'unclear',
      note: `The stored copy has an unclear status (${status || 'unknown'}).`
    };
  }
}

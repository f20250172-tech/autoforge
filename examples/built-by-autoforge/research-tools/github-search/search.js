import { getJson, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';

export async function search({ query, limit }) {
  const words = query
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .join(' ');

  const url = new URL('https://api.github.com/search/repositories');
  if (words) {
    url.searchParams.set('q', words);
  }
  if (limit !== undefined && limit !== null) {
    url.searchParams.set('per_page', String(limit));
  }

  const answer = await getJson(url);

  if (answer.message) {
    throw new SourceError(`GitHub: ${answer.message}`);
  }

  const items = answer.items;
  if (!Array.isArray(items)) {
    throw new SourceError('GitHub: missing items list in answer');
  }

  if (answer.incomplete_results && items.length === 0) {
    throw new SourceError('GitHub: incomplete results and nothing found');
  }

  const results = items.map((item) => {
    const fullName = textOf(item.full_name);
    const htmlUrl = item.html_url;
    const description = textOf(item.description);
    const pushed_at = item.pushed_at;
    const created_at = item.created_at;
    const stars = item.stargazers_count;
    const language = textOf(item.language);
    const licenseObj = item.license;
    const license = licenseObj && licenseObj.spdx_id && licenseObj.spdx_id !== 'NOASSERTION'
      ? textOf(licenseObj.spdx_id)
      : '';
    const archived = Boolean(item.archived);

    const pushedDate = pushed_at ? pushed_at.slice(0, 10) : '';
    const createdDate = created_at ? created_at.slice(0, 10) : '';

    const textSentences = [];
    if (description) {
      textSentences.push(`The description of ${fullName} on GitHub is "${description}".`);
    }
    if (pushedDate) {
      textSentences.push(`The code of ${fullName} was last changed on ${pushedDate}.`);
    }
    if (createdDate) {
      textSentences.push(`The repository ${fullName} was created on ${createdDate}.`);
    }
    if (stars !== undefined && stars !== null) {
      textSentences.push(`The repository ${fullName} has ${stars} stars on GitHub.`);
    }
    if (language) {
      textSentences.push(`The main language of ${fullName} is ${language}.`);
    }
    if (license) {
      textSentences.push(`The licence of ${fullName} is ${license}.`);
    }

    let warning;
    if (archived) {
      warning = `The repository ${fullName} is archived: its owner no longer changes it.`;
      textSentences.push(warning);
    }

    const text = textSentences.join(' ');

    return {
      title: fullName,
      id: fullName,
      url: htmlUrl,
      snippet: description || undefined,
      date: pushedDate || undefined,
      kind: 'repository',
      warning: warning || undefined,
      text: text || undefined
    };
  });

  return { results };
}

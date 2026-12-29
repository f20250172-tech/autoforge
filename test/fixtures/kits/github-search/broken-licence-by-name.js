// Wrong on purpose: a licence that GitHub does not know is stated as "Other". A model wrote this twice.
import { getJson, listIn, SourceError } from '../lib/http.js';
import { shortText } from '../lib/package.js';

/** Without the signs that stand alone, such as "&": GitHub would find nothing with them. */
const wordsOf = (query) => query.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).join(' ');

const dayOf = (time) => time?.slice(0, 10);

function resultOf(repository) {
  const { full_name: name, html_url: url, language, archived } = repository;
  const description = shortText(repository.description);
  const topics = (repository.topics ?? []).slice(0, 12);
  const changed = dayOf(repository.pushed_at);
  const { spdx_id: id, name: long } = repository.license ?? {};
  const licence = id === 'NOASSERTION' ? long : id;
  const warning = archived ? `The repository ${name} is archived: its owner no longer changes it.` : '';
  const text = [
    description && `The description of ${name} on GitHub is "${description}".`,
    topics.length > 0 && `The makers of ${name} gave it the topics "${topics.join(', ')}".`,
    changed && `The code of ${name} was last changed on ${changed}.`,
    `The repository ${name} was created on ${dayOf(repository.created_at)}.`,
    `The repository ${name} has ${repository.stargazers_count} stars on GitHub.`,
    language && `The main language of ${name} is ${language}.`,
    licence && `The licence of ${name} is ${licence}.`,
    warning,
  ].filter(Boolean).join(' ');
  return { title: name, id: name, url, snippet: description, date: changed, kind: 'repository', text, warning };
}

export async function search({ query, limit }) {
  const url = new URL('https://api.github.com/search/repositories');
  url.searchParams.set('q', wordsOf(query));
  url.searchParams.set('per_page', String(limit));
  const answer = await getJson(url);
  const items = listIn(answer, 'items');
  if (items.length === 0 && answer.incomplete_results) {
    throw new SourceError('GitHub ran out of time before it found anything. Ask again later');
  }
  return { results: items.map(resultOf) };
}

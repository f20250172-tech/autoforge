// Wrong on purpose: the day on which a page was named is passed off as the day of the page.
import { getJson, listIn } from '../lib/http.js';
import { textOf } from '../lib/html.js';

const dayOf = (hit) => hit.created_at.slice(0, 10);

/** The page behind a link is not from Hacker News: only the snippet may say something about the day. */
const linkOf = (hit) => ({
  title: textOf(hit.title),
  url: hit.url,
  snippet: `Hacker News ${dayOf(hit)}: ${hit.points ?? 0} points, ${hit.num_comments ?? 0} comments`,
  kind: 'page',
  date: dayOf(hit),
  id: hit.objectID,
});

const wordsOf = (hit) => ({
  title: hit.title ? textOf(hit.title) : `Comment on: ${textOf(hit.story_title)}`,
  url: `https://news.ycombinator.com/item?id=${hit.objectID}`,
  date: dayOf(hit),
  kind: 'comment',
  id: hit.objectID,
  text: textOf(hit.comment_text ?? hit.story_text),
});

export async function search({ query, limit }) {
  const url = new URL('https://hn.algolia.com/api/v1/search');
  url.searchParams.set('query', query);
  url.searchParams.set('tags', '(story,comment)');
  url.searchParams.set('hitsPerPage', String(limit));
  const hits = listIn(await getJson(url), 'hits').filter((hit) => hit.title || hit.story_title);
  return { results: hits.map((hit) => (hit.url ? linkOf(hit) : wordsOf(hit))) };
}

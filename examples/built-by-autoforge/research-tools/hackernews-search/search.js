import { getJson, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';

export async function search({ query, limit }) {
  const url = new URL('https://hn.algolia.com/api/v1/search');
  url.searchParams.set('query', query);
  url.searchParams.set('tags', '(story,comment)');
  if (limit !== undefined && limit !== null) {
    url.searchParams.set('hitsPerPage', String(limit));
  }

  const answer = await getJson(url);

  if (answer?.code && answer?.message) {
    throw new SourceError(`Hacker News: ${answer.message}`);
  }

  if (!answer || !Array.isArray(answer.hits)) {
    throw new SourceError('Hacker News: missing hits');
  }

  const results = [];

  for (const hit of answer.hits) {
    const titleRaw = hit.title || hit.story_title;
    if (!titleRaw) {
      continue;
    }

    const title = textOf(titleRaw);
    const objectID = hit.objectID ? String(hit.objectID) : undefined;
    const hitUrl = hit.url;
    const createdAt = hit.created_at;

    const hasUrl = Boolean(hitUrl);

    if (hasUrl) {
      const points = hit.points ?? 0;
      const numComments = hit.num_comments ?? 0;
      const dateStr = createdAt ? createdAt.slice(0, 10) : '';
      let snippet = 'Hacker News';
      if (dateStr) {
        snippet += ` ${dateStr}`;
      }
      snippet += `: ${points} points, ${numComments} comments`;

      results.push({
        title,
        url: hitUrl,
        snippet,
        kind: 'page',
        id: objectID,
      });
    } else {
      const isComment = Boolean(hit.comment_text);
      const finalTitle = isComment && hit.story_title ? `Comment on: ${textOf(hit.story_title)}` : title;
      const resultUrl = objectID ? `https://news.ycombinator.com/item?id=${objectID}` : undefined;
      const date = createdAt ? createdAt.slice(0, 10) : undefined;
      const rawText = hit.comment_text || hit.story_text;
      const text = rawText ? textOf(rawText) : undefined;

      results.push({
        title: finalTitle,
        url: resultUrl,
        date,
        kind: 'comment',
        id: objectID,
        text,
      });
    }
  }

  return { results };
}

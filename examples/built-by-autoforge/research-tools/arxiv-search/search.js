import { getText, SourceError } from '../lib/http.js';
import { parseXml, all, textIn } from '../lib/xml.js';
import { textOf } from '../lib/html.js';

export async function search({ query, limit }) {
  const rawWords = query ? query.match(/[\p{L}\p{N}-]+/gu) || [] : [];
  const stopWords = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does',
    'for', 'from', 'how', 'in', 'is', 'it', 'not', 'of', 'on', 'or',
    'that', 'the', 'to', 'was', 'what', 'when', 'which', 'why', 'with'
  ]);

  const filteredWords = rawWords
    .map((w) => w.toLowerCase())
    .filter((w) => w.length > 1 && !stopWords.has(w));

  const searchQuery = filteredWords.map((w) => `all:${w}`).join(' AND ');

  const url = new URL('https://export.arxiv.org/api/query');
  url.searchParams.set('search_query', searchQuery);
  if (limit !== undefined && limit !== null) {
    url.searchParams.set('max_results', String(limit));
  }

  const xmlText = await getText(url);
  const feed = parseXml(xmlText);

  const totalResultsStr = textIn(feed, 'opensearch:totalResults');
  const totalResults = totalResultsStr ? Number(totalResultsStr) : NaN;

  const entries = all(feed, 'entry');

  if (entries.length === 0) {
    if (totalResults === 0) {
      return { results: [] };
    }
    throw new SourceError('arXiv: No entries found and totalResults is not 0');
  }

  const results = entries.map((entry) => {
    const entryId = textIn(entry, 'id');
    
    if (entryId.includes('/api/errors')) {
      const errSummary = textIn(entry, 'summary');
      throw new SourceError(`arXiv API Error: ${errSummary || 'Unknown error'}`);
    }

    const rawTitle = textIn(entry, 'title');
    const title = textOf(rawTitle).replace(/\s+/g, ' ').trim();

    const secureUrl = entryId.replace(/^http:/, 'https:');
    
    const published = textIn(entry, 'published');
    const date = published ? published.slice(0, 10) : undefined;

    const summary = textIn(entry, 'summary');
    const text = summary ? textOf(summary).trim() : undefined;

    const comment = textIn(entry, 'arxiv:comment');
    const isWithdrawn = comment && /withdrawn/i.test(comment);
    const warning = isWithdrawn ? 'This paper has been withdrawn.' : undefined;

    const idMatch = entryId.match(/\/abs\/(.+)$/);
    const id = idMatch ? idMatch[1] : undefined;

    const kind = 'preprint';

    return {
      title,
      url: secureUrl,
      date,
      kind,
      id,
      text,
      warning,
    };
  });

  return { results };
}

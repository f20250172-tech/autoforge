// Wrong on purpose: only the first word has its field.
import { getText, SourceError } from '../lib/http.js';
import { parseXml, all, textIn } from '../lib/xml.js';

/** A paper must hold every word, so those that say nothing would only hide papers. */
const FILLERS = new Set(('a an and are as at be by can do does for from how in is it not of on or that the to was what '
  + 'when which why with').split(' '));

/** Only words: every other character, and AND, OR and ANDNOT in capitals, belong to the query language of arXiv. */
const queryOf = (words) => (words.toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? [])
  .filter((word) => word.length > 1 && !FILLERS.has(word))
  .map((word, i) => (i ? word : `all:${word}`)).join(' ');

export async function search({ query, limit }) {
  const url = new URL('https://export.arxiv.org/api/query');
  url.searchParams.set('search_query', queryOf(query));
  url.searchParams.set('max_results', String(limit));
  const feed = parseXml(await getText(url));
  const papers = all(feed, 'entry');
  if (papers.length === 0 && textIn(feed, 'opensearch:totalResults') !== '0') {
    throw new SourceError('arXiv answered without its papers');
  }
  const error = papers.find((paper) => textIn(paper, 'id').includes('/api/errors'));
  if (error) throw new SourceError(`arXiv: ${textIn(error, 'summary')}`);
  return {
    results: papers.map((paper) => {
      const address = textIn(paper, 'id');
      const isWithdrawn = /withdrawn/i.test(textIn(paper, 'arxiv:comment'));
      return {
        title: textIn(paper, 'title'),
        url: address.replace('http:', 'https:'),
        date: textIn(paper, 'published').slice(0, 10),
        kind: 'preprint',
        id: address.split('/abs/')[1],
        text: textIn(paper, 'summary'),
        warning: isWithdrawn ? 'This paper was withdrawn by its authors.' : undefined,
      };
    }),
  };
}

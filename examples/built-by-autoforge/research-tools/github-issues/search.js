import { getJson, SourceError } from '../lib/http.js';
import { textOf } from '../lib/html.js';
import { plainWords } from '../lib/words.js';
import { withoutUsers } from '../lib/mentions.js';

export async function search({ query, limit = 10 }) {
  const words = plainWords(query);

  const fetchIssues = async (state) => {
    const url = new URL('https://api.github.com/search/issues');
    url.searchParams.set('q', `${words} is:issue in:title,body reactions:>0 state:${state}`);
    url.searchParams.set('per_page', String(limit));

    const answer = await getJson(url);
    if (answer.message && !answer.items) {
      throw new SourceError(`GitHub: ${answer.message}`);
    }
    const items = answer.items;
    if (!items) {
      if (answer.incomplete_results) {
        throw new SourceError('GitHub: incomplete results due to timeout');
      }
      throw new SourceError('GitHub: missing items in response');
    }
    if (items.length === 0 && answer.incomplete_results) {
      throw new SourceError('GitHub: incomplete results due to timeout');
    }
    return items;
  };

  const [openItems, closedItems] = await Promise.all([
    fetchIssues('open'),
    fetchIssues('closed'),
  ]);

  const results = [];
  let openIndex = 0;
  let closedIndex = 0;

  while (results.length < limit && (openIndex < openItems.length || closedIndex < closedItems.length)) {
    if (openIndex < openItems.length && results.length < limit) {
      results.push(formatIssue(openItems[openIndex++], true));
    }
    if (closedIndex < closedItems.length && results.length < limit) {
      results.push(formatIssue(closedItems[closedIndex++], false));
    }
  }

  return { results };
}

function formatIssue(item, isOpen) {
  const htmlUrl = item.html_url;
  const number = item.number;
  const repositoryUrl = item.repository_url || '';
  const repoMatch = repositoryUrl.split('/repos/')[1];
  const id = repoMatch ? `${repoMatch}#${number}` : String(number);
  const title = textOf(item.title);

  const createdAt = item.created_at || '';
  const date = createdAt.slice(0, 10);

  const sentences = [];
  sentences.push(`${id} "${title}" was reported on GitHub on ${date}.`);

  if (isOpen) {
    const updatedAt = item.updated_at || '';
    const updatedDate = updatedAt.slice(0, 10);
    sentences.push(`${id} is still open and was last changed on ${updatedDate}.`);
  } else {
    const closedAt = item.closed_at || '';
    const closedDate = closedAt.slice(0, 10);
    const reason = item.state_reason;
    let reasonText = '';
    if (reason === 'completed') {
      reasonText = ' as done';
    } else if (reason === 'not_planned') {
      reasonText = ' as not planned';
    } else if (reason === 'duplicate') {
      reasonText = ' as a duplicate';
    }
    sentences.push(`${id} was closed on ${closedDate}${reasonText}.`);
  }

  const comments = item.comments ?? 0;
  const reactionsTotal = item.reactions?.total_count ?? 0;
  sentences.push(`Comments on ${id}: ${comments}, reactions: ${reactionsTotal}.`);

  const rawBody = item.body;
  if (rawBody != null) {
    const cleanedBody = withoutUsers(rawBody);
    const textBody = textOf(cleanedBody);
    const truncatedBody = textBody.slice(0, 1500);
    if (truncatedBody.length > 0) {
      sentences.push(`The report says: ${truncatedBody}`);
    }
  }

  const text = sentences.join(' ');

  return {
    title,
    url: htmlUrl,
    text,
    date,
    kind: 'question',
    id,
  };
}

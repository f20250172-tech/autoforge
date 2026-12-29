import { dayInAddress, dayOf, onlyDay } from '../lib/day.js';
import { dayInData, readPage } from '../lib/page.js';

const PUBLISHED_TAGS = [
  'article:published_time', 'og:article:published_time', 'article:published', 'citation_online_date',
  'citation_publication_date', 'citation_date', 'datepublished', 'dc.date.issued', 'dcterms.issued',
  'parsely-pub-date', 'pubdate', 'publish_date', 'date', 'dc.date', 'dcterms.date', 'dcterms.created',
];
const CHANGED_TAGS = [
  'article:modified_time', 'og:article:modified_time', 'article:modified', 'og:updated_time', 'datemodified',
  'dcterms.modified', 'last-modified', 'lastmod',
];

function dayInTags(meta, names) {
  const name = names.find((one) => dayOf(meta[one]));
  return name ? { day: dayOf(meta[name]), where: `its own details (${name})` } : { day: '', where: '' };
}

const first = (found) => found.find(({ day }) => day) ?? { day: '', where: '' };

export function date({ url, html }) {
  const { data, meta, times } = readPage(html);
  const timesOf = (means) => onlyDay(times.filter((time) => time.means === means).map(({ value }) => value));

  const published = first([
    { day: dayInData(data, 'datePublished', url), where: 'its data for search engines' },
    dayInTags(meta, PUBLISHED_TAGS),
    { day: timesOf('published'), where: 'a marked date in its text' },
    { day: dayInAddress(url), where: 'its address' },
    { day: onlyDay(times.map(({ value }) => value)), where: 'the only marked date in its text' },
  ]);
  const changed = first([
    { day: dayInData(data, 'dateModified', url), where: 'its data for search engines' },
    dayInTags(meta, CHANGED_TAGS),
    { day: timesOf('changed'), where: 'a marked date in its text' },
  ]);

  if (changed.day > published.day) {
    const before = published.day ? `; first published on ${published.day}` : '';
    return { date: changed.day, from: `last changed, says the page in ${changed.where}${before}` };
  }
  return published.day
    ? { date: published.day, from: `published, says the page in ${published.where}` }
    : { date: null };
}

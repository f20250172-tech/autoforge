// Wrong on purpose: in a list of articles the first one counts, also when it is another page.
import { dayInAddress, dayOf } from '../lib/day.js';
import { readPage } from '../lib/page.js';

const PAGE_TYPES = ['Article', 'Posting', 'Page', 'Report', 'Recipe', 'HowTo'];
const PUBLISHED_TAGS = [
  'article:published_time', 'og:article:published_time', 'article:published', 'citation_online_date',
  'citation_publication_date', 'citation_date', 'datepublished', 'dc.date.issued', 'dcterms.issued',
  'parsely-pub-date', 'pubdate', 'publish_date', 'date', 'dc.date', 'dcterms.date', 'dcterms.created',
];
const CHANGED_TAGS = [
  'article:modified_time', 'og:article:modified_time', 'article:modified', 'og:updated_time', 'datemodified',
  'dcterms.modified', 'last-modified', 'lastmod',
];

const isPage = (thing) => [thing['@type']].flat()
  .some((type) => PAGE_TYPES.some((end) => String(type).endsWith(end)));

/** The day of a list of values when all that are known are the same one. */
function onlyDay(values) {
  const days = new Set(values.map((value) => dayOf(value)).filter(Boolean));
  return days.size === 1 ? [...days][0] : '';
}

function dayInData(things, field) {
  return dayOf(things.find((thing) => thing[field])?.[field]);
}

function dayInTags(meta, names) {
  const name = names.find((one) => dayOf(meta[one]));
  return name ? { day: dayOf(meta[name]), where: `its own details (${name})` } : { day: '', where: '' };
}

const first = (found) => found.find(({ day }) => day) ?? { day: '', where: '' };

export function date({ url, html }) {
  const page = readPage(html);
  const things = page.data.filter(isPage);
  const timesOf = (means) => onlyDay(page.times.filter((time) => time.means === means).map(({ value }) => value));

  const published = first([
    { day: dayInData(things, 'datePublished'), where: 'its data for search engines' },
    dayInTags(page.meta, PUBLISHED_TAGS),
    { day: timesOf('published'), where: 'a marked date in its text' },
    { day: dayInAddress(url), where: 'its address' },
    { day: onlyDay(page.times.map(({ value }) => value)), where: 'the only marked date in its text' },
  ]);
  const changed = first([
    { day: dayInData(things, 'dateModified'), where: 'its data for search engines' },
    dayInTags(page.meta, CHANGED_TAGS),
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

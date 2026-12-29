// Wrong on purpose: it looks for tags in the text of the page, so tags in a comment or a script count too.
import { dayInAddress, dayOf } from '../lib/day.js';
import { isThisPage, readPage } from '../lib/page.js';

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

/** The meta tags, looked for in the text of the page instead of read with readPage. */
function tagsIn(html) {
  const meta = {};
  for (const [tag] of html.matchAll(/<meta\s[^>]*>/gi)) {
    const name = /(?:name|property|http-equiv|itemprop)=["']?([^"'\s>]+)/i.exec(tag)?.[1].toLowerCase();
    if (name) meta[name] ??= /content=["']?([^"'>]+)/i.exec(tag)?.[1];
  }
  return meta;
}

/** The day of a list of values when all that are known are the same one. */
function onlyDay(values) {
  const days = new Set(values.map((value) => dayOf(value)).filter(Boolean));
  return days.size === 1 ? [...days][0] : '';
}

function dayInData(things, field, url) {
  const day = onlyDay(things.map((thing) => thing[field]));
  return day || onlyDay(things.filter((thing) => isThisPage(thing, url)).map((thing) => thing[field]));
}

function dayInTags(meta, names) {
  const name = names.find((one) => dayOf(meta[one]));
  return name ? { day: dayOf(meta[name]), where: `its own details (${name})` } : { day: '', where: '' };
}

const first = (found) => found.find(({ day }) => day) ?? { day: '', where: '' };

export function date({ url, html }) {
  const page = { ...readPage(html), meta: tagsIn(html) };
  const things = page.data.filter(isPage);
  const timesOf = (means) => onlyDay(page.times.filter((time) => time.means === means).map(({ value }) => value));

  const published = first([
    { day: dayInData(things, 'datePublished', url), where: 'its data for search engines' },
    dayInTags(page.meta, PUBLISHED_TAGS),
    { day: timesOf('published'), where: 'a marked date in its text' },
    { day: dayInAddress(url), where: 'its address' },
    { day: onlyDay(page.times.map(({ value }) => value)), where: 'the only marked date in its text' },
  ]);
  const changed = first([
    { day: dayInData(things, 'dateModified', url), where: 'its data for search engines' },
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

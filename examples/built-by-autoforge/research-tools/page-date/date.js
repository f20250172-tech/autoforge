import { readPage, dayInData } from '../lib/page.js';
import { dayOf, onlyDay, dayInAddress } from '../lib/day.js';

export function date({ url, html }) {
  const { data, meta, times } = readPage(html);

  // 1. Published day search in order
  let pubDay = '';
  let pubWhere = '';

  // its data for search engines (published)
  const dPub = dayInData(data, 'datePublished', url);
  if (dPub) {
    pubDay = dPub;
    pubWhere = 'its data for search engines';
  }

  // its own details (NAME) - published meta tags
  if (!pubDay) {
    const pubMetaNames = [
      'article:published_time',
      'og:article:published_time',
      'article:published',
      'citation_online_date',
      'citation_publication_date',
      'citation_date',
      'datepublished',
      'dc.date.issued',
      'dcterms.issued',
      'parsely-pub-date',
      'pubdate',
      'publish_date',
      'date',
      'dc.date',
      'dcterms.date',
      'dcterms.created'
    ];
    for (const name of pubMetaNames) {
      const val = meta[name];
      const parsed = dayOf(val);
      if (parsed) {
        pubDay = parsed;
        pubWhere = `its own details (${name})`;
        break;
      }
    }
  }

  // a marked date in its text (published)
  if (!pubDay) {
    const pubTimes = times.filter((t) => t.means === 'published').map((t) => t.value);
    const d = onlyDay(pubTimes);
    if (d) {
      pubDay = d;
      pubWhere = 'a marked date in its text';
    }
  }

  // its address (published)
  if (!pubDay) {
    const d = dayInAddress(url);
    if (d) {
      pubDay = d;
      pubWhere = 'its address';
    }
  }

  // the only marked date in its text (published)
  if (!pubDay) {
    const allTimes = times.map((t) => t.value);
    const d = onlyDay(allTimes);
    if (d) {
      pubDay = d;
      pubWhere = 'the only marked date in its text';
    }
  }


  // 2. Changed day search in order
  let chgDay = '';
  let chgWhere = '';

  // its data for search engines (changed)
  const dChg = dayInData(data, 'dateModified', url);
  if (dChg) {
    chgDay = dChg;
    chgWhere = 'its data for search engines';
  }

  // its own details (NAME) - changed meta tags
  if (!chgDay) {
    const chgMetaNames = [
      'article:modified_time',
      'og:article:modified_time',
      'article:modified',
      'og:updated_time',
      'datemodified',
      'dcterms.modified',
      'last-modified',
      'lastmod'
    ];
    for (const name of chgMetaNames) {
      const val = meta[name];
      const parsed = dayOf(val);
      if (parsed) {
        chgDay = parsed;
        chgWhere = `its own details (${name})`;
        break;
      }
    }
  }

  // a marked date in its text (changed)
  if (!chgDay) {
    const chgTimes = times.filter((t) => t.means === 'changed').map((t) => t.value);
    const d = onlyDay(chgTimes);
    if (d) {
      chgDay = d;
      chgWhere = 'a marked date in its text';
    }
  }


  // 3. Evaluate published vs changed according to rules:
  // "The changed day is later than the published one, or only the changed one is known: date is the changed day, and from is
  // last changed, says the page in WHERE, followed by ; first published on DAY when the published day is known."
  // "Otherwise date is the published day, and from is published, says the page in WHERE. Many pages name a changed day that is before the published one: it does not count."
  // "No day at all: { date: null }."

  let effectiveDate = null;
  let fromStr = '';

  const hasPub = Boolean(pubDay);
  const hasChg = Boolean(chgDay);

  let useChanged = false;
  if (hasChg && (!hasPub || chgDay > pubDay)) {
    useChanged = true;
  }

  if (useChanged) {
    effectiveDate = chgDay;
    fromStr = `last changed, says the page in ${chgWhere}`;
    if (hasPub) {
      fromStr += `; first published on ${pubDay}`;
    }
  } else if (hasPub) {
    effectiveDate = pubDay;
    fromStr = `published, says the page in ${pubWhere}`;
  }

  if (!effectiveDate) {
    return { date: null };
  }

  return {
    date: effectiveDate,
    from: fromStr
  };
}

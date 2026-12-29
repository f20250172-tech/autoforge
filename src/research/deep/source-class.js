// @ts-check
/**
 * What kind of source a page is, by its address and by what the tool said about it.
 *
 * Models follow the wording of a page and hardly notice who wrote it, so this is decided here. The class ranks and
 * labels a source; it never keeps one out, because then the evidence against a claim would disappear too. The lists are
 * short on purpose: they hold only what is clear, and everything else is "unknown".
 */
import { namesIn } from './facts.js';

/** @typedef {import('./shapes.js').SourceClass} SourceClass */
/** @typedef {import('./shapes.js').Brief} Brief */

/** Anybody can write here, also below the address of an office. */
const OPINION_KINDS = new Set(['comment', 'question']);

/** What the tools say (research bot, `kind`). "article" and "page" say nothing about who wrote it. */
const CLASS_OF_KIND = new Map(Object.entries(/** @type {Record<string, SourceClass>} */ ({
  paper: 'study', preprint: 'study', review: 'study', data: 'data', package: 'data', law: 'authority',
  encyclopaedia: 'reference', book: 'reference', repository: 'maker',
})));

/**
 * The first line that fits decides. A host stands for itself and everything below it; `path` narrows it down.
 * @type {Array<{ class: SourceClass, hosts?: string, host?: RegExp, path?: RegExp }>}
 */
const RULES = [
  {
    class: 'community', hosts: 'github.com gitlab.com codeberg.org',
    path: /^\/[^/]+\/[^/]+\/(?:-\/)?(?:issues|discussions|pulls?|merge_requests)(?:\/|$)/,
  },
  {
    class: 'community',
    hosts: `news.ycombinator.com stackoverflow.com stackexchange.com serverfault.com superuser.com askubuntu.com
      reddit.com quora.com lobste.rs x.com twitter.com facebook.com`,
  },
  { class: 'community', host: /^(?:forums?|community|discuss|discourse)\./ },
  {
    class: 'study',
    hosts: `doi.org arxiv.org biorxiv.org medrxiv.org europepmc.org pubmed.ncbi.nlm.nih.gov pmc.ncbi.nlm.nih.gov
      cochranelibrary.com`,
  },
  { class: 'study', hosts: 'ncbi.nlm.nih.gov', path: /^\/pmc\// },
  { class: 'study', path: /\/10\.\d{4,9}\/[^/]/ },
  {
    class: 'data',
    hosts: `npmjs.com npmjs.org pypi.org crates.io rubygems.org packagist.org worldbank.org ourworldindata.org
      wikidata.org clinicaltrials.gov`,
  },
  { class: 'authority', host: /(?:^|\.)(?:gov|mil|int|gouv)(?:\.[a-z]{2})?$/ },
  {
    class: 'authority',
    hosts: `europa.eu bund.de admin.ch gc.ca un.org iso.org ietf.org rfc-editor.org w3.org whatwg.org unicode.org
      ecma-international.org`,
  },
  { class: 'reference', hosts: 'wikipedia.org wiktionary.org britannica.com developer.mozilla.org plato.stanford.edu' },
  {
    class: 'press',
    hosts: `reuters.com apnews.com bbc.com bbc.co.uk theguardian.com nytimes.com washingtonpost.com wsj.com ft.com
      economist.com bloomberg.com npr.org aljazeera.com dw.com tagesschau.de spiegel.de zeit.de faz.net sueddeutsche.de
      nzz.ch derstandard.at lemonde.fr elpais.com`,
  },
  { class: 'maker', hosts: 'github.com gitlab.com codeberg.org githubusercontent.com readthedocs.io' },
  { class: 'maker', host: /^(?:docs|documentation|developers?)\./ },
  { class: 'maker', path: /^\/(?:docs|documentation)(?:\/|$)/ },
  { class: 'shop', host: /^(?:shop|store)\.|(?:^|\.)(?:amazon|ebay)\.(?:com|co\.)?[a-z]*$/ },
  { class: 'shop', hosts: 'etsy.com aliexpress.com' },
  { class: 'shop', path: /^\/(?:shop|store|product|cart)(?:\/|$)/ },
];
const PARSED = RULES.map((rule) => ({ ...rule, hosts: rule.hosts?.split(/\s+/) }));

/**
 * The question, when it is about software or another product. Only there does the name in an address tell whose site it
 * is: "paris.example" does not speak for Paris, and a shop may be called like the medicine that it sells.
 * @param {Pick<Brief, 'question' | 'parts'> & { isAboutProduct?: boolean }} brief
 * @returns {string} '' for every other question
 */
export const productIn = ({ question, parts, isAboutProduct }) => {
  const fields = parts.flatMap((part) => part.fields ?? []);
  return isAboutProduct ?? (fields.includes('software') && !fields.includes('medicine')) ? question : '';
};

/**
 * @param {{ url: string, kind?: string, question?: string }} source `kind` as the tool gave it; `question` about a
 *   product (see `productIn`) tells whose it is: a site with exactly that name writes about its own
 * @returns {SourceClass}
 */
export function classOf({ url, kind = '', question = '' }) {
  if (OPINION_KINDS.has(kind)) return 'community';
  const address = parse(url);
  if (address) {
    const { host, pathname } = address;
    const rule = PARSED.find((r) =>
      (!r.hosts || r.hosts.some((known) => host === known || host.endsWith(`.${known}`)))
      && (!r.host || r.host.test(host)) && (!r.path || r.path.test(pathname)));
    if (rule) return rule.class;
  }
  const byKind = CLASS_OF_KIND.get(kind);
  if (byKind) return byKind;
  const name = address ? siteOf(address.host).split('.')[0].replaceAll('-', '') : '';
  return namesIn(question).some(({ key }) => key === name) ? 'maker' : 'unknown';
}

/** @param {string} url @returns {{ host: string, pathname: string } | null} */
function parse(url) {
  if (!URL.canParse(url)) return null;
  const { hostname, pathname, protocol } = new URL(url);
  return /^https?:$/.test(protocol) ? { host: hostname.replace(/^www\./, ''), pathname } : null;
}

/**
 * The address of which a page is a stored copy; any other address as it is. Who wrote it is not the archive.
 * @param {string} url
 */
export const originalOf = (url) => url.replace(/^https?:\/\/web\.archive\.org\/web\/\d+(?:[a-z]{2}_)?\//, '');

/**
 * The part of a host that one owner registers: "news.daily.co.uk" belongs to "daily.co.uk".
 * @param {string} host
 * @returns {string}
 */
export function siteOf(host) {
  return host.split('.').slice(/\.(?:co|com|org|net|ac|gov|edu)\.[a-z]{2}$/.test(host) ? -3 : -2).join('.');
}

/**
 * Who says what a statement rests on. A register counts the versions itself, but what the thing is and what it can do
 * was written there by its maker: "The description of bee on npm is "never loses a job"".
 * @param {SourceClass} kind of the page
 * @param {string} quote
 * @returns {SourceClass}
 */
export const speakerOf = (kind, quote) => (kind === 'data' && /^The description of \S/.test(quote) ? 'maker' : kind);

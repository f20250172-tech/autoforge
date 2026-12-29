// @ts-check
/** Who stands behind an address? Asked to count independent sources. */

/** Endings below which everybody can have a name: `bbc.co.uk` is not `guardian.co.uk`. */
const SHARED_ENDINGS = /\.(?:ac|co|com|edu|go|gob|gouv|gov|govt|mil|ne|net|nhs|nic|or|org|sch)\.[a-z]{2}$/;
/** Here everybody has a name of his own in front, as below a national ending. */
const SHARED_HOSTS = new RegExp(String.raw`\.(?:${[
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'netlify.app', 'vercel.app', 'web.app', 'firebaseapp.com',
  'herokuapp.com', 'onrender.com', 'blogspot.com', 'wordpress.com', 'substack.com', 'tumblr.com', 'neocities.org',
  'readthedocs.io', 'fandom.com', 'stackexchange.com', 'medium.com',
].map((host) => host.replaceAll('.', String.raw`\.`)).join('|')})$`);
const REPOSITORIES = /(?:^|\.)githubusercontent\.com$|^(?:api\.|www\.)?github\.com$/;

/** What journals put behind the DOI in their addresses. */
const FORMS_OF_A_PAPER = /(?:\/|\.)(?:abstract|epdf|figures|full|full-text|fulltext|html|meta|pdf|references|short)$/i;

/**
 * The site; on GitHub the repository; in a collection of papers the paper, whichever of its addresses was opened.
 *
 * A DOI and the page of the journal are only known as one when the DOI stands in both addresses. The number of an
 * article at PubMed says nothing about its DOI.
 * @param {string} url
 * @returns {string}
 */
export function siteOf(url) {
  if (!URL.canParse(url)) return url;
  const { hostname, pathname } = new URL(url);
  const paper = paperOf(hostname, pathname);
  if (paper) return paper;
  if (REPOSITORIES.test(hostname)) {
    const parts = pathname.toLowerCase().split('/').filter((part) => part !== '' && part !== 'repos');
    return `github:${parts.slice(0, 2).join('/')}`;
  }
  if (hostname === 'registry.npmjs.org') return 'npmjs.com';
  const isShared = SHARED_ENDINGS.test(hostname) || SHARED_HOSTS.test(hostname);
  return hostname.split('.').slice(isShared ? -3 : -2).join('.');
}

/** @param {string} host @param {string} pathname @returns {string | null} */
function paperOf(host, pathname) {
  const path = pathname.replaceAll('%2F', '/').replaceAll('%2f', '/').replace(/\/+$/, '');
  if (/(?:^|\.)arxiv\.org$/.test(host)) {
    const number = /^\/[a-z-]+\/(.+?)(?:\.pdf)?$/i.exec(path)?.[1];
    return number ? `arxiv:${withoutVersion(number)}` : null;
  }
  const doi = /\/(10\.\d{4,9}\/.+)$/.exec(path)?.[1].toLowerCase();
  if (doi) {
    const arxiv = /^10\.48550\/arxiv\.(.+)$/.exec(doi)?.[1];
    if (arxiv) return `arxiv:${withoutVersion(arxiv)}`;
    // bioRxiv puts the version behind it: 10.1101/2031.01.01.123v2.full
    return `doi:${doi.replace(FORMS_OF_A_PAPER, '').replace(/^(10\.1101\/[\d.]+)v\d+$/, '$1')}`;
  }
  if (!/(?:^|\.)(?:ncbi\.nlm\.nih\.gov|europepmc\.org)$/.test(host)) return null;
  const free = /\/(PMC\d+)$/i.exec(path)?.[1];
  if (free) return `pmc:${free.toUpperCase()}`;
  const number = /(?:^|\/)(\d+)$/.exec(path)?.[1];
  return number ? `pubmed:${number}` : null;
}

/** @param {string} number */
const withoutVersion = (number) => number.toLowerCase().replace(/v\d+$/, '');

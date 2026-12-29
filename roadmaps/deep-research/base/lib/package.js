// @ts-check
/** What somebody means who names a package of software and one of its versions, and what is said about it. */
import { textOf } from './html.js';

/** A name, maybe with extras in [ ], then signs or the word "version", then something that begins with a digit. */
const WISH = new RegExp([
  /^[\s"'`]*(@?[^\s"'`@=<>~^!,;:()[\]]+)["'`]*(?:\[[^\]]*\])?/,
  /(?:[\s@=<>~^!,;:("'`]+(?:version\s+)?v?(\d[\w.+-]*))?/,
].map(({ source }) => source).join(''), 'i');

/**
 * @param {string} text such as "fastify 5", "@types/node@20.1.0", "flask==3.0.0" or "react version 19"
 * @returns {{ name: string, version: string }} the name as it is written there; `version` is "" when none is named
 */
export function packageAsked(text) {
  const [, name = text.trim(), version = ''] = WISH.exec(text) ?? [];
  return { name, version: version.replace(/(?:\.x)*[.+-]*$/i, '') };
}

/** "5.0.0", "5.0" and "v5" are one version. @param {string} version */
const shortOf = (version) => version.toLowerCase().replace(/^v/, '').replace(/(?:\.0)+$/, '');

/** @param {string} a @param {string} b versions of digits and dots @returns {number} */
function inOrder(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  const at = left.findIndex((part, i) => part !== right[i]);
  return at === -1 ? left.length - right.length : left[at] - (right[at] ?? -1);
}

/**
 * @param {string[]} versions all that there are
 * @param {string} wanted as somebody writes it: "19" is "19.0.0", and when that was never published, the first one of
 *   19 that was
 * @returns {string} the one of `versions` that is meant, or "" when there is none
 */
export function findVersion(versions, wanted) {
  if (wanted === '' || versions.includes(wanted)) return wanted;
  const same = versions.find((version) => shortOf(version) === shortOf(wanted));
  if (same) return same;
  const later = versions.filter((version) => version.startsWith(`${wanted}.`) && /^[\d.]+$/.test(version));
  return later.sort(inOrder)[0] ?? '';
}

/** 2.0.0-beta.1, 2.0b1, 2.0rc1, 2.0.dev3; but not 2.0.post1. @param {string} version */
const isTrial = (version) => /-|\d(?:a|b|rc|\.?dev)\d*/i.test(version);
/** For Python "0.9.1-3" is the third correction of 0.9.1. For npm it is a trial version. */
const CORRECTION = /-\d+$/;

/** @param {string | null | undefined} time "2021-05-04T08:00:00Z" */
const dayOf = (time) => time?.slice(0, 10);

/** What the makers write can be a whole page, and that would push everything else out of the text. */
const MAX_TOLD_CHARS = 500;

/** @param {string} text in one line @returns {string} its beginning, up to the end of a word */
function beginningOf(text) {
  if (text.length <= MAX_TOLD_CHARS) return text;
  const cut = text.slice(0, MAX_TOLD_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  // Japanese has no spaces. There it ends between two signs, but not inside one that has two parts.
  return `${space > MAX_TOLD_CHARS / 2 ? cut.slice(0, space) : cut.slice(0, -1).replace(/[\uD800-\uDBFF]$/, '')} …`;
}

/** No more than this is looked at, because looking for tags in a very long text takes many seconds. */
const MAX_READ_CHARS = 20_000;
/** @param {unknown} text */
const plainOf = (text) => textOf(typeof text === 'string' ? text.slice(0, MAX_READ_CHARS) : text);

/**
 * What the makers say of a package or a project, as plain text of a length that can be told.
 * @param {unknown} text as the source sends it, or nothing
 * @returns {string} what is longer than 500 characters ends with " …"
 */
export const shortText = (text) => beginningOf(plainOf(text));

/** The sites that npm knows by a short name: "gitlab:owner/name". A bare "owner/name" lies on GitHub. */
const SITES = {
  'github:': 'github.com', 'gitlab:': 'gitlab.com', 'bitbucket:': 'bitbucket.org', 'gist:': 'gist.github.com',
};
/** A name for signing in, which can hold a password, and "git@github.com:owner/name", where ":" stands for "/". */
const SIGN_IN = /^[^/]*@/;
const COLON_AS_SLASH = /^([^/:]+):(?!\d+(?:\/|$))/;
/** "owner/name". One sign before the "/" is not taken for an owner: "n/a", "w/o" and "i/o" are written there too. */
const ON_GITHUB = /^(?!(?:and|either)\/or$)(?=[a-z\d][\w-]+\/[\w.-]+(?:#.*)?$)/i;
/** "ssh.dev.azure.com" and "altssh.gitlab.com" answer git, but show no page. */
const ONLY_FOR_GIT = /^(?:vs-|alt)?ssh\./;
const MAX_ADDRESS_CHARS = 300;

/**
 * Where a person can read the source code. Registers hold it as git or npm need it, in many forms.
 * @param {unknown} repository an object with `url`, a text, or nothing
 * @returns {string} "https://github.com/owner/name", or "" when it is no place on the web
 */
export function codeAddress(repository) {
  const sent = /** @type {any} */ (repository)?.url ?? repository;
  if (typeof sent !== 'string' || sent.length > MAX_ADDRESS_CHARS || /\s/.test(sent.trim())) return '';
  const full = sent.trim()
    .replace(/^(?:github|gitlab|bitbucket|gist):(?!\/)/i, (site) =>
      `https://${SITES[/** @type {keyof typeof SITES} */ (site.toLowerCase())]}/`)
    .replace(ON_GITHUB, 'https://github.com/')
    // "git@github.com:owner/name.git" and "github.com/owner/name" say no protocol.
    .replace(/^(?=[\w.-]+@[\w-]+\.[\w.-]+[:/]|(?:www\.)?(?:github|gitlab)\.com\/)/i, 'ssh://');
  const [, protocol, place] = /^(?:git\+)?(https?|ssh|git):\/\/(.+)$/i.exec(full) ?? [];
  const address = `https://${place?.replace(SIGN_IN, '').replace(COLON_AS_SLASH, '$1/')}`;
  if (!place || !URL.canParse(address)) return '';
  const { hostname, host, pathname } = new URL(address);
  const path = pathname.replace(/\/+$/, '').replace(/\.git$/i, '');
  // "https://github.com" and "https://localhost/code" are places, but not where somebody finds this project.
  if (path === '' || !/\.[a-z][a-z\d-]+$/.test(hostname) || ONLY_FOR_GIT.test(hostname)) return '';
  // The port is that of git, unless the web is asked at it.
  return `https://${protocol.toLowerCase() === 'https' ? host : hostname}${path}`;
}

/** How makers call the place of the source code, in small letters and without signs: "GitHub: repo" is "githubrepo". */
const CODE_LABELS = ['source', 'sources', 'sourcecode', 'repository', 'code', 'github', 'githubrepo'];

/**
 * The address of the source code among the links of a package. The makers chose the names of the links, and only a
 * whole name says what is behind it: "CI: GitHub" are the runs of the tests, "GitHub: issues" the reports of mistakes.
 * @param {unknown} links an object with an address for each name, such as `project_urls` of PyPI, or nothing
 * @returns {string} as `codeAddress` returns it, of the first link that has one
 */
export function codeAddressAmong(links) {
  return Object.entries(links ?? {})
    .filter(([label]) => CODE_LABELS.includes(label.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')))
    .map(([, address]) => codeAddress(address)).find(Boolean) ?? '';
}

/** A longer text is no name: some makers put the whole licence there, also without a line break. */
const MAX_LICENCE_CHARS = 200;
/** Old tools wrote "UNKNOWN" when nothing was said. Others lead elsewhere: "SEE LICENSE IN terms.md", "LICENSE.txt". */
const NO_NAME = new RegExp([
  /unknown|none|n\/a|tbd|todo|not specified/, /(?:please )?see\b.*|specified\b.*|file:.*/, /licen[cs]e(?:\.\w+| file)?/,
].map(({ source }) => source).join('|').replace(/^(.*)$/, '^\\W*(?:$1)\\W*$'), 'i');
/** "# my-package" is a heading that got there by mistake. */
const isNoName = (/** @type {string} */ text) => NO_NAME.test(text) || !/^[^#]*\p{L}/u.test(text);
/** In "BSD, Copyright (c) 2020 Kite Inc." the name of the licence ends where the notice begins. */
const NOTICE = /[\s,;(]*(?:\bcopyright\s*(?:\(c\)|©|\d{4})|\(c\)\s*\d{4}|©).*$/i;

/** @param {unknown} text @returns {string} in one line, "" when it is no text */
const inOneLine = (text) => (typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : '');

/** @param {unknown} license @returns {string} the name of a licence, or "" when the text is none */
function licenceNameIn(license) {
  if (typeof license !== 'string' || /[\r\n]/.test(license.trim())) return '';
  const text = inOneLine(license);
  return text.length > MAX_LICENCE_CHARS || isNoName(text) ? '' : text.replace(NOTICE, '');
}

/** The texts of these licences begin with their names. */
const NAME_ABOVE_TEXT = new RegExp(String.raw`^\W*(?:the )?((?:(?:MIT|ISC|BSD [0-4]-Clause(?: "\w+")?) License)`
  + String.raw`|(?:Apache|Mozilla Public|GNU (?:Lesser |Affero )?General Public) License(?:,? Version \d(?:\.\d)?)?)`,
'i');

/**
 * The licence of a package on PyPI, which has three places for it, and any of them can be empty or hold something else.
 * @param {{ license_expression?: unknown, license?: unknown, classifiers?: unknown }} info as the answer holds it
 * @returns {string} "" when it is not known
 */
export function licenceOf({ license_expression: expression, license, classifiers }) {
  const names = (Array.isArray(classifiers) ? classifiers : []).map(inOneLine)
    // "License :: OSI Approved" alone has no name.
    .filter((one) => /^License :: (?!OSI Approved$)/.test(one))
    // What is approved says more than "Freely Distributable" beside it.
    .sort((a, b) => Number(b.includes(':: OSI Approved ::')) - Number(a.includes(':: OSI Approved ::')))
    .map((one) => one.slice(one.lastIndexOf(' :: ') + 4));
  return inOneLine(expression) || licenceNameIn(license) || [...new Set(names)].join(', ')
    // The last thing to go by: somebody put the whole text there, and said nothing in the other places.
    || (NAME_ABOVE_TEXT.exec(inOneLine(license))?.[1] ?? '');
}

const MOST_KEYWORDS = 12;
/** What is longer is a sentence. */
const MAX_KEYWORD_CHARS = 50;

/**
 * The words under which the makers want a package to be found.
 * @param {unknown} sent an array, or one text with commas, semicolons or spaces between them, or nothing
 * @returns {string[]} each once, without signs that would end the sentence or the quotation in which they are told
 */
function keywordsOf(sent) {
  const texts = (Array.isArray(sent) ? sent.slice(0, 100) : [sent]).map(plainOf);
  // In an array and between commas a keyword can have two words: "data validation".
  const hasOnlySpaces = !Array.isArray(sent) && !/[,;]/.test(texts[0]);
  const words = texts.flatMap((text) => text.split(hasOnlySpaces ? ' ' : /[,;]/))
    .map((word) => word.replace(/["“”„]|[.!?…]+(?=\s|$)/g, '').trim())
    .filter((word) => /[\p{L}\p{N}]/u.test(word) && word.length <= MAX_KEYWORD_CHARS && !word.includes('://'));
  const small = words.map((word) => word.toLowerCase());
  return words.filter((_word, i) => small.indexOf(small[i]) === i).slice(0, MOST_KEYWORDS);
}

/**
 * The one result about a package, with everything in whole sentences. What is null, undefined or "" is left out.
 * @param {object} known
 * @param {string} known.source "npm"
 * @param {string} known.name as the source writes it
 * @param {string} known.wanted the version as it was asked for, or ""
 * @param {string} known.found the version that is meant by it, or ""
 * @param {string} known.newest
 * @param {string[]} known.versions all that there are
 * @param {Record<string, string | undefined>} known.times when each version was published, as the source writes it
 * @param {string | null} [known.first] when the package was first published; without it the earliest of `times`
 * @param {string | null} [known.licence]
 * @param {string} [known.program] what the package runs on: "Python"
 * @param {string | null} [known.range] which versions of that program
 * @param {string | null} [known.address] of the source code
 * @param {string | null} [known.description]
 * @param {unknown} [known.keywords] as the source sends them: an array, or one text
 * @param {string | null} [known.warning]
 * @param {string} known.url
 */
export function packageResult({
  source, name, wanted, found, newest, versions, times, first, licence, program, range, address, description, keywords,
  warning, url,
}) {
  const version = found || newest;
  const timeOf = (/** @type {string} */ one) => times[one] ?? '';
  const isTold = (/** @type {string} */ one) => !isTrial(program === 'Python' ? one.replace(CORRECTION, '') : one);
  const last = versions.filter((one) => timeOf(one) !== '' && isTold(one))
    .sort((a, b) => timeOf(b).localeCompare(timeOf(a))).slice(0, 5).map((one) => `${one} (${dayOf(timeOf(one))})`);
  const start = dayOf(first) || dayOf(versions.map(timeOf).filter(Boolean).sort()[0]);
  const about = shortText(description);
  // The sentence ends with a full stop of its own.
  const terms = beginningOf(inOneLine(String(licence ?? ''))).replace(/[\s.]+$/, '');
  const hasTerms = terms !== '' && !isNoName(terms);
  const words = keywordsOf(keywords);
  const caution = plainOf(warning);
  const text = [
    found && timeOf(found) && `Version ${found} of ${name} was published on ${source} on ${dayOf(timeOf(found))}.`,
    wanted && !found && `There is no version ${wanted} of ${name} on ${source}.`,
    timeOf(newest) && `The newest version of ${name} on ${source} is ${newest}, published on ${dayOf(timeOf(newest))}.`,
    start && `The first day of ${name} on ${source} was ${start}.`,
    `The number of versions of ${name} on ${source} is ${versions.length}.`,
    last.length > 0 && `The last versions of ${name} on ${source}: ${last.join(', ')}.`,
    hasTerms && `The licence of ${name} ${newest} is ${terms}.`,
    range && `Version ${newest} of ${name} needs ${program} ${beginningOf(inOneLine(String(range)))}.`,
    address && `The address ${address} holds the source code of ${name}.`,
    about && `The description of ${name} on ${source} is "${about}".`,
    // What the makers say of their package stands in quotation marks: whoever reads the text can tell it from facts.
    words.length > 0 && `The makers of ${name} gave it the keywords "${words.join(', ')}".`,
    caution,
  ].filter(Boolean).join(' ');
  return {
    title: `${name} ${version}`, id: `${name}@${version}`, kind: 'package', url, date: dayOf(times[version]), text,
    warning: caution,
  };
}

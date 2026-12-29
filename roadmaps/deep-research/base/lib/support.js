// @ts-check
/** Which product and which version of it somebody means, and until when that one gets support, in whole sentences. */
import { SourceError } from './http.js';

/**
 * @typedef {object} Release one version of a product
 * @property {string} version the short name that the source gives it: "22.04"
 * @property {string | null} [label] how the source shows it: "22.04 'Jammy Jellyfish' (LTS)"
 * @property {string | null} [codename] "Jammy Jellyfish"
 * @property {string | null} [released] "2022-04-21"
 * @property {boolean} [isLts] it gets long-term support now
 * @property {string | null} [ltsFrom] the day on which that begins
 * @property {End} [active] when new features and other corrections end
 * @property {End} [life] when the support ends that everybody gets
 * @property {End} [extended] when the longer support ends, which often costs money
 * @property {End} [sale] when it is no longer sold
 * @property {string | null} [newest] the last correction of this version: "22.04.5"
 * @property {string | null} [newestDay]
 *
 * @typedef {{ isOver?: boolean | null, day?: string | null }} End `isOver` null or undefined: there is no such thing
 */

const MOST_LISTED = 12;
/** People say "Kafka" and "Windows". */
const MAKER = /^(?:apache|apple|eclipse|google|hashicorp|microsoft|mozilla)\s+(?=\S)/i;
/** "(LTS)" or "(Upcoming ELS)" stands last in the label of a version with long-term support. */
const LTS_MARK = /\s*\([^()]*\)$/;

/** "Node.js", "node js" and "nodejs" are one name, but 1.6 is not 16. @param {unknown} text */
const keyOf = (text) => String(text ?? '').toLowerCase().replace(/(?<!\d)\.|\.(?!\d)|[^\p{L}\p{N}+#.]/gu, '');
/** @param {string} text @returns {string[]} */
const wordsOf = (text) => text.split(/[\s"'`,;?!()]+/).filter((word) => keyOf(word) !== '');

/**
 * @param {string} query "Ubuntu 22.04", "node.js 20", "python3.12" or "Windows Server 2019 end of life": the name
 *   stands at the beginning
 * @param {{ id: string, names: string[] }[]} products all that the source knows; `names`: every way to write one
 * @returns {{ id: string, version: string } | null} `version` is what stands behind the name, or ""; null when the
 *   source does not know the product
 */
export function productAsked(query, products) {
  /** @type {Map<string, string>} */
  const byName = new Map();
  const names = products.flatMap(({ id, names: own }) => [id, ...own].map((name) => ({ id, name })));
  // The name of one product may be the second name of another, so the short forms come after all others.
  for (const { id, name } of [...names, ...names.map((one) => ({ ...one, name: one.name.replace(MAKER, '') }))]) {
    if (!byName.has(keyOf(name))) byName.set(keyOf(name), id);
  }
  const written = wordsOf(query);
  const [, name, number] = /^(.*?\p{L}[^\d]*?)[-.@=]*(\d[\w.]*)$/u.exec(written[0] ?? '') ?? [];
  for (const words of [written, ...(name ? [[name, number, ...written.slice(1)]] : [])]) {
    for (let length = Math.min(words.length, 8); length > 0; length--) {
      const id = byName.get(keyOf(words.slice(0, length).join('')));
      if (id) return { id, version: words.slice(length).join(' ').replace(/^(?:versions?\s+|v(?=\d))+/i, '') };
    }
  }
  return null;
}

/** The label without the codename and without what is said about LTS: both have a sentence of their own.
 * @param {Release} release */
function plainLabel({ version, label, codename, isLts, ltsFrom }) {
  const own = codename ? [`'${codename}'`, `(${codename})`] : [];
  const unmarked = (label ?? '').replace(isLts || ltsFrom ? LTS_MARK : '', '');
  const plain = own.reduce((text, name) => text.replace(name, ' '), unmarked).replace(/\s+/g, ' ').trim();
  return keyOf(plain) === '' ? version : plain;
}

/**
 * Several editions can come out on one day. Then the one whose support ends first stands first: who reads only that one
 * must not think that he has more time. @param {Release[]} releases
 */
const newestFirst = (releases) => releases.toSorted((a, b) => (b.released ?? '').localeCompare(a.released ?? '')
  || (a.life?.day ?? '9').localeCompare(b.life?.day ?? '9'));

/** "11" and "11 24h2" begin "11-24h2-e" and "11 24H2 (E)", but "1" does not.
 * @param {string} start @param {Release} one */
function isBegunBy(start, one) {
  const [begin, ...names] = [start, one.version, plainLabel(one)].map((name) => name.toLowerCase().replace(/-/g, ' '));
  return names.some((name) => name.startsWith(begin) && /^[^\p{L}\p{N}]/u.test(name.slice(begin.length)));
}

/**
 * The words that can name a version: from the beginning, or from the number when one or two words stand before it, as
 * in "macOS X 10.9" or "Java SE 8". @param {string} wanted
 */
function wishesIn(wanted) {
  const words = wordsOf(wanted);
  const at = words.slice(0, 3).findIndex((word) => /^\d/.test(word));
  const from = [...new Set([0, Math.max(at, 0)])].map((start) => words.slice(start, start + 10));
  return {
    number: words[at] ?? '', first: (words[0] ?? '').toLowerCase(),
    /** The longest first. */
    texts: from.flatMap((some) => some.map((_, i) => some.slice(0, some.length - i).join(' '))),
  };
}

/** Those that begin with the longest of the `texts` with which any begins. @param {string[]} texts
 * @param {Release[]} releases */
const allBegunBy = (texts, releases) => texts.filter((text) => /^\d/.test(text))
  .map((text) => releases.filter((one) => isBegunBy(text, one))).find((some) => some.length > 0) ?? [];

/**
 * @param {Release[]} releases
 * @param {string} wanted `version` of productAsked; what stands behind the version in it does no harm
 * @returns {Release | undefined} the one that is meant by "22.04", "22.04.5" or "jammy", and the newest that can be
 *   meant by "22" or "LTS"; undefined when there is none
 */
export function findRelease(releases, wanted) {
  const { number, first, texts } = wishesIn(wanted);
  for (const key of texts.map(keyOf)) {
    const named = (/** @type {(one: Release) => unknown[]} */ namesOf) =>
      releases.find((one) => namesOf(one).some((name) => keyOf(name) === key));
    const exact = named((one) => [one.version, one.label]) ?? named((one) => [plainLabel(one), one.codename]);
    if (exact) return exact;
  }
  if (first === 'lts') return newestFirst(releases.filter(({ isLts }) => isLts))[0];
  if (number) {
    // "20.11.1" is one of the corrections of "20".
    const [longest] = releases.filter(({ version }) => number.toLowerCase().startsWith(`${version.toLowerCase()}.`))
      .sort((a, b) => b.version.length - a.version.length);
    if (longest) return longest;
    return newestFirst(allBegunBy(texts, releases))[0];
  }
  return first.length > 3
    ? releases.find(({ codename }) => wordsOf(codename ?? '')[0]?.toLowerCase() === first) : undefined;
}

/** "Google Lamp" and "Lamp 6a" are "Google Lamp 6a". @param {string} product @param {Release} release */
function nameOf(product, release) {
  const words = product.split(' ');
  const own = plainLabel(release);
  if (own.toLowerCase().startsWith(`${words[0].toLowerCase()} `)) return own;
  const isDouble = (/** @type {number} */ i) => `${own} `.toLowerCase()
    .startsWith(`${words.slice(i).join(' ').toLowerCase()} `);
  const at = words.findIndex((_, i) => isDouble(i));
  return [...(at === -1 ? words : words.slice(0, at)), own].join(' ');
}

/** @param {End | undefined} end @param {[ended: string, ends: string, isOver: string, goesOn: string]} said */
function endOf(end, [ended, ends, isOver, goesOn]) {
  if (typeof end?.isOver !== 'boolean') return '';
  if (end.day) return `${end.isOver ? ended : ends} on ${end.day}.`;
  return end.isOver ? isOver : goesOn;
}

/** @param {string} name @param {Release} release @param {boolean} hasLts other versions of it have long-term support */
function ltsOf(name, { isLts, ltsFrom }, hasLts) {
  if (isLts) return `${name} is a version with long-term support (LTS)${ltsFrom ? ` since ${ltsFrom}` : ''}.`;
  if (ltsFrom) return `${name} becomes a version with long-term support (LTS) on ${ltsFrom}.`;
  return hasLts && `${name} is not a version with long-term support (LTS).`;
}

/** @param {Release[]} releases for a list in one sentence */
const listed = (releases) => releases.slice(0, MOST_LISTED).map((release) => {
  const { isOver, day } = release.life ?? {};
  const more = [release.isLts && 'LTS', day ? `end of life ${day}` : isOver && 'past its end of life'].filter(Boolean);
  return `${plainLabel(release)}${more.length > 0 ? ` (${more.join(', ')})` : ''}`;
}).join(', ') + (releases.length > MOST_LISTED ? ` and ${releases.length - MOST_LISTED} more` : '');

/** What the source calls a part of the support, when that says more than the usual name.
 * @param {string} usual @param {string | null} [own] */
const called = (usual, own) => (own && !/^end of/i.test(own) && own.toLowerCase() !== usual ? ` ("${own}")` : '');

/**
 * What is left of the support. The extended one is told as such: who does not pay for it takes "still supported" for
 * his own case. @param {string} name @param {Release} release
 */
function supportOf(name, { life, extended }) {
  if (life?.isOver === false) return `${name} still gets support.`;
  if (extended?.isOver === false) return `After its end of life ${name} only gets the extended support.`;
  return life?.isOver ? `${name} gets no support any more.` : '';
}

/**
 * The one result about a version of a product, with everything in whole sentences. What is not known is left out.
 * @param {object} known
 * @param {string} known.source "endoflife.date"
 * @param {string} known.product as the source writes it
 * @param {string} known.wanted `version` of productAsked
 * @param {Release} [known.release] what findRelease returned
 * @param {Release[]} known.releases all that there are; with none the answer is not understood
 * @param {string | null} [known.activeName] what the source calls the first part of the support
 * @param {string | null} [known.extendedName] what it calls the longer support
 * @param {string | null} [known.changed] the time at which the source last changed its page about the product
 * @param {string} known.url
 */
export function supportResult({
  source, product, wanted, release, releases, activeName, extendedName, changed, url,
}) {
  const [newest] = newestFirst(releases);
  if (!newest) throw new SourceError(`${source} answered without any version of ${product}`);
  const one = release ?? newest;
  const name = nameOf(product, one);
  const { number: asked, texts } = wishesIn(wanted);
  const others = newestFirst(allBegunBy(texts, releases.filter((other) => other !== one)));
  const living = newestFirst(releases.filter(({ life }) => life?.isOver === false));
  const active = `The active support of ${name}${called('active support', activeName)}`;
  const extended = `The extended support of ${name}${called('extended support', extendedName)}`;
  const text = [
    !release && asked && `There is no version ${asked} of ${product} on ${source}.`,
    // What most people ask comes first: the beginning of the text is shown in lists of results.
    endOf(one.life, [
      `${name} reached its end of life`, `${name} reaches its end of life`, `${name} has reached its end of life.`,
      `${name} has not reached its end of life, and ${source} knows no day for it.`,
    ]),
    endOf(one.extended, [`${extended} ended`, `${extended} ends`, `${extended} has ended.`, `${extended} goes on.`]),
    supportOf(name, one),
    endOf(one.active, [`${active} ended`, `${active} ends`, `${active} has ended.`, `${active} goes on.`]),
    one.released && `${name} was released on ${one.released}.`,
    one.codename && `${name} is also called "${one.codename}".`,
    ltsOf(name, one, releases.some(({ isLts, ltsFrom }) => isLts || ltsFrom)),
    endOf(one.sale, [`${name} was discontinued`, `${name} will be discontinued`, `${name} has been discontinued.`, '']),
    one.newest && `The newest release of ${name} is ${one.newest}${
      one.newestDay ? `, published on ${one.newestDay}` : ''}.`,
    others.length > 0 && `Other versions of ${product} that begin like this: ${listed(others)}.`,
    one !== newest && `The newest version of ${product} is ${plainLabel(newest)}${
      newest.released ? `, released on ${newest.released}` : ''}.`,
    living.length > 0 && `Versions of ${product} that have not reached their end of life: ${listed(living)}.`,
  ].filter(Boolean).join(' ');
  return {
    title: `${name}: support and end of life`, id: `${product} ${one.version}`, kind: 'data', url,
    date: changed?.slice(0, 10), text,
  };
}

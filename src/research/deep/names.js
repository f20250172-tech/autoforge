// @ts-check
/**
 * Names for the sources that know one thing by its name, such as the registers of software packages.
 *
 * A search phrase finds nothing there, and a wrong name finds something else that exists: "requests" for Python is not
 * the package of that name on npm. So a name is asked for only when it stands in the question or in what was read, and
 * only in the register where it belongs.
 */
import { hasCode } from './facts.js';
import { lineOf, listIn } from './model.js';
import { toldKey } from './study.js';

/**
 * @typedef {import('./sources.js').SourceTool} SourceTool
 * @typedef {import('./study.js').Study} Study
 *
 * @typedef {{ name: string, version: string, place: string }} Package `version`: '' when none is asked for; `place`:
 *   the register, such as "npm"
 * @typedef {{ place: string, holds: string, source: SourceTool }} Register that can be asked; `holds`: in a few words
 *
 * @typedef {object} Known what is known about a register
 * @property {string} place
 * @property {string} holds
 * @property {string} host
 * @property {RegExp} language a text with this word is about packages of this register
 * @property {RegExp[]} shows where the name of one of its packages stands on a page
 */

const NPM_NAME = String.raw`((?:(?:@|%40)[\w.~-]+(?:\/|%2f))?\w[\w.~-]*)`;
const PYPI_NAME = String.raw`(\w[\w.-]*)`;
/** "pip install --upgrade tidy": the options stand before the name. */
const OPTIONS = String.raw`(?:\s+-[\w-]+)*\s+`;

/** @type {Known[]} */
const KNOWN = [
  {
    place: 'npm', holds: 'JavaScript and Node.js', host: 'registry.npmjs.org',
    language: /(?<![\p{L}\p{N}])(?:npm|node(?:\.?js)?|javascript|typescript|deno|bun)(?![\p{L}\p{N}])/iu,
    shows: [
      new RegExp(String.raw`npmjs\.com\/package\/${NPM_NAME}`, 'gi'),
      new RegExp(String.raw`\b(?:npm (?:install|i|add)|(?:yarn|pnpm|bun) add)${OPTIONS}${NPM_NAME}`, 'gi'),
    ],
  },
  {
    place: 'PyPI', holds: 'Python', host: 'pypi.org',
    language: /(?<![\p{L}\p{N}])(?:pypi|pip3?|python3?|django|jupyter)(?![\p{L}\p{N}])/iu,
    shows: [
      new RegExp(String.raw`pypi\.org\/project\/${PYPI_NAME}`, 'gi'),
      new RegExp(String.raw`\b(?:pip3? install|(?:uv|poetry) add)${OPTIONS}${PYPI_NAME}`, 'gi'),
    ],
  },
];
/** Lists that hold no packages: no language decides that something belongs there. */
const OTHER_LISTS = {
  'endoflife.date': 'languages, databases, systems, frameworks and devices, and until when their versions get support',
};
/** "pip install -r requirements.txt" names a file. */
const IS_FILE = /\.(?:txt|toml|whl|tgz|gz|zip|git|json)$/i;

/** @param {SourceTool[]} sources @returns {Register[]} one for each place */
export function registersIn(sources) {
  const registers = sources.filter(({ role, asks }) => role === 'research.search' && asks === 'name')
    .map((source) => {
      const known = KNOWN.find(({ host }) => source.hosts.includes(host));
      const place = known?.place ?? source.hosts[0] ?? source.title;
      const holds = known?.holds ?? OTHER_LISTS[/** @type {keyof typeof OTHER_LISTS} */ (place)] ?? '';
      return { source, place, holds };
    });
  return registers.filter(({ place }, i) => registers.findIndex((other) => other.place === place) === i);
}

/* ───────────── what the plan names ───────────── */

/**
 * The packages of a plan that can be asked for.
 * @param {unknown} answer of the model
 * @param {{ registers: Register[], known: string }} context `known`: the question and what was read
 * @returns {Package[]}
 */
export function packagesOf(answer, { registers, known }) {
  /** @type {Package[]} */
  const packages = [];
  for (const item of listIn(answer, 'packages') ?? []) {
    const place = placeFor(lineOf(item.place), registers, known);
    // A package has no space in its name, a product can: "Windows Server".
    const name = lineOf(item.name).replace(place && place in OTHER_LISTS ? /["'`]/g : /["'`\s]/g, '').trim();
    if (place && /\p{L}/u.test(name) && hasCode(name, known)) {
      packages.push({ name, version: versionOf(name, lineOf(item.version), known), place });
    }
  }
  return withoutDoubles(packages);
}

/** The registers of packages for the languages that a text speaks of. @param {string} text */
export const placesIn = (text) => KNOWN.filter(({ language }) => language.test(text)).map(({ place }) => place);

/**
 * The model says where a package is published. When the question speaks of one language only, that decides.
 * @param {string} said
 * @param {Register[]} registers
 * @param {string} known
 * @returns {string | undefined} undefined when it is not known, or when nobody can be asked there
 */
export function placeFor(said, registers, known) {
  const spoken = placesIn(known);
  const place = spoken.length === 1 && KNOWN.some((one) => isSame(one.place, said)) ? spoken[0] : said;
  return registers.find((register) => isSame(register.place, place))?.place;
}

/** @param {string} a @param {string} b */
export const isSame = (a, b) => a.toLowerCase() === b.toLowerCase();

/**
 * Whether two names are one package of a register. "xlsx" and "node-xlsx" are two; "Scikit_Learn" is "scikit-learn".
 * @param {string} a
 * @param {string} b
 */
export const isSamePackage = (a, b) => isSame(a.replace(/[-_.]+/g, '-'), b.replace(/[-_.]+/g, '-'));

/**
 * The version that was asked for. A model likes to write "5.0.0" for "5", so what stands behind the name counts too.
 * @param {string} name
 * @param {string} said
 * @param {string} known
 */
function versionOf(name, said, known) {
  const version = said.replace(/^[^\d]+/, '');
  if (version !== '' && (hasCode(version, known) || hasCode(`v${version}`, known))) return version;
  if (version === '') return '';
  const parts = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const behind = new RegExp(`(?<![\\p{L}\\p{N}])${parts.join('[^\\p{L}\\p{N}]?')}(?:\\.?js)?[\\s@=^~]+(?:version\\s+)?`
    + 'v?(\\d+(?:\\.\\d+)*)(?![\\p{L}\\p{N}])', 'iu');
  return behind.exec(known)?.[1] ?? '';
}

/**
 * Each question once. Who asks for a version of a package gets the newest one told as well.
 * @param {Package[]} packages
 */
const withoutDoubles = (packages) => packages.filter(({ name, version, place }, i) =>
  !packages.some((other, at) => at !== i && isSame(other.name, name) && other.place === place
    && (other.version === version ? at < i : version === '')));

/* ───────────── what the pages name ───────────── */

/**
 * Packages that the pages speak of, for a later round: their register stands in an address or in the line that installs
 * them, and the name in the question or in a statement that was found.
 * @param {Study} study
 * @param {Register[]} registers
 * @returns {Package[]} those first that the most statements speak of
 */
function packagesRead({ brief, documents, candidates, claims }, registers) {
  const texts = [...[...candidates.values()].map(({ url }) => url), ...documents.map(({ text }) => text)].join('\n');
  const said = claims.filter(({ support }) => support !== 'no').map(({ quote }) => quote);
  /** @param {string} name */
  const weightOf = (name) => (hasCode(name, brief.question) ? 1_000 : 0)
    + said.filter((quote) => hasCode(name, quote)).length;
  return registers.flatMap(({ place }) => (KNOWN.find((one) => one.place === place)?.shows ?? [])
    .flatMap((pattern) => [...texts.matchAll(pattern)])
    .map(([, written]) => ({ name: decoded(written).replace(/[.~-]+$/, ''), version: '', place })))
    .filter(({ name }) => !IS_FILE.test(name))
    .map((one) => ({ one, weight: weightOf(one.name) })).filter(({ weight }) => weight > 0)
    .sort((a, b) => b.weight - a.weight).map(({ one }) => one);
}

/** @param {string} name as it stands in an address */
const decoded = (name) => name.replace(/%40/g, '@').replace(/%2f/gi, '/');

/* ───────────── whose entry it is ───────────── */

/** What only the register of a package knows. The day of the last change is not that of a version. */
const OF_REGISTER = /version|releas|publish|publication|newest|latest|veröffentlich|neueste/i;
/** What only the project knows. */
const OF_CODE = /change|commit|änderung/i;
/** What an entry says about its own thing and about no other. */
const OWN_FACT = /licen[cs]|lizenz|maintain|\bstars?\b/i;
const OF_OTHERS = /alternativ|similar|instead|\bother|\bmost\b|\blike\b|\bcompar|ähnlich|andere/i;
const REPOSITORY = /https:\/\/(?:www\.)?(?:github|gitlab)\.com\/([\w.-]+\/[\w.-]*\w)/i;

/**
 * Whether an entry of a register or of a site for code can say nothing about an open point, because that is about
 * another thing. A search for a name also finds what is only called like it: the licence of "commander-parser" would
 * be a second source for that of "commander", and that of a copy which somebody changed would be a disagreement.
 * @param {{ kind: string, title: string }} entry
 * @param {string} ask an open point
 * @param {{ packages: Package[], homes?: Map<string, string> }} known `homes`: see homesOf
 */
export function saysNothing({ kind, title }, ask, { packages, homes }) {
  if (kind !== 'repository' && kind !== 'package') return false;
  const named = packages.filter(({ name }) => hasCode(name, ask));
  if (named.length === 0 || OF_OTHERS.test(ask)) return false;
  // Without an entry in the register the repository is the only one who may know it.
  if (kind === 'repository' && OF_REGISTER.test(ask) && named.every(({ name }) => homes?.has(name))) return true;
  if (!OF_REGISTER.test(ask) && !OWN_FACT.test(ask)) return false;
  const own = titleName({ kind, title });
  if (kind === 'package') return !named.some(({ name }) => isSamePackage(name, own));
  return !named.some(({ name }) => {
    const home = homes?.get(name);
    return home ? isSame(home, own) : bareName(name) === bareName(own);
  });
}

/** "Which npm packages …", "Welche Python-Pakete …": what has no entry in that register is not meant. */
const PACKAGES = /(?<!\p{L})(?:packages?|crates?|gems?|pakete?n?)(?!\p{L})/iu;

/** @param {string} question @returns {string} the register whose packages are asked for; '' for things of any kind */
export function packagesAskedFor(question) {
  const places = placesIn(question);
  return places.length === 1 && PACKAGES.test(question) ? places[0] : '';
}

/** Whether only the register of a package knows this about it, such as the day on which it was published. */
export const isOfRegister = (/** @type {string} */ ask) =>
  OF_REGISTER.test(ask) && !OF_CODE.test(ask) && !OWN_FACT.test(ask);

/**
 * Whether a fact about a thing of a list is left to its register, because this is the entry of its repository: the day
 * of the last change is not the day on which it was published. A project may know it when no register has it, but only
 * when its entry speaks of a version at all, and not just in the words of its maker.
 * @param {{ kind: string, title: string, text?: string }} entry
 * @param {string} ask the fact
 * @param {Map<string, string>} homes see homesOf
 */
export const isForRegister = ({ kind, title, text = '' }, ask, homes) => kind === 'repository' && isOfRegister(ask)
  && ([...homes.values()].includes(titleName({ kind, title }).toLowerCase())
    || (text !== '' && !OF_REGISTER.test(text.replace(/"[^"]*"/g, ' '))));

/** Where the code of a package lies: "owner/name". @param {string} text of its entry @returns {string} '' without */
export const homeIn = (text) => (REPOSITORY.exec(text)?.[1].replace(/\.git$/i, '') ?? '').toLowerCase();

/**
 * Where the code of the packages lies, as far as their registers said it.
 * @param {Study} study
 * @returns {Map<string, string>} name of a package that a register has → "owner/repository", '' when it does not say
 */
export function homesOf({ candidates, packages, leads = [] }) {
  const entries = [...candidates.values()].filter(({ kind }) => kind === 'package')
    .map(({ title, text = '' }) => ({ own: titleName({ kind: 'package', title }), home: homeIn(text) }));
  // As the question or the model writes the name, and an entry that nobody named as the register writes it.
  const names = [...packages, ...leads].map(({ name }) => name);
  const others = entries.map(({ own }) => own).filter((own) => !names.some((name) => isSamePackage(name, own)));
  return new Map([...names, ...others].flatMap((name) => {
    const entry = entries.find(({ own }) => isSamePackage(own, name));
    return entry ? [/** @type {[string, string]} */ ([name, entry.home])] : [];
  }));
}

/** "tj/commander.js", "node-commander" and "commander" are one name. @param {string} name */
export const bareName = (name) => (name.split('/').pop() ?? '').toLowerCase()
  .replace(/^(?:node|python|py)[-_]|[-_.](?:js|py|python|node|rs)$/g, '').replace(/[-_.]/g, '');

/** The name in the title of such an entry. @param {{ kind: string, title: string }} page */
const titleName = ({ kind, title }) =>
  (kind === 'package' || kind === 'repository' ? title.split(/\s/)[0].replace(/[:,;]+$/, '') : '');

/**
 * What an entry of a register or of a site for code is about.
 * @param {{ kind: string, title: string, about?: string }} page
 * @returns {string} '' for a page that can be about anything
 */
export const ownNameOf = ({ kind, title, about = '' }) => about || titleName({ kind, title });

/**
 * Whether a name is that of what such an entry is about. A project can be called "worker" where its code lies and
 * "graphile-worker" in the register.
 * @param {string} name
 * @param {{ kind: string, title: string, about?: string }} page
 */
export const isNameOf = (name, page) => name !== ''
  && [ownNameOf(page), titleName(page)].some((own) => own !== '' && bareName(own) === bareName(name));

/**
 * The package whose register calls a repository the home of its code.
 * @param {{ kind: string, title: string }} page
 * @param {Map<string, string>} homes see homesOf
 * @returns {string} '' when there is none, when the names are the same, and when several packages live there
 */
export function packageOf({ kind, title }, homes) {
  if (kind !== 'repository') return '';
  const own = titleName({ kind, title });
  const names = [...homes].filter(([, home]) => isSame(home, own)).map(([name]) => name);
  return names.length === 1 && bareName(names[0]) !== bareName(own) ? names[0] : '';
}

/* ───────────── who decides ───────────── */

/** What is so because the register says so. */
const SET_BY_REGISTER = /version|releas|publish|publication|newest|latest|licen[cs]|lizenz|veröffentlich|erschien/i;
/** And what the project itself decides, or its site counts. */
const SET_BY_PROJECT =
  /licen[cs]|lizenz|last chang|code chang|commit|archiv|\bstars?\b|main language|zuletzt geändert/i;
/** What somebody has to judge or explain has no such place. */
const TO_JUDGE = new RegExp(String.raw`\b(?:why|how|warum|wie)\b|what (?:is |has )?(?:new|chang)|differen|breaking|`
  + String.raw`compat|feature|\bbugs?\b|secur|vulnerab|unterschied|neuerung`, 'i');

/**
 * Whether a page is the place that decides what is asked, so that a second source would only repeat it: the register
 * for the version, the day of publication and the licence of its package, the project for its own licence.
 * @param {{ kind: string, title: string, class: string, url: string }} page
 * @param {string} ask the open point
 * @param {string} about names the things that the point is about: the question and the point, or a row of a list
 * @returns {'register' | 'project' | ''}
 */
export function decides({ kind, title, class: sort, url }, ask, about) {
  if (OF_OTHERS.test(ask) || TO_JUDGE.test(ask)) return '';
  const own = ownNameOf({ kind, title });
  if (kind === 'package') return SET_BY_REGISTER.test(ask) && isNamed(own, about) ? 'register' : '';
  if (kind === 'repository') return SET_BY_PROJECT.test(ask) && isNamed(own, about) ? 'project' : '';
  if (sort !== 'maker' || !SET_BY_REGISTER.test(ask) || !URL.canParse(url)) return '';
  // The site of a project has its name in the host, a site for code in the path.
  const { hostname, pathname } = new URL(url);
  const parts = [...hostname.split('.').slice(0, -1), ...pathname.split('/')];
  const isOwn = parts.some((part) => part.length > 2
    && !/^(?:www|docs?|github|gitlab|codeberg|blob|releases?|main)$/i.test(part) && isNamed(part, about));
  return isOwn ? 'project' : '';
}

/** @param {string} name @param {string} text */
const isNamed = (name, text) => name !== '' && (hasCode(name, text) || hasCode(bareName(name), text));

/* ───────────── what is asked ───────────── */

/** So many names are looked up in a run. The entry of each one is read, and that costs a call. */
const MOST_NAMES = { small: 2, medium: 4, large: 6 };

/**
 * The packages that the plan or the pages name and that no register was asked for in this run.
 * @param {Study} study
 * @returns {Array<{ source: SourceTool, place: string, question: string }>}
 */
export function namesToAsk(study) {
  const registers = registersIn(study.sources);
  if (registers.length === 0) return [];
  const told = [...study.told.keys()].filter((key) => registers.some(({ source }) => key.startsWith(`${source.id} `)));
  return withoutDoubles([...study.packages, ...packagesRead(study, registers)]).flatMap(({ name, version, place }) => {
    const source = registers.find((register) => register.place === place)?.source;
    if (!source) return [];
    const question = version ? `${name} ${version}` : name;
    const key = toldKey(source, question);
    // Who was told about one version was told about the newest as well.
    const isKnown = told.some((other) => other === key || (version === '' && other.startsWith(`${key} `)));
    return isKnown ? [] : [{ source, place, question }];
  }).slice(0, Math.max(0, MOST_NAMES[study.desk.budget.size] - told.length));
}

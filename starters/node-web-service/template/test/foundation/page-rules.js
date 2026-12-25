// @ts-check
/**
 * What makes a page of the project stay empty in a browser although every test of the server passes: things that the
 * security policy in lib/security.js blocks, and files or addresses that do not exist. Only what is certain is
 * reported: what cannot be judged from the files is left alone. `project-pages.test.js` applies this to public/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { FOUNDATION_SCRIPT, HOLE, readScript, readUses, shown } from './page-scripts.js';

/** @typedef {import('./page-scripts.js').Call} Call */
/** @typedef {{ method: string, pattern: string }} RouteInfo */
/** @typedef {{ name: string, attributes: Map<string, string>, content: string, line: number }} Tag */
/** @typedef {{ where: string, address: string, page: string }} Reference `page`: address of the page that names it */

const HANDLERS = new RegExp(`^on(?:${[
  'abort', 'animation\\w+', 'auxclick', 'before\\w+', 'blur', 'cancel', 'canplay\\w*', 'change', 'click', 'close',
  'contextmenu', 'copy', 'cut', 'dblclick', 'drag\\w*', 'drop', 'durationchange', 'emptied', 'ended', 'error',
  'focus\\w*', 'formdata', 'hashchange', 'input', 'invalid', 'key\\w+', 'load\\w*', 'message', 'mouse\\w+', 'offline',
  'online', 'page\\w+', 'paste', 'pause', 'play\\w*', 'pointer\\w+', 'popstate', 'progress', 'ratechange', 'reset',
  'resize', 'scroll\\w*', 'search', 'seek\\w+', 'select\\w*', 'stalled', 'storage', 'submit', 'suspend', 'timeupdate',
  'toggle', 'touch\\w+', 'transition\\w+', 'unload', 'volumechange', 'waiting', 'wheel',
].join('|')})$`);

/** Attributes whose address the browser loads by itself, by element; the security policy allows only this site. */
const LOADED = new Map([
  ['script', ['src']], ['img', ['src', 'srcset']], ['source', ['src', 'srcset']], ['video', ['src', 'poster']],
  ['audio', ['src']], ['track', ['src']], ['iframe', ['src']], ['embed', ['src']], ['object', ['data']],
  ['input', ['src']], ['image', ['href', 'xlink:href']], ['form', ['action']],
]);
/** Of `<link>` only these are loaded; `canonical`, for example, only tells something. */
const LOADED_LINKS = /(?:^|\s)(?:stylesheet|icon|apple-touch-icon|manifest|preload|modulepreload)(?:\s|$)/i;

/** @param {string} text value of an attribute */
const decode = (text) => text.replace(/&(?:amp|#38|#x26);/gi, '&').replace(/&(?:quot|#34|#x22);/gi, '"')
  .replace(/&(?:apos|#39|#x27);/gi, "'").replace(/&(?:#47|#x2f|sol);/gi, '/').replace(/&(?:#58|#x3a|colon);/gi, ':');

/** @param {string} html @returns {Tag[]} opening tags; the text inside of scripts and the like is no HTML */
export function readTags(html) {
  /** @type {Tag[]} */
  const tags = [];
  const next = /<!--[\s\S]*?(?:-->|$)|<([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
  let line = 1;
  let counted = 0;
  for (let found = next.exec(html); found; found = next.exec(html)) {
    if (found[1] === undefined) continue;
    line += html.slice(counted, found.index).split('\n').length - 1;
    counted = found.index;
    const name = found[1].toLowerCase();
    /** @type {Map<string, string>} */
    const attributes = new Map();
    for (const [, key, a, b, c] of found[2].matchAll(
      /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
    )) {
      if (!attributes.has(key.toLowerCase())) attributes.set(key.toLowerCase(), decode(a ?? b ?? c ?? '').trim());
    }
    let content = '';
    if (/^(?:script|style|textarea|title)$/.test(name)) {
      const end = new RegExp(`</${name}[\\s/>]`, 'gi');
      end.lastIndex = next.lastIndex;
      const stop = end.exec(html)?.index ?? html.length;
      content = html.slice(next.lastIndex, stop);
      next.lastIndex = stop;
    }
    tags.push({ name, attributes, content, line });
  }
  return tags;
}

/** @param {string} dir @returns {string[]} files as addresses without the first slash */
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }) : [])
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();

/** Any address that is not this one belongs to another website. */
const HERE = 'http://this-site.invalid';

/** @param {string} address @param {string} page @returns {URL | null} */
const resolve = (address, page) => {
  const base = new URL(page, HERE);
  return URL.canParse(address, base.href) ? new URL(address, base) : null;
};

/** What to do instead of loading something from another website. @type {Record<string, string>} */
const INSTEAD = {
  form: 'Send the form to a route of this site.',
  iframe: 'Show a link <a href="…"> to that website instead.',
};

/** @param {string} pathname @returns {string} */
const decodePath = (pathname) => {
  try {
    return decodeURIComponent(pathname).slice(1);
  } catch {
    return pathname.slice(1);
  }
};

/**
 * @param {{ source: string, address: string, where: (line: number) => string, files: string[] }} script `address`: from
 *   which its imports are found @returns {string[]} problems
 */
function checkScript({ source, address, where, files }) {
  /** @type {string[]} */
  const problems = [];
  const { code, texts } = readScript(source);
  const at = (/** @type {number} */ index) => where(code.slice(0, index).split('\n').length);
  for (const { 0: word, index } of code.matchAll(
    /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b|\bdocument\s*\.\s*write(?:ln)?\b/g)) {
    problems.push(`${at(index)}: ${word.replace(/\s/g, '')} is blocked, because it can run what a stranger typed. `
      + 'Build elements with el() from ./lib/api.js, show a text with textContent, empty an element with '
      + 'replaceChildren().');
  }
  // An address that is put together while the script runs, import('./' + name), cannot be judged.
  for (const { 1: fixed, 2: late, index } of code.matchAll(
    /(?<![.\w$])(?:(?:from|import)\s*"(\d+)"|import\s*\(\s*"(\d+)"\s*[),])/g)) {
    const name = texts[Number(fixed ?? late)];
    const url = /^(?:\.{0,2}\/|https?:)/.test(name) ? resolve(name, address) : null;
    if (!url || url.origin !== HERE) {
      problems.push(`${at(index)}: the import of '${name}' is blocked or not found, and then nothing of this script `
        + 'runs. A page can import only files in public/, for example \'./lib/api.js\'.');
    } else if (!files.includes(decodePath(url.pathname))) {
      problems.push(`${at(index)}: the import of '${name}' fails, because there is no file public${url.pathname}, and `
        + 'then nothing of this script runs. Correct the path or write that file.');
    }
  }
  return problems;
}

/**
 * Whether an address can be the one of a route or file. A HOLE that is a whole part between two slashes stands for one
 * part, a HOLE at the end for any rest. @param {string} asked @param {string} pattern
 */
function canBe(asked, pattern) {
  const anyRest = asked.endsWith(HOLE);
  const parts = (anyRest ? asked.slice(0, -1) : asked).split('/');
  const wanted = pattern.split('/');
  return (anyRest ? wanted.length >= parts.length : wanted.length === parts.length) && parts.every((part, i) => (
    part === HOLE || /:[A-Za-z_]/.test(wanted[i]) || part === wanted[i]
      || (anyRest && i === parts.length - 1 && wanted[i].startsWith(part))));
}

/**
 * Calls of scripts that no route of the service answers. An address with a part that is worked out while the script
 * runs is judged only when that part stands between two slashes or at the end: nobody can say which file
 * `/texts/${language}.json` is.
 * @param {Call[]} calls @param {RouteInfo[]} routes @param {string[]} files the files in public/
 * @returns {string[]} problems
 */
export function findUnknownCalls(calls, routes, files) {
  // The page of a folder is found at the address of the folder, with and without the slash.
  const site = files.flatMap((file) => [`/${file}`,
    ...(/(?:^|\/)index\.html$/.test(file) ? [`/${file.slice(0, -10)}`, `/${file.slice(0, -11)}`] : [])]);
  /** @type {string[]} */
  const problems = [];
  for (const { where, method: said, path: asked } of calls) {
    const pathname = asked.split(/[?#]/)[0];
    const method = said === 'HEAD' ? 'GET' : said;
    if (pathname.replace(/\0$/, '').split('/').some((part) => part !== HOLE && part.includes(HOLE))) continue;
    if (site.some((file) => canBe(`/${decodePath(pathname)}`, file))) continue;
    const here = routes.filter((route) => canBe(pathname, route.pattern));
    const name = `${method ?? 'the request to'} ${shown(pathname)}`;
    // Every route, also one under an unexpected address: the one that is meant is often there under another name.
    const others = [...new Set(routes.filter((route) => route.pattern !== '/healthz')
      .map((route) => `${route.method} ${route.pattern}`))].sort();
    if (here.length === 0) {
      problems.push(`${where}: ${name} is no route of this service, so the page only gets an error. The service has: `
        + `${others.slice(0, 40).join(', ') || '(no route yet)'}${others.length > 40 ? ` and ${others.length - 40} more` : ''}. `
        + 'Use the address of the route that is meant, or add the route in src/.');
    } else if (method !== null && !here.some((route) => route.method === method)) {
      const methods = [...new Set(here.map((route) => route.method))].join(', ');
      problems.push(`${where}: ${name}: this address exists only for ${methods}, `
        + 'so the page only gets an error. Use that method here, or add the route in src/.');
    }
  }
  return problems;
}

/** `import` and `export` as statements; `import()` works in every script. */
const MODULE_ONLY = /(?:^|[;}\n])\s*(?:import\s*["\w{*]|export\s*[\w{*])/;

/**
 * What a style sheet loads from other websites.
 * @param {string} css @param {(line: number) => string} where @returns {string[]} problems
 */
function checkStyles(css, where) {
  /** @type {string[]} */
  const problems = [];
  // Read over first: comments and other texts, and @namespace, whose address is only a name.
  for (const { 0: all, 1: inUrl, 2: imported, index } of css.matchAll(new RegExp([
    /\/\*[\s\S]*?(?:\*\/|$)/, /@namespace[^;]*/, /url\(\s*("[^"]*"|'[^']*'|[^"'\s)]*)\s*\)/,
    /@import\s*("[^"]*"|'[^']*')/, /"(?:[^"\\]|\\[\s\S])*"/, /'(?:[^'\\]|\\[\s\S])*'/,
  ].map((part) => part.source).join('|'), 'gi'))) {
    const address = (inUrl ?? imported ?? '').replace(/^["']|["']$/g, '').trim();
    if (!/^(?:https?:)?\/\//i.test(address)) continue;
    const at = where(css.slice(0, index).split('\n').length);
    problems.push(`${at}: ${/^@import/i.test(all) ? '@import' : 'url()'} of '${address}' is blocked,`
      + ' because it names another website. Put the file into public/ and name it with an address like '
      + '/picture.png, or leave it out; for a font use one that every computer has, such as system-ui.');
  }
  return problems;
}

/**
 * What the code of the service says about pages that a route makes: they can load the same scripts as the files in
 * public/, and a route can put elements into such a file before it sends it.
 * @param {string} sourceDir
 * @returns {{ ids: string[], open: boolean, scripts: string[] }} `open`: ids or scripts are worked out while it runs;
 *   `scripts`: names of the files, without their folders
 */
function readServer(sourceDir) {
  /** @type {{ ids: string[], open: boolean, scripts: string[] }} */
  const found = { ids: [], open: false, scripts: [] };
  for (const name of filesIn(sourceDir).filter((file) => /\.(?:[mc]?js|html?|ejs|hbs|njk|mustache|tpl)$/i.test(file))) {
    const text = fs.readFileSync(path.join(sourceDir, name), 'utf8');
    for (const [, id] of text.matchAll(/\bid\s*=\s*\\?["']?([\w-]+)/gi)) found.ids.push(id);
    // id="${…}", id="' + …, id="{{…}}", id="<%…%>"
    if (/\bid=\\?["']?\s*[\w-]*(?:["'`]\s*\+|\$\{|\{\{|<%)/i.test(text)) found.open = true;
    for (const [tag] of text.matchAll(/<script\b[^>]*/gi)) {
      const src = /\bsrc\s*=\s*\\?["']?([^"'\\\s>]+)/i.exec(tag)?.[1] ?? '';
      if (/^[\w./-]+(?:\?[\w.=-]*)?$/.test(src)) found.scripts.push(src.replace(/\?.*$/, '').replace(/^.*\//, ''));
      else found.open = true;
    }
  }
  return found;
}

/**
 * @param {string} publicDir
 * @param {string} [sourceDir] src/ of the project, whose routes may make pages as well
 * @returns {{ problems: string[], references: Reference[], calls: Call[], files: string[] }} `references`: addresses
 *   of this site that the pages name. Whether they exist is known when the service runs, because a route can answer
 *   them as well. `calls`: what the scripts ask the service, for `findUnknownCalls`
 */
export function checkPages(publicDir, sourceDir = '') {
  /** @type {string[]} */
  const problems = [];
  /** @type {Reference[]} */
  const references = [];
  /** @type {Call[]} */
  const calls = [];
  /** Per page: the ids of its elements and the scripts it loads. @type {Map<string, { ids: Set<string>, scripts: string[] }>} */
  const pages = new Map();
  const files = filesIn(publicDir);
  const read = (/** @type {string} */ name) => fs.readFileSync(path.join(publicDir, name), 'utf8');

  for (const name of files.filter((file) => /\.html$/i.test(file))) {
    const own = name.replace(/^(?:.*\/)?/, '').replace(/\.html$/i, '');
    const other = own === 'index' ? 'main' : own;
    const tags = readTags(read(name));
    const base = tags.find((tag) => tag.name === 'base')?.attributes.get('href') ?? '';
    const page = resolve(base, `/${name}`)?.pathname ?? `/${name}`;
    const seen = { ids: new Set(tags.flatMap((tag) => tag.attributes.get('id') ?? [])), scripts: /** @type {string[]} */ ([]) };
    pages.set(name, seen);
    for (const { name: tag, attributes, content, line } of tags) {
      const where = `public/${name}:${line}`;
      if (tag === 'script' && attributes.get('src')) {
        const url = resolve(attributes.get('src') ?? '', page);
        if (url?.origin === HERE) seen.scripts.push(decodePath(url.pathname));
      }
      const type = (attributes.get('type') ?? '').toLowerCase();
      // Data for the page or for search engines is not run, so it is not blocked.
      const isScript = tag === 'script' && (/^(?:|module|importmap|speculationrules)$/.test(type)
        || /^(?:text|application)\/(?:x-)?(?:java|ecma)script/.test(type));
      const src = attributes.get('src') ?? '';
      if (isScript && (content.trim() !== '' || src === '')) {
        problems.push(`${where}: the code inside this <script> is blocked and never runs. Move it to a file such as `
          + `public/${other}.js and write <script type="module" src="/${other}.js"></script>.`);
        problems.push(...checkScript({
          source: content, address: page, files, where: (more) => `public/${name}:${line + more - 1}`,
        }));
      }
      if (isScript && src !== '' && type !== 'module') {
        const url = resolve(src, page);
        const file = url?.origin === HERE ? decodePath(url.pathname) : '';
        if (files.includes(file) && MODULE_ONLY.test(readScript(read(file)).code)) {
          problems.push(`${where}: ${src} uses import or export, so it runs only as a module. Write `
            + `<script type="module" src="${src}"></script>.`);
        }
      }
      if (tag === 'style') {
        problems.push(`${where}: the styles inside this <style> are blocked. Move them to public/style.css and write `
          + '<link rel="stylesheet" href="/style.css">.');
      }
      for (const [key, value] of attributes) {
        if (key === 'style') {
          problems.push(`${where}: the attribute style="…" is blocked. Give the element a class and write the style in `
            + 'public/style.css.');
        } else if (HANDLERS.test(key)) {
          problems.push(`${where}: the attribute ${key}="…" is blocked and never runs. In the script of the page use `
            + `addEventListener('${key.slice(2)}', …).`);
        } else if (/^(?:href|src|action|formaction)$/.test(key) && /^javascript:/i.test(value)) {
          problems.push(`${where}: an address that begins with "javascript:" is blocked. In the script of the page use `
            + "addEventListener('click', …) on a button.");
        }
      }

      const isLoadedLink = tag === 'link' && LOADED_LINKS.test(attributes.get('rel') ?? '');
      const loaded = isLoadedLink ? ['href'] : LOADED.get(tag) ?? [];
      const followed = tag === 'a' || tag === 'area' ? ['href'] : [];
      for (const key of [...loaded, ...followed]) {
        const value = attributes.get(key) ?? '';
        const addresses = key === 'srcset' ? value.split(/,\s+/).map((part) => part.trim().split(/\s+/)[0]) : [value];
        for (const address of addresses) {
          const url = address === '' || address.startsWith('#') ? null : resolve(address, page);
          if (!url || !/^https?:$/.test(url.protocol)) continue;
          if (url.origin === HERE) references.push({ where, address, page });
          else if (loaded.includes(key)) {
            problems.push(`${where}: <${tag} ${key}="${address}"> is blocked, because it names another website. `
              + (INSTEAD[tag] ?? 'Put the file into public/ and name it with an address like /picture.png.'));
          }
        }
      }
    }
  }

  for (const name of files.filter((file) => /\.css$/i.test(file))) {
    problems.push(...checkStyles(read(name), (line) => `public/${name}:${line}`));
  }

  /** @type {Map<string, ReturnType<typeof readUses>>} */
  const uses = new Map();
  for (const name of files.filter((file) => /\.m?js$/i.test(file) && file !== FOUNDATION_SCRIPT)) {
    const where = (/** @type {number} */ line) => `public/${name}:${line}`;
    problems.push(...checkScript({ source: read(name), address: `/${name}`, files, where }));
    const used = readUses(read(name), where);
    uses.set(name, used);
    calls.push(...used.calls);
    problems.push(...used.problems);
  }

  // An element that a script looks up by its id must be in a page that runs the script, or be built by a script. This
  // is judged only when every id is known: no script of these pages makes one that is worked out while it runs, and
  // the script runs in files of public/ alone.
  const server = sourceDir === '' ? { ids: [], open: false, scripts: [] } : readServer(sourceDir);
  const made = new Set([...server.ids, ...[...uses.values()].flatMap((used) => used.made)]);
  /** The scripts a page runs: those it loads and all that they import. @param {string[]} first */
  const reached = (first) => {
    /** @type {Set<string>} */
    const all = new Set();
    const open = [...first];
    for (let name = open.pop(); name !== undefined; name = open.pop()) {
      if (all.has(name) || !uses.has(name)) continue;
      all.add(name);
      for (const address of uses.get(name)?.imports ?? []) {
        const url = resolve(address, `/${name}`);
        if (url?.origin === HERE) open.push(decodePath(url.pathname));
      }
    }
    return all;
  };
  const elsewhere = reached([...uses.keys()].filter((name) => server.scripts.includes(name.replace(/^.*\//, ''))));
  const runs = [...pages].map(([page, { ids, scripts }]) => ({ page, ids, scripts: reached(scripts) }));
  for (const [name, used] of uses) {
    const mine = runs.filter((run) => run.scripts.has(name));
    if (mine.length === 0 || server.open || elsewhere.has(name)) continue; // nothing certain can be said
    const beside = mine.flatMap((run) => [...run.scripts].flatMap((script) => uses.get(script) ?? []));
    if (beside.some((other) => other.open)) continue;
    const marked = beside.some((other) => other.marksFields);
    for (const { where, id } of used.lookups) {
      if (made.has(id) || (marked && id.startsWith('error-')) || mine.some((run) => run.ids.has(id))) continue;
      const known = mine.map((run) => `public/${run.page} has ${[...run.ids].map((one) => `"${one}"`).join(', ') || 'no ids'}`);
      problems.push(`${where}: no element has the id "${id}", so this finds nothing and the script stops or does `
        + `nothing. ${known.join('; ')}. Use the id that is meant, or give the element id="${id}" in the page.`);
    }
  }
  return { problems, references, calls, files };
}

/**
 * @param {Reference[]} references
 * @param {(address: string) => Promise<{ status: number, json: any }>} get asks the running service
 * @returns {Promise<string[]>}
 */
export async function findMissing(references, get) {
  // Only an address without any file and route is answered like this one. A route may have reasons to say 404 itself.
  const nothing = (await get('/no-such-file-and-no-such-route')).json?.error?.message;
  /** @type {Map<string, boolean>} */
  const missing = new Map();
  /** @type {string[]} */
  const problems = [];
  for (const { where, address, page } of references) {
    const url = /** @type {URL} */ (resolve(address, page));
    const target = `${url.pathname}${url.search}`;
    if (!missing.has(target)) {
      const { status, json } = await get(target);
      missing.set(target, status === 404 && json?.error?.message === nothing);
    }
    if (missing.get(target)) {
      problems.push(`${where}: "${address}" leads to nothing: there is no file public${url.pathname} and no route `
        + `'${url.pathname}'. Correct the address, or write the file or route.`);
    }
  }
  return problems;
}

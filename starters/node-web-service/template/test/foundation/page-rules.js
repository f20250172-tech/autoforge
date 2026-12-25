// @ts-check
/**
 * What makes a page of the project stay empty in a browser although every test of the server passes: things that the
 * security policy in lib/security.js blocks, and files or addresses that do not exist. Only what is certain is
 * reported. `project-pages.test.js` applies this to public/.
 */
import fs from 'node:fs';
import path from 'node:path';

/** @typedef {{ name: string, attributes: Map<string, string>, content: string, line: number }} Tag */
/** @typedef {{ where: string, address: string, page: string }} Reference `page`: address of the page that names it */

/** What the foundation brings and tests itself. */
const FOUNDATION_SCRIPT = 'lib/api.js';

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

/** Before a slash that begins a regular expression and does not divide. */
const BEFORE_PATTERN = new RegExp('(?:^|[(,=:[!&|?{};+\\-*%~^<>]'
  + '|\\b(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield))$');

/**
 * A script without comments and patterns, with every text replaced by its number in `texts`. The code inside of `${ }`
 * stays.
 * @param {string} source
 */
export function readScript(source) {
  /** @type {string[]} */
  const texts = [];
  let code = '';
  /** @type {number[]} for each open `${`, how many braces are open inside of it */
  const holes = [];
  const text = (/** @type {string} */ value) => { code += `"${texts.push(value) - 1}"`; };
  /** Read a part of a `…` text up to its end or the next `${`. @param {number} from @returns {number} */
  const template = (from) => {
    let i = from;
    while (i < source.length && source[i] !== '`' && !(source[i] === '$' && source[i + 1] === '{')) {
      i += source[i] === '\\' ? 2 : 1;
    }
    text(source.slice(from, i));
    if (source[i] === '$') {
      holes.push(0);
      code += '+(';
      return i + 2;
    }
    return i + 1;
  };
  const token = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/y;
  const pattern = /\/(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
  for (let i = 0; i < source.length;) {
    token.lastIndex = i;
    pattern.lastIndex = i;
    const char = source[i];
    const part = '/"\''.includes(char) ? token.exec(source)?.[0] : undefined;
    if (part?.startsWith('/')) {
      code += part.replace(/[^\n]+/g, ' ');
      i += part.length;
    } else if (part) {
      text(part.slice(1, -1));
      i += part.length;
    } else if (char === '/' && BEFORE_PATTERN.test(code.trimEnd().slice(-20)) && pattern.test(source)) {
      code += '0';
      i = pattern.lastIndex;
    } else if (char === '`') i = template(i + 1);
    else if (char === '}' && holes.at(-1) === 0) {
      holes.pop();
      code += ')+';
      i = template(i + 1);
    } else {
      if (holes.length > 0 && char === '{') holes[holes.length - 1]++;
      if (holes.length > 0 && char === '}') holes[holes.length - 1]--;
      code += char;
      i++;
    }
  }
  return { code, texts };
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

/** `import` and `export` as statements; `import()` works in every script. */
const MODULE_ONLY = /(?:^|[;}\n])\s*(?:import\s*["\w{*]|export\s*[\w{*])/;

/**
 * @param {string} publicDir
 * @returns {{ problems: string[], references: Reference[] }} `references`: addresses of this site that the pages name.
 *   Whether they exist is known when the service runs, because a route can answer them as well
 */
export function checkPages(publicDir) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Reference[]} */
  const references = [];
  const files = filesIn(publicDir);
  const read = (/** @type {string} */ name) => fs.readFileSync(path.join(publicDir, name), 'utf8');

  for (const name of files.filter((file) => /\.html$/i.test(file))) {
    const own = name.replace(/^(?:.*\/)?/, '').replace(/\.html$/i, '');
    const other = own === 'index' ? 'main' : own;
    const tags = readTags(read(name));
    const base = tags.find((tag) => tag.name === 'base')?.attributes.get('href') ?? '';
    const page = resolve(base, `/${name}`)?.pathname ?? `/${name}`;
    for (const { name: tag, attributes, content, line } of tags) {
      const where = `public/${name}:${line}`;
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

  for (const name of files.filter((file) => /\.m?js$/i.test(file) && file !== FOUNDATION_SCRIPT)) {
    problems.push(...checkScript({
      source: read(name), address: `/${name}`, files, where: (line) => `public/${name}:${line}`,
    }));
  }
  return { problems, references };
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

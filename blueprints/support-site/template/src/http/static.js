// @ts-check
/**
 * Static files from one directory. Only regular files inside that directory are ever served: traversal, encoded
 * traversal, hidden files, links that lead outside and special Windows names all look like "not found".
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { HttpError } from '../util.js';

/** @type {Record<string, string>} */
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
};

/** Windows opens these as devices in every directory, whatever their extension. */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

/** Error codes that mean "there is no such file to serve". */
const NOT_FOUND_CODES = new Set([
  'ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG', 'EINVAL', 'ENXIO', 'ERR_INVALID_ARG_VALUE',
]);

/**
 * Turn the rest of a request path into a file path inside `root`.
 * @param {string} root absolute directory
 * @param {string} urlPath percent-encoded, without the mount prefix; decoded exactly once
 * @returns {string | null} null when the path is not acceptable
 */
export function resolveStaticPath(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const segments = decoded.replace(/^\//, '').split('/');
  for (const [i, segment] of segments.entries()) {
    if (segment === '' && i === segments.length - 1) continue; // trailing slash: directory index
    if (segment === '' || segment.startsWith('.')) return null; // `//`, `.`, `..`, `.env`, `.git`
    // Back-slash and colon separate paths, drives and streams on Windows; it also ignores trailing dots and spaces.
    if (/[\u0000-\u001f\\:*?"<>|]/.test(segment) || /[. ]$/.test(segment) || WINDOWS_DEVICE.test(segment)) return null;
  }
  const base = path.resolve(root);
  const file = path.resolve(base, ...segments);
  return file === base || file.startsWith(base.endsWith(path.sep) ? base : base + path.sep) ? file : null;
}

/**
 * Route handler for a wildcard route: `router.get('/assets/*', staticFiles({ root }))`.
 * Files are revalidated with their ETag on every use; addresses with a `?v=` parameter are cached for a year, so pages
 * should link to `/assets/js/site.js?v=<version>`.
 * @param {{ root: string, index?: string | null, cacheControl?: string }} options
 *   `index`: file served for a directory (null = none, default `index.html`)
 * @returns {import('./router.js').Handler}
 */
export function staticFiles({ root, index = 'index.html', cacheControl = 'no-cache' }) {
  return async (ctx) => {
    const rest = ctx.params['*'] ?? '';
    let file = resolveStaticPath(root, rest);
    if (file !== null && (rest === '' || rest.endsWith('/'))) file = index === null ? null : path.join(file, index);
    if (file === null) throw notFound();

    const opened = await openInside(root, file);
    if (!opened) throw notFound();
    const { handle, stat } = opened;
    try {
      const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      /** @type {Record<string, string | number>} */
      const headers = {
        ETag: etag,
        'Cache-Control': ctx.query.get('v') ? 'public, max-age=31536000, immutable' : cacheControl,
      };
      if (matchesEtag(ctx.req.headers['if-none-match'], etag)) {
        ctx.res.writeHead(304, headers).end();
        return;
      }
      headers['Content-Type'] = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
      headers['Content-Length'] = stat.size;
      ctx.res.writeHead(200, headers);
      if (ctx.method === 'HEAD' || stat.size === 0) {
        ctx.res.end();
        return;
      }
      // `end` keeps the body in step with Content-Length even when the file grows meanwhile.
      const stream = handle.createReadStream({ autoClose: false, start: 0, end: stat.size - 1 });
      await pipeline(stream, ctx.res);
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code;
      // The visitor closed the page during the download.
      if (code !== 'ERR_STREAM_PREMATURE_CLOSE' && code !== 'ECONNRESET' && code !== 'EPIPE') throw err;
    } finally {
      await handle.close();
    }
  };
}

/**
 * @param {string} root @param {string} file
 * @returns {Promise<{ handle: fs.promises.FileHandle, stat: fs.Stats } | null>}
 */
async function openInside(root, file) {
  /** @type {fs.promises.FileHandle | undefined} */
  let handle;
  try {
    // A symbolic link inside the directory may point anywhere; compare real locations.
    const [realRoot, realFile] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(file)]);
    if (!realFile.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep)) return null;
    // Checked before opening: opening a named pipe would wait forever.
    if (!(await fs.promises.stat(realFile)).isFile()) return null;
    handle = await fs.promises.open(realFile, 'r');
    return { handle, stat: await handle.stat() };
  } catch (err) {
    await handle?.close();
    if (NOT_FOUND_CODES.has(/** @type {NodeJS.ErrnoException} */ (err).code ?? '')) return null;
    throw err;
  }
}

/** @param {string | undefined} header @param {string} etag */
function matchesEtag(header, etag) {
  if (!header) return false;
  const bare = etag.replace(/^W\//, '');
  return header.split(',').some((tag) => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === bare);
}

function notFound() {
  return new HttpError(404, 'This file does not exist.');
}

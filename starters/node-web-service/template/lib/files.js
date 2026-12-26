// @ts-check
/**
 * The files in public/. Only regular files inside that folder are served: `..` in every spelling, hidden files, links
 * that lead outside and the special names of Windows all look like "not found".
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

/** @type {Record<string, string>} */
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
};

/** Windows opens these as devices in every folder, whatever their extension. */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

/** What the system calls "there is nothing to serve here". */
const NOT_FOUND = new Set([
  'ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG', 'EINVAL', 'ENXIO', 'ERR_INVALID_ARG_VALUE',
]);

/**
 * @param {string} root absolute folder @param {string} urlPath percent-encoded; decoded exactly once
 * @returns {string | null} a path inside `root`, or null when the address is not acceptable
 */
export function resolvePublicPath(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const segments = decoded.replace(/^\//, '').split('/');
  for (const [i, segment] of segments.entries()) {
    if (segment === '' && i === segments.length - 1) continue; // a slash at the end: the index of a folder
    if (segment === '' || segment.startsWith('.')) return null;
    // On Windows a backslash or colon separates folders, drives and streams, and dots or spaces at the end are ignored.
    if (/[\u0000-\u001f\\:*?"<>|]/.test(segment) || /[. ]$/.test(segment) || WINDOWS_DEVICE.test(segment)) return null;
  }
  const file = path.resolve(root, ...segments);
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

/** @param {unknown} err */
const isMissing = (err) => NOT_FOUND.has(/** @type {NodeJS.ErrnoException} */ (err).code ?? '');

/**
 * @param {string} root absolute folder @param {string} urlPath
 * @returns {Promise<{ file: string, stat: fs.Stats } | { redirect: string } | null>}
 */
export async function findPublicFile(root, urlPath) {
  let file = resolvePublicPath(root, urlPath);
  if (file === null) return null;
  if (urlPath.endsWith('/')) file = path.join(file, 'index.html');
  try {
    // A symbolic link may point anywhere, so real locations are compared.
    const [realRoot, realFile] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(file)]);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    const stat = await fs.promises.stat(realFile);
    if (stat.isFile()) return { file: realFile, stat };
    // `/admin` for `/admin/`: without the slash the relative links of the page would lead elsewhere.
    return stat.isDirectory() && fs.existsSync(path.join(realFile, 'index.html')) ? { redirect: `${urlPath}/` } : null;
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/** @param {string | undefined} header @param {string} etag */
function hasSame(header, etag) {
  const tags = (header ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
  return tags.includes('*') || tags.includes(etag.slice(2));
}

/**
 * The browser asks each time whether its copy is still good; an address with `?v=…` is kept for a year.
 * @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res
 * @param {{ file: string, stat: fs.Stats }} found @param {boolean} versioned
 */
export async function sendFile(req, res, { file, stat }, versioned) {
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  res.setHeader('ETag', etag);
  // A proxy that keeps an answer with a cookie would give one visitor's cookie to others.
  res.setHeader('Cache-Control', res.hasHeader('Set-Cookie') ? 'private, no-cache' : versioned ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (hasSame(req.headers['if-none-match'], etag)) {
    res.writeHead(304).end();
    return;
  }
  const handle = await fs.promises.open(file, 'r');
  try {
    const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size });
    if (req.method === 'HEAD' || stat.size === 0) {
      res.end();
      return;
    }
    // `end` keeps the body in step with Content-Length even when the file grows meanwhile.
    await pipeline(handle.createReadStream({ autoClose: false, start: 0, end: stat.size - 1 }), res);
  } catch (err) {
    // The visitor closed the page during the download.
    const { code } = /** @type {NodeJS.ErrnoException} */ (err);
    if (code !== 'ERR_STREAM_PREMATURE_CLOSE' && code !== 'ECONNRESET' && code !== 'EPIPE') throw err;
  } finally {
    await handle.close();
  }
}

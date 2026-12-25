// @ts-check
/**
 * The dashboard itself: files below `ui/`, and `index.html` for every address the dashboard handles in the browser.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { NotFoundError } from '../core/errors.js';
import { resolveInside } from '../core/fsx.js';
import { send } from './http.js';

/** @typedef {import('node:http').ServerResponse} ServerResponse */

/** @type {Record<string, string>} */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * @param {ServerResponse} res
 * @param {string} uiDir
 * @param {string[]} segments decoded path of a GET request that is neither an API call nor a webhook
 */
export async function serveDashboard(res, uiDir, segments) {
  // A missing asset stays an error: a script that receives HTML fails in a way nobody understands.
  const isAsset = segments[0] === 'ui' && segments.length > 1 && segments[1] !== '';
  const file = isAsset ? resolveInside(uiDir, segments.slice(1).join('/')) : path.join(uiDir, 'index.html');
  const data = await fsp.readFile(file).catch((err) => {
    if (!['ENOENT', 'ENOTDIR', 'EISDIR'].includes(err.code)) throw err;
    throw new NotFoundError(isAsset
      ? `dashboard file ${segments.slice(1).join('/')}`
      : `the dashboard (${file}). AutoForge is not installed completely; download it again`);
  });
  res.setHeader('Cache-Control', 'no-cache'); // an update of AutoForge must show at once
  send(res, 200, TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', data);
}

/** Plain HTML without styles: the dashboard's files need the session that is missing here. */
const SIGN_IN_PAGE = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Sign in - AutoForge</title></head>
<body>
<h1>Please open the sign-in link</h1>
<p>This browser is not signed in to AutoForge.</p>
<p>AutoForge prints a link when it starts. It looks like <code>http://127.0.0.1:4317/?token=...</code>
Open that link in this browser. It works again after every restart.</p>
<p>If you have just done that, <a href="/">continue to the dashboard</a>.</p>
</body>
</html>
`;

/** @param {ServerResponse} res */
export function sendSignInPage(res) {
  send(res, 401, 'text/html; charset=utf-8', SIGN_IN_PAGE);
}

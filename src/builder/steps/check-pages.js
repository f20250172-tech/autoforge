// @ts-check
/** What the checks of a step read from the project's own files in public/. Those of the foundation (public/lib/) are left out. */
import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../../core/fsx.js';

/**
 * @param {string} projectDir
 * @returns {Array<{ path: string, content: string }>} pages and scripts, sorted by their path
 */
export function listPublicFiles(projectDir) {
  const root = resolveInside(projectDir, 'public');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:html|m?js)$/.test(entry.name))
    .map((entry) => path.relative(projectDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((file) => !file.startsWith('public/lib/')).sort()
    .map((file) => ({ path: file, content: fs.readFileSync(resolveInside(projectDir, file), 'utf8') }));
}

/** The file that an address of the site shows. @param {string} address @returns {string} */
export function fileOfAddress(address) {
  const clean = address.replace(/[?#].*$/, '');
  return `public${clean.endsWith('/') ? `${clean}index.html` : clean}`;
}

/** The scripts that a page loads, as files, without those of the foundation. @param {string} html @returns {string[]} */
export function scriptsOf(html) {
  return [...html.replace(/<!--[\s\S]*?-->/g, ' ').matchAll(/<script\b[^>]*?\ssrc\s*=\s*["']?([^"'\s>]+)/gi)]
    .map((match) => fileOfAddress(match[1].replace(/^\.?\/?/, '/'))).filter((file) => !file.startsWith('public/lib/'));
}

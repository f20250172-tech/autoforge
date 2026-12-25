// @ts-check
/** Read-only view of a project's files. File contents are untrusted and only ever shown as text. */
import { path, query } from '../api.js';
import { h, replace } from '../dom.js';
import { formatNumber } from '../format.js';
import { renderMarkdown } from '../markdown.js';
import { href } from '../router.js';
import { icon } from './icons.js';
import { button, errorPanel, skeleton } from './ui.js';

const MAX_LINES = 5_000;

/** @typedef {{ dirs: Map<string, Tree>, files: Array<{ name: string, path: string }> }} Tree */

/** @param {string[]} files project-relative POSIX paths @returns {Tree} */
export function buildTree(files) {
  /** @returns {Tree} */
  const empty = () => ({ dirs: new Map(), files: [] });
  const root = empty();
  for (const file of files) {
    const parts = file.split('/');
    const name = /** @type {string} */ (parts.pop());
    let node = root;
    for (const part of parts) {
      let next = node.dirs.get(part);
      if (!next) node.dirs.set(part, (next = empty()));
      node = next;
    }
    node.files.push({ name, path: file });
  }
  return root;
}

/**
 * @param {import('../context.js').Ctx} ctx @param {string} projectId
 * @returns {{ element: HTMLElement, setFiles: (files: string[]) => void }}
 */
export function fileBrowser(ctx, projectId) {
  let selected = ctx.query.file ?? '';
  let asSource = false;
  /** Only the answer for the file chosen last is shown. */
  let latest = 0;
  const tree = h('nav', { class: 'file-tree', 'aria-label': 'Files of this project' });
  const viewer = h('div', { class: 'file-viewer' }, h('p', { class: 'hint file-hint' }, 'Choose a file to read it here.'));

  /** @param {Tree} node @param {string} prefix @returns {HTMLElement} */
  const draw = (node, prefix) =>
    h('ul', null,
      [...node.dirs].map(([name, child]) => {
        const full = `${prefix}${name}/`;
        return h('li', null, h('details', { dataset: { key: full }, open: selected.startsWith(full) }, h('summary', null, icon('folder'), name), draw(child, full)));
      }),
      node.files.map((f) => h('li', null, h('a', {
        href: href(['projects', projectId], { file: f.path }), dataset: { key: f.path }, 'aria-current': f.path === selected ? 'true' : undefined,
        on: { click: (/** @type {MouseEvent} */ e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          open(f.path);
        } },
      }, icon('file'), h('span', null, f.name)))));

  /** @param {string} file */
  async function open(file) {
    selected = file;
    asSource = false;
    for (const a of tree.querySelectorAll('a')) a.toggleAttribute('aria-current', false);
    [...tree.querySelectorAll('a')].find((a) => a.dataset.key === file)?.setAttribute('aria-current', 'true');
    // The address names the file, but reading another file is not a page change.
    history.replaceState(null, '', href(['projects', projectId], { file }));
    await load(file);
  }

  /** @param {string} file */
  async function load(file) {
    const turn = ++latest;
    replace(viewer, skeleton(8, 'text'));
    try {
      const data = await ctx.api.get(path`/api/projects/${projectId}/file` + query({ path: file }), ctx.signal);
      if (turn === latest) show(data);
    } catch (err) {
      if (turn === latest && !ctx.signal.aborted) replace(viewer, h('p', { class: 'file-name' }, file), errorPanel(err, () => load(file)));
    }
  }

  /** @param {{ path: string, content: string, truncated: boolean }} file */
  function show(file) {
    const isMarkdown = /\.(md|markdown)$/i.test(file.path);
    const all = file.content.split('\n');
    const lines = all.slice(0, MAX_LINES);
    const cut = file.truncated || all.length > MAX_LINES;
    replace(
      viewer,
      h('div', { class: 'file-head' }, h('p', { class: 'file-name' }, file.path),
        isMarkdown ? button(asSource ? 'Show formatted' : 'Show source', { small: true, key: 'source', onClick: () => { asSource = !asSource; show(file); } }) : null),
      cut ? h('p', { class: 'hint' }, 'This file is long. Only its beginning is shown; download the project to see all of it.') : null,
      isMarkdown && !asSource
        ? h('div', { class: 'file-doc' }, renderMarkdown(file.content))
        : h('div', { class: 'code-view', tabindex: '0', role: 'group', 'aria-label': `Content of ${file.path}` },
            h('pre', { class: 'line-numbers', 'aria-hidden': 'true' }, lines.map((_, i) => formatNumber(i + 1).replace(/,/g, '')).join('\n')),
            h('pre', null, h('code', null, lines.join('\n')))),
    );
  }

  return {
    element: h('div', { class: 'files card' }, tree, viewer),
    setFiles(files) {
      replace(tree, files.length === 0 ? h('p', { class: 'hint' }, 'No files yet.') : draw(buildTree(files), ''));
      if (selected && latest === 0) load(selected);
    },
  };
}

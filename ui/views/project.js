// @ts-check
/** One project: start it, read its report and files, download it, add it to AutoForge, delete it. */
import { path, query } from '../api.js';
import { append, h, replace } from '../dom.js';
import { renderMarkdown } from '../markdown.js';
import { projectStatus } from '../status.js';
import { askDialog } from '../components/dialog.js';
import { fileBrowser } from '../components/file-browser.js';
import { runRow } from '../components/run-row.js';
import {
  badge, button, checkbox, emptyState, externalLink, facts, linkButton, notice, pageHeader, section, skeleton, time,
} from '../components/ui.js';

const REPORT = 'FORGE_REPORT.md';

/** @param {import('../context.js').Ctx} ctx */
export function projectView(ctx) {
  const id = ctx.params.id;
  const loading = h('div');
  const header = h('div');
  const status = h('div', { class: 'stack' });
  const report = h('div', { class: 'card min-text' });
  const reportSection = section('Build report', {}, report);
  const browser = fileBrowser(ctx, id);
  const leftOutNote = h('div');
  const rest = h('div', { class: 'stack' });
  const content = h('div', { class: 'stack-large', hidden: true }, status, reportSection, section('Files', {}, browser.element, leftOutNote), rest);
  let reportShown = '';
  /** @type {any} */
  let previous = {};

  append(ctx.root, [header, loading, content]);
  replace(header, pageHeader('Project', { back: { href: '#/projects', text: 'All projects' } }));

  const live = ctx.live(loading, {
    skeleton: skeleton(4, 'text'),
    topics: ['run.status'],
    load: (signal) => ctx.api.get(path`/api/projects/${id}`, signal),
    update: draw,
  });

  /** @param {any} data */
  function draw({ project, files, leftOut = [], process, runs }) {
    ctx.setTitle(project.name);
    content.hidden = false;
    /** @param {string} name @param {unknown} value */
    const changed = (name, value) => {
      const s = JSON.stringify(value);
      const isNew = previous[name] !== s;
      previous[name] = s;
      return isNew;
    };
    if (changed('header', [project, process.running, files.includes('capability.json')])) {
      replace(header, pageHeader(project.name, {
        back: { href: '#/projects', text: 'All projects' }, badge: badge(projectStatus(project.status, project.summary)), intro: project.summary?.description || undefined,
        actions: actions(project, process, files),
      }));
    }
    if (changed('status', [project, process])) replace(status, running(process), warnings(project));
    if (changed('files', files)) browser.setFiles(files);
    if (changed('leftOut', leftOut)) replace(leftOutNote, leftOut.length > 0 ? h('p', { class: 'hint' }, leftOutText(leftOut)) : null);
    if (changed('rest', [project, runs])) replace(rest, runsOf(runs), about(project));
    const version = `${project.updatedAt}|${files.includes(REPORT)}`;
    if (version !== reportShown) {
      reportShown = version;
      showReport(project, files);
    }
  }

  /** @param {any} project @param {string[]} files */
  async function showReport(project, files) {
    if (!files.includes(REPORT)) {
      replace(report, project.status === 'building'
        ? emptyState('The report is written at the end', 'This project is still being built. The report appears here when it is finished.')
        : emptyState('No report', 'This project has no build report. The runs below show what happened.'));
      return;
    }
    if (!report.querySelector('.markdown')) replace(report, skeleton(6, 'text'));
    const file = await ctx.attempt(() => ctx.api.get(path`/api/projects/${id}/file` + query({ path: REPORT }), ctx.signal));
    if (file) replace(report, renderMarkdown(file.content));
    else if (!ctx.signal.aborted && !report.querySelector('.markdown')) replace(report, notice('bad', 'The report could not be loaded. You can still open it in the list of files below.'));
  }

  /** @param {any} process */
  function running(process) {
    if (!process.running) return null;
    return h('div', { class: 'card live-card' },
      h('p', { class: 'live-title' }, badge({ label: 'Running', tone: 'ok' }), ' Open it at ', process.url ? externalLink(process.url, process.url) : 'an unknown address'),
      process.recentOutput ? h('details', { dataset: { key: 'output' } }, h('summary', null, 'Messages from the app'), h('pre', { class: 'code-block', tabindex: '0' }, process.recentOutput)) : null);
  }

  /** @param {any} project @param {any} process @param {string[]} files */
  function actions(project, process, files) {
    const start = () => ctx.attempt(async () => {
      const { url } = await ctx.api.post(path`/api/projects/${id}/start`);
      ctx.toast(`Started. Open ${url}`);
      await live.refresh();
    });
    const stop = () => ctx.attempt(async () => {
      await ctx.api.post(path`/api/projects/${id}/stop`);
      ctx.toast('Stopped.');
      await live.refresh();
    });
    const canRun = project.summary?.run !== null && project.status !== 'building' && project.kind === 'app';
    return [
      process.running
        ? button('Stop', { icon: 'stop', key: 'run', onClick: stop })
        : canRun ? button('Start', { icon: 'play', variant: 'primary', key: 'run', onClick: start }) : null,
      linkButton(path`/api/projects/${id}/download`, 'Download ZIP', { icon: 'download', download: true, key: 'download' }),
      files.includes('capability.json') ? button('Add to AutoForge as a capability', { icon: 'capabilities', key: 'incorporate', onClick: incorporate }) : null,
      button('Delete', { icon: 'trash', key: 'delete', onClick: () => remove(project) }),
    ];
  }

  async function incorporate() {
    /** A capability of the same name from somewhere else is installed: replacing it needs a second yes. @type {any} */
    let conflict = null;
    /** @param {boolean} replace @returns {Promise<boolean>} whether the dialog may close */
    const install = async (replace) => {
      try {
        const answer = await ctx.api.post(path`/api/projects/${id}/incorporate`, replace ? { replace: true } : {});
        const { name, version, validation } = answer.capability;
        const off = validation?.checks?.find((/** @type {any} */ c) => c.name === 'automatic workflows');
        ctx.toast([`${name} ${version} was added.`, off?.detail].filter(Boolean).join(' '));
        return true;
      } catch (err) {
        const failure = /** @type {any} */ (err);
        if (!replace && failure?.status === 409 && failure?.details?.replaceable === true) {
          conflict = failure;
          return true;
        }
        ctx.report(err);
        return false;
      }
    };
    let sure = await askDialog({
      title: 'Add this project to AutoForge?', confirm: 'Check and add',
      body: h('p', null, 'AutoForge runs the tests of this project first. If they pass, its tools can be used by later builds and workflows. You can switch it off again under Capabilities.'),
      onConfirm: () => install(false),
    });
    if (sure && conflict) {
      sure = await askDialog({
        title: 'Replace the capability that is installed?', confirm: 'Replace it', danger: true,
        body: [
          h('p', null, conflict.message),
          h('p', null, 'Workflows and builds that use the installed one will use this project instead. You can go back under Capabilities.'),
        ],
        onConfirm: () => install(true),
      });
    }
    if (sure) ctx.navigate('#/capabilities');
  }

  /** @param {any} project */
  async function remove(project) {
    const files = checkbox('Also delete its files from this computer', false, { hint: `The files are in ${project.dir}. This cannot be undone.` });
    /** @type {any} */
    let answer = null;
    const sure = await askDialog({
      title: `Delete "${project.name}"?`, confirm: 'Delete', danger: true,
      body: [h('p', null, 'The project disappears from this list. A running copy is stopped.'), files],
      onConfirm: async () => {
        answer = await ctx.attempt(() => ctx.api.del(path`/api/projects/${id}` + query({ files: files.input.checked ? 1 : '' })));
        return Boolean(answer);
      },
    });
    if (!sure) return;
    const { text, filesLeft } = deletionOutcome(files.input.checked, answer);
    // A message that disappears by itself is not enough: the person believes that passwords and data are gone.
    if (filesLeft) await askDialog({ title: 'The project was removed, its files were not', confirm: 'I understand', cancel: 'Close', body: h('p', null, text) });
    else ctx.toast(text);
    ctx.navigate('#/projects');
  }
}

/**
 * What to tell a person who deleted a project.
 * @param {boolean} wanted whether its files should be deleted too
 * @param {{ filesDeleted?: boolean, message?: string }} answer of the server, which knows what happened to the files
 * @returns {{ text: string, filesLeft: boolean }} `filesLeft`: files that should be gone are still there
 */
export function deletionOutcome(wanted, answer) {
  const message = answer.message ?? '';
  const filesLeft = wanted && answer.filesDeleted !== true;
  return { text: filesLeft && message !== '' ? message : ['The project was removed from the list.', message].filter(Boolean).join(' '), filesLeft };
}

/** @param {string[]} leftOut what a download does not contain @returns {string} '' when there is nothing to say */
export function leftOutText(leftOut) {
  if (leftOut.length === 0) return '';
  const needsSettings = leftOut.some((name) => name.endsWith('.env'));
  return `Not in this list and not in the ZIP, because they may hold data of customers, passwords or keys: ${leftOut.join(', ')}.`
    + (needsSettings ? ' The project needs its own settings file wherever you unpack it.' : '');
}

/** @param {any} project @returns {string} '' when all of the code was reviewed, or when the project is not verified anyway */
export function notReviewedText(project) {
  const why = project.status === 'verified' ? project.summary?.notReviewed : '';
  if (!why) return '';
  return project.summary.reviewGap ? `Nobody has looked at a part of the code: ${why}.` : `Nobody has looked at the code: ${why}.`;
}

/** @param {any} project */
function warnings(project) {
  const todo = project.summary?.todo ?? [];
  // The same is said above, as a notice of its own.
  const issues = (project.summary?.knownIssues ?? []).filter((/** @type {string} */ issue) => !/^Checks passed, .*not reviewed: /.test(issue));
  const list = (/** @type {string[]} */ items) => h('ul', null, items.map((t) => h('li', null, t)));
  const notReviewed = notReviewedText(project);
  return [
    notReviewed ? notice('warn', h('p', null, h('strong', null, `${projectStatus(project.status, project.summary).label}. `), notReviewed)) : null,
    project.status === 'unverified' ? notice('warn', h('p', null, h('strong', null, 'This project is not verified. '), 'Read the report before you rely on it.')) : null,
    project.status === 'failed' ? notice('bad', h('p', null, h('strong', null, 'This build failed. '), 'Open its run below to see why, and to try again.')) : null,
    todo.length > 0 ? notice('info', h('p', null, h('strong', null, 'Left for you to do')), list(todo)) : null,
    issues.length > 0 ? notice('warn', h('p', null, h('strong', null, 'Known problems')), list(issues)) : null,
  ];
}

/** @param {any[]} runs */
function runsOf(runs) {
  return section('Runs of this project', {}, runs.length > 0 ? h('ul', { class: 'rows' }, runs.map(runRow)) : h('p', { class: 'hint' }, 'No runs.'));
}

/** @param {any} project */
function about(project) {
  return section('About', {}, h('blockquote', { class: 'request' }, project.request), facts([
    ['How it was built', project.blueprint ? `Adapted from the blueprint ${project.blueprint}` : 'Written from scratch'],
    ['Built', time(project.updatedAt)], ['Models used', (project.summary?.models ?? []).join(', ')], ['Folder', h('code', null, project.dir)],
  ]));
}

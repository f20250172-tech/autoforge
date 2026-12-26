// @ts-check
/** One project: start it, read its report and files, download it, add it to AutoForge, delete it. */
import { path, query } from '../api.js';
import { append, h, replace } from '../dom.js';
import { renderMarkdown } from '../markdown.js';
import { href } from '../router.js';
import { awaitsRelease, claimsChecks, inPartLabel, projectRemarks, projectStatus } from '../status.js';
import { askDialog } from '../components/dialog.js';
import { fileBrowser } from '../components/file-browser.js';
import { MAX_WISH_CHARS, ONE_PIECE, askStrike, growthSections, liveRun, stepForm, workText } from '../components/growth.js';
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
  const work = h('div', { tabindex: '-1', role: 'status' });
  const growth = h('div', { class: 'stack-large' });
  const form = stepForm(addStep);
  const onePiece = section('Add to this project', {}, h('p', { class: 'hint' }, ONE_PIECE));
  const content = h('div', { class: 'stack-large', hidden: true }, status, work, growth, form.element, onePiece, reportSection, section('Files', {}, browser.element, leftOutNote), rest);
  let reportShown = '';
  /** @type {any} */
  let previous = {};
  /** The run that works on the project, and what it has asked. @type {{ run: any, questions: any[] }} */
  let working = { run: undefined, questions: [] };

  append(ctx.root, [header, loading, content]);
  replace(header, pageHeader('Project', { back: { href: '#/projects', text: 'All projects' } }));

  const live = ctx.live(loading, {
    skeleton: skeleton(4, 'text'),
    topics: ['run.status'],
    load: (signal) => ctx.api.get(path`/api/projects/${id}`, signal),
    update: draw,
  });

  // The production hours can begin or end while nothing happens to the run.
  ctx.watchStatus(showWork);

  /** @param {any} data */
  function draw({ project, files, leftOut = [], process, runs, questions = [] }) {
    ctx.setTitle(project.name);
    content.hidden = false;
    /** @param {string} name @param {unknown} value */
    const changed = (name, value) => {
      const s = JSON.stringify(value);
      const isNew = previous[name] !== s;
      previous[name] = s;
      return isNew;
    };
    if (changed('header', [project, process.running, files.includes('capability.json'), Boolean(liveRun(runs))])) {
      replace(header, pageHeader(project.name, {
        back: { href: '#/projects', text: 'All projects' }, badge: badge(projectStatus(project.status, project.summary)), intro: project.summary?.description || undefined,
        actions: actions(project, process, files, Boolean(liveRun(runs))),
      }));
    }
    if (changed('status', [project, process])) replace(status, running(process), warnings(project));
    working = { run: liveRun(runs), questions };
    showWork();
    drawGrowth(project, files, changed);
    if (changed('files', files)) browser.setFiles(files);
    if (changed('leftOut', leftOut)) replace(leftOutNote, leftOut.length > 0 ? h('p', { class: 'hint' }, leftOutText(leftOut)) : null);
    if (changed('rest', [project, runs])) replace(rest, runsOf(runs), about(project));
    const version = `${project.updatedAt}|${files.includes(REPORT)}`;
    if (version !== reportShown) {
      reportShown = version;
      showReport(project, files);
    }
  }

  /** @param {any} project @param {string[]} files @param {(name: string, value: unknown) => boolean} changed */
  function drawGrowth(project, files, changed) {
    const steps = project.status === 'archived' ? undefined : project.summary?.growth;
    const busy = Boolean(working.run);
    if (changed('growth', [steps, files, busy])) {
      replace(growth, steps ? growthSections(steps, { projectId: id, files, busy, start: addStep, strike }) : null);
    }
    form.setBusy(busy);
    form.element.hidden = !steps;
    // While it is being built, or when that failed, nobody knows yet that it is in one piece.
    onePiece.hidden = Boolean(steps) || !['verified', 'unverified'].includes(project.status);
  }

  function showWork() {
    const { run, questions } = working;
    const text = run ? workText(run, { scheduler: ctx.status()?.scheduler, questions }) : '';
    if (work.dataset.shown === `${run?.id} ${text}`) return;
    work.dataset.shown = `${run?.id} ${text}`;
    replace(work, run ? notice(run.status === 'waiting_human' ? 'warn' : 'info', h('p', null, text),
      h('p', null, h('a', { href: href(['runs', run.id]), dataset: { key: 'run' } }, 'Open the run'),
        text.includes('in the inbox') ? [' · ', h('a', { href: '#/inbox', dataset: { key: 'inbox' } }, 'Open the inbox')] : null)) : null);
  }

  /** @param {string} url @param {unknown} body @param {string} done @returns {Promise<any>} the run, or undefined */
  async function startWork(url, body, done) {
    const answer = await ctx.attempt(() => ctx.api.post(url, body));
    if (answer) {
      ctx.toast(done);
      ctx.refreshStatus();
      working = { run: answer.run, questions: [] };
      showWork();
      work.focus(); // the button that was pressed is about to be switched off
    }
    await live.refresh(); // also after a refusal: something else may work on the project
    return answer?.run;
  }

  /** @param {import('../components/growth.js').StepRequest} request */
  async function addStep(request) {
    if ('wish' in request && request.wish.length > MAX_WISH_CHARS) {
      form.shorten(request.wish);
      return undefined;
    }
    return startWork(path`/api/projects/${id}/steps`, request, 'The work on the step was started.');
  }

  /** @param {{ unmet: number, quote: string }} entry */
  async function strike(entry) {
    if (await askStrike(entry.quote)) await startWork(path`/api/projects/${id}/steps/strike`, entry, 'The wish is being taken off the list.');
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

  /** @param {any} project @param {any} process @param {string[]} files @param {boolean} busy a run is working on it */
  function actions(project, process, files, busy) {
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
      project.summary?.growth && project.status !== 'archived' ? button('Check again', { icon: 'check', key: 'check', disabled: busy, onClick: () => startWork(path`/api/projects/${id}/check`, {}, 'The checks were started.') }) : null,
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

/**
 * @param {any} project @returns {string} '' when all of the code was reviewed, or when the project does not claim that its checks passed
 */
export function notReviewedText({ status, summary }) {
  const why = claimsChecks(status, summary) ? summary?.notReviewed : '';
  if (!why) return '';
  if (!summary.reviewGap) return `Nobody has looked at the code: ${why}.`;
  return summary.reviewGap.files > 0 ? `Nobody has looked at a part of the code: ${why}.` : `Not everything could be judged: ${why}.`;
}

/**
 * Why a project does not count as verified although its checks passed as far as they could run.
 * @param {any} project @returns {string} '' when the general notice is the right one
 */
export function notVerifiedText(project) {
  const { status, summary } = project;
  if (status !== 'unverified') return '';
  if (awaitsRelease(status, summary)) return ''; // see `releaseOpenText`
  if (!summary?.pagesNotTried) return inPartLabel(status, summary) ? `Every check of what is in the project passed, but ${summary.partial}.` : '';
  const again = summary.growth ? ' Install one, then press "Check again".' : '';
  // Features and wishes that are missing as well are in lists further down; here it counts that the label leaves them out.
  const absent = projectRemarks(status, { pagesNotTried: summary.pagesNotTried, growth: summary.growth });
  return `Every other check passed, but nobody has opened the pages: ${summary.pagesNotTried}.${again}${absent.length > 0 ? ` Also: ${absent.join(', ')}.` : ''}`;
}

/** @param {any} project @returns {string} '' when nobody said no to its release */
export function refusedText({ status, summary }) {
  const refused = status === 'unverified' ? summary?.releaseRefused : undefined;
  if (!refused) return '';
  return `A person did not approve the release${refused.comment ? `: "${refused.comment}"` : ''}. The next step that is kept asks again; a new check does not.`;
}

/** @param {any} project @returns {string} '' when no question about its release is open */
export function releaseOpenText({ status, summary }) {
  if (status !== 'unverified' || !summary?.releaseOpen || summary.releaseRefused) return '';
  return 'Nobody has decided yet whether it may be released. The run that added the last step asks when it goes on, and so does the next step that is kept. A new check does not ask.';
}

/**
 * Everything that keeps a project whose checks passed from being simply verified, a sentence for each.
 * @param {any} project @returns {string[]} [] when there is nothing, or when its checks did not pass and its release is neither refused nor open
 */
export function openReasons(project) {
  const unopened = project.status === 'verified' ? project.summary?.pagesNotTried : '';
  return [refusedText(project), releaseOpenText(project), notVerifiedText(project), unopened ? `Nobody has opened the pages: ${unopened}.` : '', notReviewedText(project)].filter(Boolean);
}

/**
 * The known problems that the page does not say in other words already. What is left out here is only what those words
 * really say, so that nothing can get lost between the two.
 * @param {any} project @returns {string[]}
 */
export function otherIssues({ status, summary }) {
  const said = [
    notReviewedText({ status, summary }) ? /^(?:Checks passed, .*not reviewed|The code was not reviewed|Not all of the code was reviewed): / : null,
    claimsChecks(status, summary) && summary?.pagesNotTried ? /^Checks passed, pages not tried in a browser: / : null,
    refusedText({ status, summary }) ? /^A person did not approve the release(?:: |$)/ : null,
    releaseOpenText({ status, summary }) ? /^The release is open: / : null,
    summary?.growth ? /^(?:F\d+ .* is missing: |This wish of the request is in no feature: )/ : null,
  ].filter((words) => words !== null);
  return (summary?.knownIssues ?? []).filter((/** @type {string} */ issue) => !said.some((words) => words.test(issue)));
}

/** @param {any} project */
function warnings(project) {
  const todo = project.summary?.todo ?? [];
  const issues = otherIssues(project);
  const list = (/** @type {string[]} */ items) => h('ul', null, items.map((t) => h('li', null, t)));
  const reasons = openReasons(project);
  return [
    reasons.length > 0 ? notice('warn', h('p', null, h('strong', null, `${projectStatus(project.status, project.summary).label}. `), reasons[0]), reasons.slice(1).map((reason) => h('p', null, reason)),
      releaseOpenText(project) ? h('p', null, h('a', { href: href(['runs', project.summary.releaseOpen.run]), dataset: { key: 'release' } }, 'Open the run that asks')) : null) : null,
    project.status === 'unverified' && reasons.length === 0 ? notice('warn', h('p', null, h('strong', null, 'This project is not verified. '), 'Read the report before you rely on it.')) : null,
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

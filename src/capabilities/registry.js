// @ts-check
/**
 * Capability registry: validates, installs, versions and runs capabilities (docs/ARCHITECTURE.md §10).
 *
 * Invariants:
 *  - Code of a capability runs only in child processes (its tests, and its tools through host.js).
 *  - What is validated is what gets installed: all checks run on copies of one snapshot of the source directory.
 *  - Switching versions is one transaction. If any part fails, the version that was active stays active and registered.
 *    The files of an installation go into a folder of their own; nothing that is installed is moved or overwritten, so
 *    the database row is the only switch, also when the computer stops in the middle.
 *  - At most one version per name is `active`. Older ones stay on disk as `superseded` for `rollback`, and so do
 *    replaced files of the same version (as version `x.y.z+n`). With a version that is no longer in use it is noted
 *    which of its workflows were on, and a rollback restores that.
 *  - A name belongs to where its capability came from. Something of another origin replaces it only on request.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CancelledError, ConfigError, ConflictError, ForgeError, NotFoundError, TimeoutError, ValidationError, errorMessage,
  rethrowIfControl,
} from '../core/errors.js';
import { copyDir, listFiles, removeDir, renameWithRetry, resolveInside } from '../core/fsx.js';
import { PRIVATE_DIR } from '../core/paths.js';
import { runCommand } from '../core/proc.js';
import { applyDefaults, assertValid } from '../core/schema-validate.js';
import { safeJsonParse, stableStringify } from '../core/util.js';
import { checkCommand, getSafety } from '../tools/policy.js';
import { createBlueprintLibrary } from './blueprints.js';
import {
  CAPABILITY_FILE, RESULT_MARKER, compareVersions, validateCapabilityManifest,
} from './manifest.js';
import { startsByItself } from '../workflows/store.js';
import { SWITCHED_OFF_CHECK, foreignWorkflow, storeWorkflows } from './workflows.js';

/** @typedef {import('../types.js').CapabilityRegistry} CapabilityRegistry */
/** @typedef {import('../types.js').CapabilityRecord} CapabilityRecord */
/** @typedef {import('../types.js').CapabilityManifest} CapabilityManifest */
/** @typedef {import('../types.js').CapabilityToolSpec} CapabilityToolSpec */
/** @typedef {import('../types.js').WorkflowDefinition} WorkflowDefinition */
/** @typedef {import('../types.js').Services} Services */
/** @typedef {CapabilityRecord['validation']} Report */
/** @typedef {import('./workflows.js').WorkflowMode} WorkflowMode */
/**
 * `startAgain` is kept with a version that is off or superseded: which of its workflows were on when it was last in use.
 * `editedWorkflows`: which of them a person had changed; those changes are not kept.
 * @typedef {CapabilityRecord['origin'] & { editedWorkflows?: string[] }} Origin
 */
/** @typedef {{ name: string, version: string, dir: string, at: number }} Repair */
/**
 * @typedef {CapabilityRegistry & {
 *   rollbackVersion(name: string): string | null,
 *   repairFolders(): Repair[],
 * }} FullRegistry `rollbackVersion`: where `rollback` would go; `repairFolders`: finish what an interrupted installation
 *   left behind, and return every repair of the last 30 days
 */

/**
 * @typedef {object} RegistryOptions
 * @property {import('../types.js').Db} db
 * @property {import('../types.js').Clock} clock
 * @property {import('../types.js').Paths} paths
 * @property {import('../types.js').Logger} logger
 * @property {() => Services} getServices read at call time, because the container is still being built
 */

/**
 * @typedef {object} HostRequest
 * @property {string} dir
 * @property {string} entry
 * @property {string} label for messages
 * @property {string} [tool]
 * @property {boolean} [probe]
 * @property {unknown} [input]
 * @property {string | null} workspace
 * @property {string} dataDir
 * @property {number} timeoutMs
 * @property {AbortSignal} [signal]
 */

const HOST_FILE = fileURLToPath(new URL('./host.js', import.meta.url));
const TEST_TIMEOUT_MS = 120_000;
const TOOL_TIMEOUT_MS = 60_000;
const PROBE_TIMEOUT_MS = 20_000;
/** Added to a tool's timeout for the tool registry, so that the more precise error from here comes first. */
const REGISTRY_MARGIN_MS = 10_000;
const MAX_RESULT_CHARS = 16 * 1024 * 1024;
const STDERR_TAIL_CHARS = 4_000;
const DETAIL_CHARS = 4_000;
/** Replaced files kept per version. Every repeated build of a capability adds one. */
const MAX_REPLACED_COPIES = 3;
/** Setting with what `repairFolders` has done. */
const REPAIRS = 'capabilities.repairs';
const SHOW_REPAIRS_MS = 30 * 24 * 3600_000;

/**
 * @param {RegistryOptions} options
 * @returns {FullRegistry}
 */
export function createCapabilityRegistry({ db, clock, paths, logger, getServices }) {
  /** Tail of the queue of operations that change versions; they must not interleave. @type {Promise<unknown>} */
  let queue = Promise.resolve();

  /** @template T @param {() => Promise<T>} operation @returns {Promise<T>} */
  function exclusive(operation) {
    const result = queue.then(operation);
    queue = result.catch(() => {}); // reported to the caller; the queue only needs to know that it ended
    return result;
  }

  /* ───────────── records ───────────── */

  /** All versions of one capability, newest version first. @param {string} name */
  function versionsOf(name) {
    return db.all('SELECT * FROM capabilities WHERE name = ?', [name]).map(toRecord)
      .sort((a, b) => compareVersions(b.version, a.version));
  }

  /** The version that `get`, `disable` and `enable` refer to. @param {string} name */
  function current(name) {
    const versions = versionsOf(name);
    for (const status of ['active', 'disabled', 'failed']) {
      const found = versions.find((r) => r.status === status);
      if (found) return found;
    }
    return undefined;
  }

  /** @param {string} name */
  function requireCurrent(name) {
    const record = current(name);
    if (!record) throw new NotFoundError(`capability ${name}`, { name });
    return record;
  }

  /** @param {CapabilityRecord} r */
  function saveRecord(r) {
    db.run(
      `INSERT OR REPLACE INTO capabilities
         (name, version, kind, dir, manifest, status, origin, validation, installed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.name, r.version, r.kind, r.dir, JSON.stringify(r.manifest), r.status, JSON.stringify(r.origin),
        JSON.stringify(r.validation), r.installedAt],
    );
  }

  /** @param {CapabilityRecord} record @param {CapabilityRecord['status']} status */
  function setStatus(record, status) {
    db.run('UPDATE capabilities SET status = ? WHERE name = ? AND version = ?', [status, record.name, record.version]);
  }

  /* ───────────── registration in the other services ───────────── */

  /**
   * Add tools and blueprint of an installed capability. Repeatable.
   * @param {CapabilityRecord} record
   */
  function registerRuntime(record) {
    const { manifest, name, dir } = record;
    const services = getServices();
    unregisterRuntime(record);
    if (!fs.existsSync(path.join(dir, CAPABILITY_FILE))) {
      throw new ConfigError(
        `The files of capability ${name} ${record.version} are missing (${dir}). Install it again.`,
        { name, dir },
      );
    }
    if (manifest.kind === 'blueprint' && manifest.blueprint) {
      services.blueprints.register(path.dirname(resolveInside(dir, manifest.blueprint)), sourceOf(name));
    }
    if (manifest.kind !== 'tool') return;
    if (!fs.existsSync(resolveInside(dir, manifest.entry ?? ''))) {
      throw new ConfigError(`The entry file of capability ${name} is missing (${manifest.entry}). Install it again.`);
    }
    for (const tool of manifest.tools ?? []) {
      /** @type {import('../tools/registry.js').TimedToolDefinition} */
      const definition = {
        name: `cap.${name}.${tool.name}`,
        description: tool.description,
        inputSchema: tool.inputSchema,
        risk: tool.risk ?? 'exec', // it runs code, so without a statement of the author assume the most
        source: sourceOf(name),
        handler: (input, ctx) => invokeTool(name, tool.name, input, { signal: ctx.signal, workspace: ctx.workspace }),
        timeoutMs: (tool.timeoutMs ?? TOOL_TIMEOUT_MS) + REGISTRY_MARGIN_MS,
      };
      services.tools.register(definition);
    }
  }

  /** @param {CapabilityRecord} record */
  function unregisterRuntime({ name }) {
    const services = getServices();
    for (const tool of services.tools.list({ source: sourceOf(name) })) services.tools.unregister(tool.name);
    for (const blueprint of services.blueprints.list()) {
      if (blueprint.source === sourceOf(name)) services.blueprints.unregister(blueprint.manifest.name);
    }
  }

  /**
   * Put the workflow definitions of a capability into the store.
   * @param {CapabilityRecord} record @param {WorkflowMode} mode @param {import('./workflows.js').KnownStates} known
   * @returns {string[]} what the person should know about workflows that were left switched off
   */
  function saveWorkflows(record, mode, known) {
    if (record.manifest.kind !== 'workflow') return [];
    const { workflows } = getServices();
    if (!workflows) {
      logger.warn(`The workflows of capability ${record.name} are not available: there is no workflow store.`);
      return [];
    }
    const definitions = readWorkflows(record.dir, record.manifest);
    const notices = storeWorkflows(workflows, definitions, { capability: record.name, mode, ...known });
    return notices;
  }

  /** Workflows in the store that belong to a capability. @param {string} name */
  function ownWorkflows(name) {
    return (getServices().workflows?.list() ?? []).filter((w) => w.origin.capability === name);
  }

  /**
   * The record of a version that goes out of use, with the state its workflows have now.
   * @param {CapabilityRecord} record @returns {CapabilityRecord}
   */
  function withWorkflowStates(record) {
    const { startAgain, ...rest } = record.origin;
    const isOff = record.status === 'disabled';
    // Unknown when an earlier version of AutoForge switched it off.
    if (record.manifest.kind !== 'workflow' || (isOff && !startAgain)) return record;
    const own = ownWorkflows(record.name);
    /** @type {Map<string, WorkflowDefinition>} */
    let shipped = new Map();
    try {
      shipped = new Map(readWorkflows(record.dir, record.manifest).map((d) => [d.id, d]));
    } catch {
      // Without its files nobody can tell what was changed; they would be missing for a rollback as well.
    }
    const edited = own.filter((w) => shipped.has(w.id) && stableStringify(w.definition) !== stableStringify(shipped.get(w.id)));
    // A rollback brings back the workflow as shipped. Somebody who took its schedule out has not agreed to the schedule.
    const hasLostTrigger = (/** @type {import('../types.js').WorkflowRecord} */ { id, definition }) => {
      const original = shipped.get(id);
      return original !== undefined && startsByItself(original) && !startsByItself(definition);
    };
    /** @type {Origin} */
    const origin = {
      ...rest,
      startAgain: own.filter((w) => (w.enabled || (isOff && startAgain?.includes(w.id))) && !hasLostTrigger(w)).map((w) => w.id),
    };
    delete origin.editedWorkflows;
    if (edited.length > 0) origin.editedWorkflows = edited.map((w) => w.id);
    return { ...record, origin };
  }

  /**
   * Make `next` the active version: database rows, tools, blueprint and workflows together, or nothing at all.
   * @param {CapabilityRecord} next
   * @param {{ undoFiles?: () => Promise<void>, workflowMode?: WorkflowMode, replaced?: CapabilityRecord,
   *   isInstall?: boolean, isRollback?: boolean, isSameFiles?: boolean }} [options]
   *   `undoFiles` removes the new files; `replaced` describes the version that keeps the files which had this version
   *   number before; `isInstall`: a rollback must come back to what was in use; `isRollback`: the mark that led here is
   *   used up; `isSameFiles`: these files have been in use before, whoever they belong to now
   * @returns {Promise<CapabilityRecord>}
   */
  async function activate(next, options = {}) {
    const previous = current(next.name);
    const { startAgain: lastOn, editedWorkflows: lostEdits = [], ...origin } = /** @type {Origin} */ (next.origin);
    if (options.isInstall) {
      delete origin.replacedVersion;
      const inUse = previous?.version === next.version ? options.replaced : previous;
      if (inUse && needsMarker(next, inUse)) origin.replacedVersion = inUse.version;
    }
    const record = { ...next, origin, status: /** @type {const} */ ('active') };
    const isSameVersion = previous?.version === next.version;
    try {
      db.tx(() => {
        const left = previous && withWorkflowStates(previous);
        if (left && !isSameVersion && left.status !== 'failed') {
          const { replacedVersion, ...rest } = left.origin;
          // Only the first rollback after a replacement goes there; otherwise two versions would alternate for ever.
          saveRecord({ ...left, status: 'superseded', origin: options.isRollback ? rest : left.origin });
        }
        if (options.replaced) {
          const states = isSameVersion && left ? left.origin : options.replaced.origin;
          saveRecord({ ...options.replaced, status: 'superseded', origin: { ...options.replaced.origin, ...states } });
          // The replaced files have another version number now; whatever leads back to them has to follow.
          for (const other of versionsOf(record.name).filter((r) => r.origin.replacedVersion === record.version)) {
            saveRecord({ ...other, origin: { ...other.origin, replacedVersion: options.replaced.version } });
          }
        }
        registerRuntime(record);
        const isKnown = previous !== undefined && (previous.status !== 'disabled' || previous.origin.startAgain !== undefined);
        const continues = isKnown
          && ((options.isSameFiles && isSameVersion) || originKey(previous.origin) === originKey(record.origin));
        const notices = saveWorkflows(record, options.workflowMode ?? 'install', {
          continues, pausedOn: previous?.origin.startAgain, lastOn: options.workflowMode === 'enable' ? undefined : lastOn,
        });
        const edited = options.workflowMode === 'enable' ? []
          : [...new Set([.../** @type {Origin} */ (left?.origin ?? {}).editedWorkflows ?? [], ...lostEdits])];
        for (const id of edited.filter((workflow) => ownWorkflows(record.name).some((w) => w.id === workflow))) {
          notices.push(`Your own changes to the workflow "${id}" are not kept: it is now as version ${record.version} ships it.`);
        }
        for (const notice of notices) logger.warn(`Capability ${record.name}: ${notice}`);
        const checks = record.validation.checks.filter((check) => check.name !== SWITCHED_OFF_CHECK);
        if (notices.length > 0) checks.push({ name: SWITCHED_OFF_CHECK, ok: true, detail: notices.join(' ') });
        record.validation = { ...record.validation, checks };
        saveRecord(record);
        const kept = new Set(readWorkflows(record.dir, record.manifest).map((d) => d.id));
        for (const old of ownWorkflows(record.name)) {
          if (!kept.has(old.id)) getServices().workflows.remove(old.id);
        }
      });
    } catch (err) {
      unregisterRuntime(record); // the transaction is rolled back; bring files and memory back too
      try {
        await options.undoFiles?.();
        if (previous?.status === 'active') registerRuntime(previous);
      } catch (undoError) {
        logger.error(`Capability ${next.name} could not be restored: ${errorMessage(undoError)}. Install it again.`);
      }
      throw err;
    }
    return record;
  }

  /**
   * Going back by version number finds an update of the same origin. With several origins the numbers say nothing: the
   * first build of another project is 1.0.0, whatever it replaces.
   * @param {CapabilityRecord} next @param {CapabilityRecord} inUse what it takes the place of
   */
  function needsMarker(next, inUse) {
    if (originKey(next.origin) !== originKey(inUse.origin)) return true;
    const below = versionsOf(next.name)
      .find((r) => r.status !== 'failed' && compareVersions(r.version, next.version) < 0);
    return below !== undefined && below.version !== inUse.version && originKey(below.origin) !== originKey(next.origin);
  }

  /** The version that a rollback activates. @param {CapabilityRecord} now */
  function rollbackTarget(now) {
    const candidates = versionsOf(now.name).filter((r) => r.status === 'superseded');
    return candidates.find((r) => r.version === now.origin.replacedVersion)
      // Going back repeatedly walks down the versions; only from the oldest one does it return to the newest.
      ?? candidates.find((r) => compareVersions(r.version, now.version) < 0) ?? candidates[0];
  }

  /* ───────────── installation ───────────── */

  /** Whether a folder belongs to this registry and to no version of the capability. @param {string} name @param {string} dir */
  function isUnused(name, dir) {
    return path.dirname(path.resolve(dir)) === path.join(paths.capabilitiesDir, name)
      && !versionsOf(name).some((r) => path.resolve(r.dir) === path.resolve(dir));
  }

  /** @type {CapabilityRegistry['installFromDir']} */
  async function install(dir, options = {}) {
    const { origin = {}, signal, replace = false } = options;
    throwIfAborted(signal);
    const source = path.resolve(dir);
    const manifest = readManifest(source);
    const { name, version } = manifest;
    const owner = current(name);
    if (owner && !replace && originKey(owner.origin) !== originKey(origin)) throw nameTaken(owner, origin, source);
    await fsp.mkdir(paths.tmpDir, { recursive: true });
    const scratch = await fsp.mkdtemp(path.join(paths.tmpDir, 'cap-'));
    try {
      const snapshot = path.join(scratch, 'snapshot');
      const { skipped } = await copyDir(source, snapshot, { filter: isInstalledFile });
      if (skipped.length > 0) {
        logger.warn(`Capability ${name}: links that leave its folder and special files are left out`, { skipped });
      }
      await ensurePackageJson(snapshot);

      const known = versionsOf(name).find((r) => r.version === version);
      if (known && known.status !== 'failed' && (await hashDir(snapshot)) === (await hashDir(known.dir))) {
        // The same files passed all checks before. Installing them again still means "use this version".
        const isSame = originKey(known.origin) === originKey(origin);
        return known.status === 'active' && isSame ? known
          : await activate(isSame ? known : { ...known, origin }, { isInstall: true, isSameFiles: true });
      }

      const validation = await runChecks(manifest, snapshot, scratch, signal);
      throwIfAborted(signal);
      const copy = known?.validation.ok && fs.existsSync(known.dir) ? replacedCopy(known) : undefined;
      const target = await placeFiles(snapshot, path.join(paths.capabilitiesDir, name), version);
      const record = await activate(
        { name, version, kind: manifest.kind, dir: target, manifest, status: 'active', origin, validation,
          installedAt: clock.now() },
        { undoFiles: () => removeDir(target), replaced: copy, isInstall: true },
      );
      if (copy) await dropOldCopies(name, version);
      else if (known && isUnused(name, known.dir)) await removeQuietly(known.dir); // files that never worked
      logger.info(`Capability ${name} ${version} installed`, { kind: manifest.kind });
      return record;
    } finally {
      await removeQuietly(scratch);
    }
  }

  /** @param {CapabilityRecord['origin']} origin */
  function describeOrigin(origin) {
    if (origin.builtIn) return 'part of AutoForge';
    if (!origin.projectId) return 'installed from a folder';
    const project = getServices().projects?.list().find((p) => p.id === origin.projectId);
    return `from the project "${project?.name ?? origin.projectId}"`;
  }

  /** @param {CapabilityRecord} owner @param {CapabilityRecord['origin']} origin @param {string} source */
  function nameTaken(owner, origin, source) {
    const { name, version } = owner;
    return new ConflictError(
      `There already is a capability named "${name}" (version ${version}, ${describeOrigin(owner.origin)}). The new `
        + `"${name}" (${describeOrigin(origin)}) was not installed, because it would replace that one. Give the new one `
        + 'another name in its capability.json. To replace the old one on purpose, run: '
        + `forge cap install "${source}" --replace`,
      { name, installed: { version, origin: owner.origin }, refused: { origin, dir: source }, replaceable: true },
    );
  }

  /** The version that an installed one becomes when other files take over its version number. Its files stay where they
   * are. @param {CapabilityRecord} record @returns {CapabilityRecord} */
  function replacedCopy(record) {
    const copies = versionsOf(record.name).map((r) => r.version.split('+'))
      .filter(([version]) => version === record.version).map(([, n]) => Number(n ?? 0));
    return { ...record, version: `${record.version}+${Math.max(0, ...copies) + 1}` };
  }

  /** @param {string} name @param {string} version */
  async function dropOldCopies(name, version) {
    const versions = versionsOf(name);
    const promised = new Set(versions.map((r) => r.origin.replacedVersion)); // where a rollback will go
    const copies = versions.filter((r) => r.status === 'superseded' && r.version.startsWith(`${version}+`)
      && r.origin.replacedVersion === undefined && !promised.has(r.version));
    for (const old of copies.slice(MAX_REPLACED_COPIES)) {
      db.run('DELETE FROM capabilities WHERE name = ? AND version = ?', [name, old.version]);
      if (isUnused(name, old.dir)) await removeQuietly(old.dir);
    }
  }

  /**
   * Run every check of the install pipeline. Stops at the first failure: later checks would only repeat it.
   * @param {CapabilityManifest} manifest
   * @param {string} snapshot
   * @param {string} scratch
   * @param {AbortSignal} [signal]
   * @returns {Promise<Report>}
   */
  async function runChecks(manifest, snapshot, scratch, signal) {
    /** @type {Report} */
    const report = { ok: true, checks: [{ name: 'manifest', ok: true, detail: `${CAPABILITY_FILE} is valid` }] };
    /** @param {string} name @param {() => Promise<string>} check returns the detail, throws when it fails */
    const run = async (name, check) => {
      throwIfAborted(signal);
      let detail;
      try {
        detail = await check();
      } catch (err) {
        rethrowIfControl(err);
        report.ok = false;
        report.checks.push({ name, ok: false, detail: errorMessage(err) });
        throw installError(manifest, report);
      }
      report.checks.push({ name, ok: true, detail });
    };

    const { entry, test } = manifest;
    if (manifest.kind === 'tool' && entry) {
      await run('entry', () => checkEntry(snapshot, entry, scratch, signal));
      await run('exports', () => checkExports(manifest, entry, scratch, snapshot, signal));
    }
    if (manifest.kind === 'blueprint') await run('blueprint', async () => checkBlueprint(manifest, snapshot));
    if (manifest.kind === 'workflow') await run('workflows', async () => checkWorkflows(manifest, snapshot));
    if (test) await run('test', () => runTest(test, snapshot, path.join(scratch, 'test'), signal));
    else report.checks.push({ name: 'test', ok: true, detail: 'skipped: the manifest has no test command' });

    const selfchecks = manifest.selfcheck ?? [];
    // The workspace of a selfcheck is a private copy of the capability, so file tools have something to work on.
    const dirs = { dir: path.join(scratch, 'selfcheck'), dataDir: path.join(scratch, 'selfcheck-data') };
    if (selfchecks.length > 0) {
      await copyDir(snapshot, dirs.dir);
      await fsp.mkdir(dirs.dataDir, { recursive: true });
    }
    for (const [i, { tool, input, expect }] of selfchecks.entries()) {
      await run(`selfcheck ${i + 1}: ${tool}`, async () => {
        const spec = findTool(manifest, tool);
        const result = await callHost({
          ...dirs, entry: entry ?? '', tool, input: prepareInput(spec, input, tool), workspace: dirs.dir,
          label: `cap.${manifest.name}.${tool}`, timeoutMs: spec.timeoutMs ?? TOOL_TIMEOUT_MS, signal,
        });
        if (expect) assertValid(expect, result, `result of ${tool}`);
        return expect ? 'the result matches the expectation' : 'the tool returned a result';
      });
    }
    return report;
  }

  /** @param {CapabilityManifest} manifest @param {string} dir */
  function checkBlueprint(manifest, dir) {
    const file = resolveInside(dir, manifest.blueprint ?? '');
    const { manifest: blueprint } = createBlueprintLibrary({ logger }).register(path.dirname(file), 'check');
    const existing = getServices().blueprints.get(blueprint.name);
    if (existing && existing.source !== sourceOf(manifest.name)) {
      throw new ConflictError(`A blueprint named "${blueprint.name}" already exists (from ${existing.source}).`);
    }
    return `${blueprint.name} ${blueprint.version}`;
  }

  /** @param {CapabilityManifest} manifest @param {string} dir */
  function checkWorkflows(manifest, dir) {
    const { workflows } = getServices();
    const definitions = readWorkflows(dir, manifest);
    const ids = definitions.map((d) => d.id);
    if (new Set(ids).size < ids.length) throw new ValidationError('Two workflow files define the same id.');
    for (const definition of definitions) {
      const issues = workflows?.validate(definition).errors ?? [];
      if (issues.length > 0) {
        const problems = issues.map((e) => `${e.path}: ${e.message}`).join('; ');
        throw new ValidationError(`Workflow ${definition.id} is invalid: ${problems}`, issues);
      }
      const existing = workflows?.get(definition.id);
      if (existing && existing.origin.capability !== manifest.name) {
        throw foreignWorkflow(definition.id);
      }
    }
    return workflows ? ids.join(', ') : `${ids.join(', ')} (definitions not validated: there is no workflow store)`;
  }

  /**
   * @param {NonNullable<CapabilityManifest['test']>} test
   * @param {string} snapshot @param {string} dir where the disposable copy goes @param {AbortSignal} [signal]
   */
  async function runTest(test, snapshot, dir, signal) {
    const shown = [test.cmd, ...test.args].join(' ');
    await copyDir(snapshot, dir);
    const verdict = checkCommand(test, getSafety(getServices().settings), { cwd: dir, warn: (m) => logger.warn(m) });
    if (!verdict.allowed) throw new ValidationError(`The test command "${shown}" is not allowed: ${verdict.reason}`);
    const timeoutMs = test.timeoutMs ?? TEST_TIMEOUT_MS;
    const result = await runCommand({
      cmd: test.cmd === 'node' ? process.execPath : test.cmd, // `node` need not be on the PATH of a service
      args: test.args,
      cwd: dir,
      timeoutMs,
      signal,
    });
    const output = tail(result.output, DETAIL_CHARS);
    if (result.timedOut) throw new TimeoutError(`"${shown}" did not finish in ${timeoutMs} ms.\n${output}`);
    if (result.code !== 0) {
      const how = result.signal ? `was ended by ${result.signal}` : `failed with exit code ${result.code}`;
      throw new ValidationError(`"${shown}" ${how}.\n${output}`);
    }
    return `"${shown}" passed`;
  }

  /* ───────────── running tools ───────────── */

  /** @type {CapabilityRegistry['invokeTool']} */
  async function invokeTool(capability, tool, input, options = {}) {
    const record = requireCurrent(capability);
    if (record.status !== 'active') {
      throw new ConflictError(`Capability ${capability} is ${record.status}. Enable it before using its tools.`, {
        capability, status: record.status,
      });
    }
    const spec = findTool(record.manifest, tool);
    const label = `cap.${capability}.${tool}`;
    const value = prepareInput(spec, input, label);
    const dataDir = path.join(paths.home, 'capability-data', capability);
    await fsp.mkdir(dataDir, { recursive: true, mode: PRIVATE_DIR });
    return callHost({
      dir: record.dir, entry: record.manifest.entry ?? '', label, tool, input: value, dataDir,
      workspace: options.workspace ? path.resolve(options.workspace) : null,
      timeoutMs: options.timeoutMs ?? spec.timeoutMs ?? TOOL_TIMEOUT_MS,
      signal: options.signal,
    });
  }

  /* ───────────── startup ───────────── */

  /**
   * Install a shipped capability unless this or a newer version is known, or the person switched it off.
   * @param {string} dir
   */
  async function installBuiltin(dir) {
    const manifest = readManifest(dir);
    const existing = current(manifest.name);
    if (existing && !existing.origin.builtIn) {
      logger.info(`Built-in capability ${manifest.name} is replaced by an installed one`, {
        version: existing.version,
      });
      return;
    }
    if (existing?.status === 'disabled') return;
    // Compared with every usable version, not only the active one: a rollback must survive the next start.
    const newest = versionsOf(manifest.name).find((r) => r.status !== 'failed');
    if (newest && compareVersions(manifest.version, newest.version) <= 0) return;
    try {
      await install(dir, { origin: { builtIn: true } });
    } catch (err) {
      const report = err instanceof ValidationError ? err.details.report : undefined;
      saveRecord({
        name: manifest.name, version: manifest.version, kind: manifest.kind, dir, manifest, status: 'failed',
        origin: { builtIn: true }, installedAt: clock.now(),
        validation: /** @type {Report | undefined} */ (report)
          ?? { ok: false, checks: [{ name: 'install', ok: false, detail: errorMessage(err) }] },
      });
      throw err;
    }
  }

  /**
   * Earlier versions moved the files of a version aside before they put new ones in their place. When the computer
   * stopped in between, the record describes files that lie in the folder next to it, as `x.y.z+n` or `.replaced-…`,
   * and the new files run in its name. Such a record is pointed at its own files again; nothing is moved or deleted.
   * Certain is only a folder without a record whose manifest is the recorded one, while the folder of the record holds
   * another manifest.
   * @type {FullRegistry['repairFolders']}
   */
  function repairFolders() {
    const { settings } = getServices();
    const now = clock.now();
    const stored = settings.get(REPAIRS, /** @type {Repair[]} */ ([]));
    /** @type {Repair[]} */
    const repairs = (Array.isArray(stored) ? stored : []).filter((r) => now - r.at < SHOW_REPAIRS_MS);
    /** @type {Repair[]} */
    const added = [];
    const manifestIn = (/** @type {string} */ dir) => {
      try {
        return stableStringify(parseJsonFile(path.join(dir, CAPABILITY_FILE)));
      } catch {
        return null; // missing or damaged
      }
    };
    for (const record of db.all('SELECT * FROM capabilities').map(toRecord)) {
      const { name, version, dir } = record;
      const root = path.join(paths.capabilitiesDir, name);
      const expected = stableStringify(record.manifest);
      if (path.dirname(path.resolve(dir)) !== root || !record.validation.ok || manifestIn(dir) === expected) continue;
      const base = path.basename(dir);
      const own = fs.readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && (e.name.startsWith(`${base}+`) || e.name.startsWith('.replaced-')))
        .map((e) => path.join(root, e.name)).filter((d) => isUnused(name, d) && manifestIn(d) === expected)
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      if (!own) continue;
      db.run('UPDATE capabilities SET dir = ? WHERE name = ? AND version = ?', [own, name, version]);
      added.push({ name, version, dir: own, at: now });
      logger.warn(`Capability ${name} ${version}: an installation was interrupted and had left other files in its place. `
        + `Its own files are in use again (${own}).`);
    }
    if (added.length > 0) settings.set(REPAIRS, [...repairs, ...added].slice(-20));
    return [...repairs, ...added];
  }

  async function loadAll() {
    try {
      repairFolders();
    } catch (err) {
      logger.error(`The folders of the capabilities could not be checked: ${errorMessage(err)}`);
    }
    for (const dir of builtinDirs(paths.builtinCapabilitiesDir)) {
      try {
        await installBuiltin(dir);
      } catch (err) {
        logger.error(`Built-in capability ${path.basename(dir)} could not be installed: ${errorMessage(err)}`, { dir });
      }
    }
    const names = db.all('SELECT DISTINCT name FROM capabilities ORDER BY name').map((row) => String(row.name));
    for (const name of names) {
      const record = current(name);
      // `failed` with a good report means that loading failed earlier, e.g. because a disk was not mounted: try again.
      if (!record || record.status === 'disabled' || !record.validation.ok) continue;
      try {
        registerRuntime(record);
        for (const notice of saveWorkflows(record, 'load', { continues: true })) logger.warn(`Capability ${name}: ${notice}`);
        if (record.status !== 'active') setStatus(record, 'active');
      } catch (err) {
        unregisterRuntime(record);
        setStatus(record, 'failed');
        logger.error(`Capability ${name} ${record.version} could not be loaded: ${errorMessage(err)}`, {
          dir: record.dir,
        });
      }
    }
  }

  return {
    loadAll: () => exclusive(loadAll),
    /** Every version of every capability, by name, newest version first. */
    list() {
      return db.all('SELECT * FROM capabilities').map(toRecord)
        .sort((a, b) => (a.name === b.name ? compareVersions(b.version, a.version) : a.name < b.name ? -1 : 1));
    },
    get: current,
    installFromDir: (dir, options) => exclusive(() => install(dir, options)),
    disable(name) {
      const record = requireCurrent(name);
      if (record.status === 'disabled') return;
      db.tx(() => {
        const startAgain = ownWorkflows(name).filter((workflow) => workflow.enabled).map((workflow) => workflow.id);
        saveRecord({ ...record, status: 'disabled', origin: { ...record.origin, startAgain } });
        for (const id of startAgain) getServices().workflows.setEnabled(id, false);
      });
      unregisterRuntime(record);
    },
    enable: (name) => exclusive(async () => {
      const record = requireCurrent(name);
      if (record.status === 'active') return;
      if (!record.validation.ok) {
        throw new ConflictError(
          `Capability ${name} ${record.version} did not pass its checks. Install a fixed version.`,
          { name, report: record.validation },
        );
      }
      await activate(record, { workflowMode: 'enable' });
    }),
    rollback: (name) => exclusive(async () => {
      const now = requireCurrent(name);
      const target = rollbackTarget(now);
      if (!target) throw new ConflictError(`Capability ${name} has no earlier version to go back to.`, { name });
      const record = await activate(target, { isRollback: true });
      logger.info(`Capability ${name} rolled back from ${now.version} to ${record.version}`);
      return record;
    }),
    rollbackVersion(name) {
      const now = current(name);
      return (now && rollbackTarget(now)?.version) ?? null;
    },
    repairFolders,
    /** Deletes all versions. Data the capability stored (`<home>/capability-data/<name>`) is kept. */
    remove(name) {
      const [record] = versionsOf(name);
      if (!record) throw new NotFoundError(`capability ${name}`, { name });
      db.tx(() => {
        for (const workflow of ownWorkflows(name)) getServices().workflows.remove(workflow.id);
        db.run('DELETE FROM capabilities WHERE name = ?', [name]);
      });
      unregisterRuntime(record);
      const dir = path.join(paths.capabilitiesDir, name);
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (err) {
        logger.warn(`Capability ${name} is removed, but its files could not be deleted: ${errorMessage(err)}`, { dir });
      }
    },
    invokeTool,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Child process
 * ---------------------------------------------------------------------------------------------- */

/**
 * Run host.js once and return the result of the tool.
 * @param {HostRequest} request
 * @returns {Promise<unknown>}
 */
async function callHost({ dir, entry, label, tool, probe, input, workspace, dataDir, timeoutMs, signal }) {
  let stdin;
  try {
    stdin = JSON.stringify({ dir, entry, tool, probe, input, context: { workspace, dataDir } });
  } catch (err) {
    throw new ValidationError(`The input for ${label} cannot be sent as JSON: ${errorMessage(err)}`);
  }
  // Collected here instead of by runCommand: a chatty tool must not use up the room for the result line.
  let stdout = '';
  let stderr = '';
  const run = await runCommand({
    cmd: process.execPath,
    args: ['--max-old-space-size=512', HOST_FILE],
    cwd: dir,
    stdin,
    timeoutMs,
    signal,
    maxOutputBytes: 1_000,
    onOutput(chunk, stream) {
      if (stream === 'stderr') stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS);
      else stdout += chunk;
      if (stdout.length > MAX_RESULT_CHARS) {
        throw new ForgeError(`${label} produced more than ${MAX_RESULT_CHARS / 1024 / 1024} MB of output.`, {
          code: 'E_CAPABILITY_TOOL', details: { tool: label },
        });
      }
    },
  });
  if (run.spawnFailed) stderr = run.stderr;
  const details = { tool: label, exitCode: run.code, signal: run.signal, stderr };
  if (run.timedOut) throw new TimeoutError(`${label} did not finish within ${timeoutMs} ms and was stopped.`, details);

  const outcome = parseResult(stdout);
  if (!outcome) {
    const how = run.signal ? `was ended by ${run.signal}` : `exited with code ${run.code}`;
    const last = tail(stderr.trim(), 600);
    throw new ForgeError(`${label} ${how} without returning a result.${last ? ` Last output: ${last}` : ''}`, {
      code: 'E_CAPABILITY_TOOL', details,
    });
  }
  if (!outcome.ok) {
    throw new ForgeError(`${label} failed: ${outcome.error.message}`, {
      code: 'E_CAPABILITY_TOOL', details: { ...details, errorName: outcome.error.name },
    });
  }
  return outcome.result;
}

/**
 * Find the result line. Native code or grandchildren may have written other text to stdout around it.
 * @param {string} stdout
 * @returns {{ ok: true, result: unknown } | { ok: false, error: { name: string, message: string } } | null}
 */
function parseResult(stdout) {
  const start = stdout.lastIndexOf(RESULT_MARKER);
  if (start === -1) return null;
  const [line] = stdout.slice(start + RESULT_MARKER.length).split('\n', 1);
  const outcome = safeJsonParse(line, /** @type {any} */ (null));
  if (outcome?.ok === true) return outcome;
  return typeof outcome?.error?.message === 'string' ? outcome : null;
}

/* ------------------------------------------------------------------------------------------------
 * Checks
 * ---------------------------------------------------------------------------------------------- */

/**
 * Syntax check of the entry module.
 * @param {string} dir @param {string} entry @param {string} scratch @param {AbortSignal} [signal]
 */
async function checkEntry(dir, entry, scratch, signal) {
  const file = resolveInside(dir, entry);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new ValidationError(`The entry file ${entry} does not exist.`);
  }
  // `node --check` accepts broken ES modules (exit code 0) when nothing says that a .js file is one. The extension
  // of this copy does.
  const copy = path.join(scratch, 'entry.mjs');
  await fsp.copyFile(file, copy);
  const args = ['--check', copy];
  const result = await runCommand({ cmd: process.execPath, args, cwd: scratch, timeoutMs: 30_000, signal });
  if (result.code !== 0) {
    const output = tail(result.output.replaceAll(copy, entry), DETAIL_CHARS);
    throw new ValidationError(`${entry} has a syntax error:\n${output}`);
  }
  return `${entry} parses`;
}

/**
 * Load the entry module and compare its tools with the declared ones.
 * @param {CapabilityManifest} manifest @param {string} entry
 * @param {string} scratch @param {string} snapshot @param {AbortSignal} [signal]
 */
async function checkExports(manifest, entry, scratch, snapshot, signal) {
  const dir = path.join(scratch, 'probe');
  await copyDir(snapshot, dir);
  const names = await callHost({
    dir, entry, probe: true, label: entry, workspace: null, dataDir: scratch, timeoutMs: PROBE_TIMEOUT_MS, signal,
  });
  const missing = (manifest.tools ?? []).filter((t) => !(/** @type {string[]} */ (names)).includes(t.name));
  if (missing.length > 0) {
    throw new ValidationError(`${entry} does not export the declared tools: ${missing.map((t) => t.name).join(', ')}.`);
  }
  return `${entry} loads and exports every declared tool`;
}

/** @param {{ name: string, version: string }} manifest @param {Report} report */
function installError({ name, version }, report) {
  const failed = report.checks.filter((c) => !c.ok).map((c) => ({ path: c.name, message: c.detail }));
  const summary = failed.map((f) => `${f.path}: ${f.message}`).join('; ');
  const message = `Capability ${name} ${version} was not installed. ${summary}`;
  return new ValidationError(message, failed, { name, version, report });
}

/* ------------------------------------------------------------------------------------------------
 * Files
 * ---------------------------------------------------------------------------------------------- */

/** @param {string} dir @returns {CapabilityManifest} */
function readManifest(dir) {
  const file = path.join(dir, CAPABILITY_FILE);
  /** @type {{ path: string, message: string }[]} */
  let errors;
  try {
    const manifest = parseJsonFile(file);
    errors = validateCapabilityManifest(manifest).errors;
    if (errors.length === 0) return /** @type {CapabilityManifest} */ (manifest);
  } catch (err) {
    errors = [{ path: '', message: err.code === 'ENOENT' ? 'the file does not exist' : errorMessage(err) }];
  }
  const detail = errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)).join('; ');
  /** @type {Report} */
  const report = { ok: false, checks: [{ name: 'manifest', ok: false, detail }] };
  throw new ValidationError(`Invalid capability manifest ${file}: ${detail}`, errors, { file, report });
}

/** @param {string} dir @param {CapabilityManifest} manifest @returns {WorkflowDefinition[]} */
function readWorkflows(dir, manifest) {
  return (manifest.workflows ?? []).map((file) => {
    let definition;
    try {
      definition = parseJsonFile(resolveInside(dir, file));
    } catch (err) {
      throw new ValidationError(`Cannot read the workflow file ${file}: ${errorMessage(err)}`);
    }
    assertValid({
      type: 'object',
      required: ['id', 'name', 'steps'],
      properties: { id: { type: 'string', minLength: 1 }, name: { type: 'string' }, steps: { type: 'array' } },
    }, definition, `workflow file ${file}`);
    return definition;
  });
}

/** @param {string} file @returns {any} */
function parseJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/**
 * `data` is where a capability developed in place keeps runtime data; deeper folders of that name are sources.
 * @param {string} rel
 */
function isInstalledFile(rel) {
  const name = path.posix.basename(rel);
  return name !== 'node_modules' && name !== '.git' && rel !== 'data';
}

/**
 * Without a package.json, Node looks for one in the parent folders, so whether `.js` means ES module would depend on
 * where the data directory happens to be.
 * @param {string} dir
 */
async function ensurePackageJson(dir) {
  const file = path.join(dir, 'package.json');
  if (fs.existsSync(file)) return;
  await fsp.writeFile(file, `${JSON.stringify({ private: true, type: 'module' }, null, 2)}\n`);
}

/** Fingerprint of names and contents, or null when the directory does not exist. @param {string} dir */
async function hashDir(dir) {
  if (!fs.existsSync(dir)) return null;
  const hash = createHash('sha256');
  for (const rel of await listFiles(dir, { ignore: [] })) {
    const content = await fsp.readFile(path.join(dir, rel));
    hash.update(`${JSON.stringify(rel)} ${content.length}\n`).update(content);
  }
  return hash.digest('hex');
}

/**
 * Put the files into a new folder below `root`: `<version>`, or `<version>_2` and so on when that is taken.
 * @param {string} source @param {string} root @param {string} version
 * @returns {Promise<string>} the folder
 */
async function placeFiles(source, root, version) {
  const incoming = path.join(root, `.incoming-${randomBytes(6).toString('hex')}`);
  try {
    await copyDir(source, incoming);
    for (let n = 1; ; n++) {
      const target = path.join(root, n === 1 ? version : `${version}_${n}`);
      if (fs.existsSync(target)) continue;
      try {
        await renameWithRetry(incoming, target);
        return target;
      } catch (err) {
        if (!fs.existsSync(target)) throw err; // otherwise another process was quicker
      }
    }
  } catch (err) {
    await removeQuietly(incoming);
    throw new ForgeError(`Cannot write the capability to ${path.join(root, version)}: ${errorMessage(err)}`, {
      code: 'E_CAPABILITY_FILES', details: { dir: root }, cause: err,
    });
  }
}

/**
 * Leftovers only cost disk space; failing to delete them must not fail an operation that is done.
 * @param {string} dir
 */
async function removeQuietly(dir) {
  await removeDir(dir).catch(() => {});
}

/** @param {string} root @returns {string[]} directories below `root` that hold a capability */
function builtinDirs(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).sort().map((name) => path.join(root, name))
    .filter((dir) => fs.existsSync(path.join(dir, CAPABILITY_FILE)));
}

/* ------------------------------------------------------------------------------------------------
 * Small helpers
 * ---------------------------------------------------------------------------------------------- */

/** @param {any} row @returns {CapabilityRecord} */
function toRecord(row) {
  return {
    name: row.name,
    version: row.version,
    kind: row.kind,
    dir: row.dir,
    manifest: JSON.parse(row.manifest),
    status: row.status,
    origin: safeJsonParse(row.origin, {}),
    validation: safeJsonParse(row.validation, { ok: false, checks: [] }),
    installedAt: row.installed_at,
  };
}

/** @param {CapabilityManifest} manifest @param {string} name @returns {CapabilityToolSpec} */
function findTool(manifest, name) {
  const spec = manifest.tools?.find((t) => t.name === name);
  if (!spec) {
    throw new NotFoundError(`tool ${name} of capability ${manifest.name}`, { capability: manifest.name, tool: name });
  }
  return spec;
}

/** @param {CapabilityToolSpec} spec @param {unknown} input @param {string} label @returns {unknown} */
function prepareInput(spec, input, label) {
  const value = applyDefaults(spec.inputSchema, input === undefined ? {} : input);
  assertValid(spec.inputSchema, value, `input for ${label}`);
  return value;
}

/** Who a capability belongs to: AutoForge, one project, or whoever installs folders by hand.
 * @param {CapabilityRecord['origin']} origin */
function originKey(origin) {
  return origin.builtIn ? 'builtin' : origin.projectId ? `project ${origin.projectId}` : 'folder';
}

/** @param {string} name */
const sourceOf = (name) => `capability:${name}`;

/** @param {string} text @param {number} max */
function tail(text, max) {
  return text.length <= max ? text : `…${text.slice(-max)}`;
}

/** @param {AbortSignal} [signal] */
function throwIfAborted(signal) {
  if (signal?.aborted) throw new CancelledError('The installation of the capability was cancelled.');
}

// @ts-check
/**
 * The formats of `capability.json` and `blueprint.json`: JSON Schemas for the structure, plus the semantic rules a
 * schema cannot express. Messages are written for whoever fixes the manifest, which is often a language model.
 */
import { isLocalName } from '../core/netguard.js';
import { patternProblem } from '../core/safe-pattern.js';
import { validate } from '../core/schema-validate.js';
import { RESEARCH_ASKS, RESEARCH_FIELDS, ROLES } from './roles.js';

/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').ValidationIssue} ValidationIssue */
/** @typedef {import('../types.js').ValidationResult} ValidationResult */
/** @typedef {import('../types.js').CapabilityManifest} CapabilityManifest */
/** @typedef {import('../types.js').BlueprintManifest} BlueprintManifest */
/** @typedef {(path: string, message: string) => void} Report */

export const CAPABILITY_FILE = 'capability.json';
export const BLUEPRINT_FILE = 'blueprint.json';

/** Starts the one stdout line of the capability host (host.js) that carries the result. */
export const RESULT_MARKER = '@@FORGE_RESULT@@';

/** Executables a manifest may start. The command policy still applies on top of this. */
export const MANIFEST_COMMANDS = Object.freeze(['node', 'npm', 'npx', 'python', 'python3']);

const MAX_TIMEOUT_MS = 3_600_000;

/** @type {JsonSchema} */
const TEXT = { type: 'string', pattern: '\\S' };
/** @type {JsonSchema} */
const TEXT_LIST = { type: 'array', items: TEXT };
/** @type {JsonSchema} */
const ARGS = { type: 'array', items: { type: 'string' } };
/** @type {JsonSchema} */
const ENV = { type: 'object', additionalProperties: { type: 'string' } };
/** @type {JsonSchema} */
const TIMEOUT = { type: 'integer', minimum: 1, maximum: MAX_TIMEOUT_MS };
/** @type {JsonSchema} */
const SCHEMA_OBJECT = { type: 'object', description: 'a JSON Schema' };

/** What a tool is for. @type {JsonSchema} */
const OFFERS = {
  type: 'object',
  required: ['role', 'goodFor', 'hosts', 'contract'],
  additionalProperties: false,
  properties: {
    role: { enum: Object.keys(ROLES) },
    goodFor: { type: 'array', minItems: 1, items: { enum: [...RESEARCH_FIELDS] } },
    asks: { enum: [...RESEARCH_ASKS] },
    hosts: { type: 'array', maxItems: 50, items: TEXT },
    contract: TEXT,
    limits: {
      type: 'object',
      additionalProperties: false,
      properties: {
        pauseMs: { type: 'integer', minimum: 0, maximum: MAX_TIMEOUT_MS },
        perDay: { type: 'integer', minimum: 1 },
      },
    },
  },
};

/**
 * Unknown properties are refused: a misspelt optional one (`selfchecks`) would otherwise skip a check silently.
 * @type {JsonSchema}
 */
export const CAPABILITY_MANIFEST_SCHEMA = {
  type: 'object',
  required: ['name', 'version', 'kind', 'description'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    name: TEXT,
    version: TEXT,
    kind: { enum: ['tool', 'blueprint', 'workflow'] },
    title: { type: 'string' },
    description: TEXT,
    keywords: TEXT_LIST,
    entry: TEXT,
    tools: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['name', 'description', 'inputSchema'],
        additionalProperties: false,
        properties: {
          name: TEXT,
          description: TEXT,
          inputSchema: SCHEMA_OBJECT,
          risk: { enum: ['safe', 'write', 'exec', 'network'] },
          timeoutMs: TIMEOUT,
          offers: OFFERS,
        },
      },
    },
    workflows: { type: 'array', minItems: 1, items: TEXT },
    blueprint: TEXT,
    test: {
      type: 'object',
      required: ['cmd', 'args'],
      additionalProperties: false,
      properties: { cmd: TEXT, args: ARGS, timeoutMs: TIMEOUT },
    },
    selfcheck: {
      type: 'array',
      items: {
        type: 'object',
        required: ['tool', 'input'],
        additionalProperties: false,
        properties: { tool: TEXT, input: {}, expect: SCHEMA_OBJECT },
      },
    },
  },
};

/**
 * Extra top-level properties are tolerated here: every property that matters for safety is required or lives in an
 * object that is closed.
 * @type {JsonSchema}
 */
export const BLUEPRINT_MANIFEST_SCHEMA = {
  type: 'object',
  required: [
    'name', 'version', 'title', 'description', 'keywords', 'templateDir', 'configFile', 'configSchema',
    'customization', 'verify', 'run',
  ],
  properties: {
    name: TEXT,
    version: TEXT,
    title: TEXT,
    description: TEXT,
    keywords: { type: 'array', minItems: 1, items: TEXT },
    templateDir: TEXT,
    configFile: TEXT,
    configSchema: SCHEMA_OBJECT,
    customization: {
      type: 'object',
      required: ['guidance'],
      additionalProperties: false,
      properties: { guidance: TEXT, editableFiles: TEXT_LIST, noInvent: TEXT_LIST },
    },
    verify: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['name', 'cmd', 'args'],
        additionalProperties: false,
        properties: { name: TEXT, cmd: TEXT, args: ARGS, timeoutMs: TIMEOUT, env: ENV },
      },
    },
    run: {
      type: 'object',
      required: ['cmd', 'args', 'portEnv', 'defaultPort', 'healthPath'],
      additionalProperties: false,
      properties: {
        cmd: TEXT,
        args: ARGS,
        env: ENV,
        portEnv: TEXT,
        defaultPort: { type: 'integer', minimum: 1, maximum: 65_535 },
        healthPath: TEXT,
      },
    },
    docs: TEXT_LIST,
  },
};

/**
 * Structure of a JSON Schema. It refers to itself for nested schemas; unknown keywords are allowed because models add
 * annotations such as `format` or `examples`.
 * @type {Record<string, JsonSchema>}
 */
const META_PROPERTIES = {
  type: {},
  required: { type: 'array', items: { type: 'string' } },
  enum: { type: 'array' },
  pattern: { type: 'string' },
  minLength: { type: 'number' },
  maxLength: { type: 'number' },
  minimum: { type: 'number' },
  maximum: { type: 'number' },
  minItems: { type: 'number' },
  maxItems: { type: 'number' },
};
/** @type {JsonSchema} */
const META_SCHEMA = { type: 'object', properties: META_PROPERTIES };
META_PROPERTIES.properties = { type: 'object', additionalProperties: META_SCHEMA };
META_PROPERTIES.items = META_SCHEMA;
META_PROPERTIES.anyOf = { type: 'array', minItems: 1, items: META_SCHEMA };
META_PROPERTIES.oneOf = { type: 'array', minItems: 1, items: META_SCHEMA };

const SCHEMA_TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];

/**
 * Check the content of a `capability.json`.
 * @param {unknown} obj
 * @returns {ValidationResult}
 */
export function validateCapabilityManifest(obj) {
  const result = validate(CAPABILITY_MANIFEST_SCHEMA, obj);
  if (!result.ok) return result;
  const manifest = /** @type {CapabilityManifest} */ (obj);
  return collect((report) => {
    checkIdentity(manifest, report);
    if (manifest.kind === 'tool') checkToolKind(manifest, report);
    else {
      for (const key of /** @type {const} */ (['entry', 'tools', 'selfcheck'])) {
        if (manifest[key] !== undefined) report(key, 'is only allowed for kind "tool"');
      }
    }
    if (manifest.kind === 'workflow') {
      if (!manifest.workflows) report('workflows', 'is required for kind "workflow"');
    } else if (manifest.workflows) report('workflows', 'is only allowed for kind "workflow"');
    if (manifest.kind === 'blueprint') {
      if (!manifest.blueprint) report('blueprint', 'is required for kind "blueprint"');
    } else if (manifest.blueprint) report('blueprint', 'is only allowed for kind "blueprint"');

    manifest.workflows?.forEach((file, i) => {
      checkPath(file, `workflows.${i}`, report);
      if (!/\.json$/i.test(file)) report(`workflows.${i}`, 'must be a .json file');
    });
    if (manifest.blueprint) {
      checkPath(manifest.blueprint, 'blueprint', report);
      if (manifest.blueprint.split('/').at(-1) !== BLUEPRINT_FILE) {
        report('blueprint', `must point at a file named ${BLUEPRINT_FILE}`);
      }
    }
    if (manifest.test) checkCommand(manifest.test.cmd, 'test.cmd', report);
  });
}

/**
 * Check the content of a `blueprint.json`.
 * @param {unknown} obj
 * @returns {ValidationResult}
 */
export function validateBlueprintManifest(obj) {
  const result = validate(BLUEPRINT_MANIFEST_SCHEMA, obj);
  if (!result.ok) return result;
  const manifest = /** @type {BlueprintManifest} */ (obj);
  return collect((report) => {
    checkIdentity(manifest, report);
    checkPath(manifest.templateDir, 'templateDir', report);
    checkPath(manifest.configFile, 'configFile', report);
    checkSchema(manifest.configSchema, 'configSchema', report);
    const { editableFiles = [], noInvent = [] } = manifest.customization;
    editableFiles.forEach((file, i) => checkPath(file, `customization.editableFiles.${i}`, report));
    noInvent.forEach((entry, i) => {
      // `*` stands for every element of a list, as the builder's noInvent check understands it.
      if (!/^[A-Za-z0-9_$-]+(\.([A-Za-z0-9_$-]+|\*))*$/.test(entry)) {
        report(`customization.noInvent.${i}`, 'must be a dotted config path such as "business.phone" or '
          + `"items.*.price", got "${entry}"`);
      }
    });
    manifest.verify.forEach((command, i) => checkCommand(command.cmd, `verify.${i}.cmd`, report));
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(manifest.run.portEnv)) {
      report('run.portEnv', `must be an environment variable name such as "PORT", got "${manifest.run.portEnv}"`);
    }
    if (!/^\/(?!\/)\S*$/.test(manifest.run.healthPath)) {
      report('run.healthPath', `must be a URL path starting with "/", got "${manifest.run.healthPath}"`);
    }
    manifest.docs?.forEach((file, i) => checkPath(file, `docs.${i}`, report));
  });
}

/**
 * Order two `x.y.z` versions numerically. `x.y.z+n` is the n-th copy of files that a later `x.y.z` replaced; it is
 * older than `x.y.z` itself.
 * @param {string} a
 * @param {string} b
 * @returns {number} negative when `a` is older, 0 when equal, positive when `a` is newer
 */
export function compareVersions(a, b) {
  const parts = (/** @type {string} */ version) => {
    const [numbers, copy] = version.split('+');
    return [...numbers.split('.').map(Number), copy === undefined ? Number.MAX_SAFE_INTEGER : Number(copy)];
  };
  const [left, right] = [parts(a), parts(b)];
  const i = left.findIndex((value, index) => value !== right[index]);
  return i === -1 ? 0 : left[i] - right[i];
}

/** @param {(report: Report) => void} run @returns {ValidationResult} */
function collect(run) {
  /** @type {ValidationIssue[]} */
  const errors = [];
  run((path, message) => errors.push({ path, message }));
  return { ok: errors.length === 0, errors };
}

/** @param {{ name: string, version: string }} manifest @param {Report} report */
function checkIdentity({ name, version }, report) {
  if (!/^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/.test(name)) {
    report('name', 'must be 2 to 40 lowercase letters, digits and dashes, and not start or end with a dash, '
      + `got "${name}"`);
  } else if (/^(con|prn|aux|nul|com\d|lpt\d)$/.test(name)) {
    report('name', `"${name}" is a reserved device name on Windows; choose another name`); // it names a directory
  }
  if (!/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(version)) {
    report('version', `must be a version such as "1.0.0" (major.minor.patch, digits only), got "${version}"`);
  }
}

/** @param {CapabilityManifest} manifest @param {Report} report */
function checkToolKind(manifest, report) {
  if (!manifest.entry) report('entry', 'is required for kind "tool"');
  else {
    checkPath(manifest.entry, 'entry', report);
    if (!/\.m?js$/.test(manifest.entry)) report('entry', 'must be an ES module (.js or .mjs)');
  }
  if (!manifest.tools) report('tools', 'is required for kind "tool"');
  const names = new Set();
  manifest.tools?.forEach((tool, i) => {
    if (!/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/.test(tool.name)) {
      report(`tools.${i}.name`, 'must start with a lowercase letter and contain only lowercase letters, digits, dashes '
        + `and single dots between them, got "${tool.name}"`);
    }
    if (names.has(tool.name)) report(`tools.${i}.name`, `duplicate tool name "${tool.name}"`);
    names.add(tool.name);
    checkSchema(tool.inputSchema, `tools.${i}.inputSchema`, report);
    if (tool.offers) checkOffer(tool, tool.offers, `tools.${i}`, report);
  });
  manifest.selfcheck?.forEach((selfcheck, i) => {
    if (!names.has(selfcheck.tool)) report(`selfcheck.${i}.tool`, `there is no tool named "${selfcheck.tool}"`);
    if (selfcheck.expect) checkSchema(selfcheck.expect, `selfcheck.${i}.expect`, report);
  });
}

/** A name such as "api.example.org". The last part begins with a letter, which an address made of numbers never does. */
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * A tool with a role is used without a person watching, so it has to say exactly what it may reach.
 * @param {import('../types.js').CapabilityToolSpec} tool @param {import('../types.js').ToolOffer} offer
 * @param {string} path @param {Report} report
 */
function checkOffer({ risk, timeoutMs = 0, inputSchema }, { role, hosts, contract, asks }, path, report) {
  const { input, risks, maxTimeoutMs } = ROLES[role];
  if (asks && role !== 'research.search') {
    report(`${path}.offers.asks`, `is only for the role research.search, not for ${role}`);
  }
  hosts.forEach((host, i) => {
    if (!HOST_NAME.test(host) || isLocalName(new URL(`https://${host}/`))) {
      report(`${path}.offers.hosts.${i}`, 'must be the plain name of a public host in lower case, such as "api.example.org", '
        + `without https://, port, path or *, got "${host}"`);
    }
  });
  checkPath(contract, `${path}.offers.contract`, report);
  if (!/\.json$/.test(contract)) report(`${path}.offers.contract`, 'must be a .json file');
  const needed = hosts.length > 0 ? 'network' : 'safe';
  if (risk !== needed || !risks.includes(risk)) {
    report(`${path}.risk`, `must be "${needed}" for a tool with a role that asks ${hosts.length > 0 ? 'hosts' : 'no host'}`);
  }
  if (timeoutMs > maxTimeoutMs) report(`${path}.timeoutMs`, `must be at most ${maxTimeoutMs} for the role ${role}`);
  // What is not always part of the question cannot be required. A check is asked with any of its fields.
  const always = input.required?.length ? input.required : Object.keys(input.properties ?? {});
  const missing = (inputSchema.required ?? []).filter((name) => !always.includes(name));
  if (missing.length > 0) {
    report(`${path}.inputSchema.required`, `may only have ${always.join(', ')} for the role ${role}, got ${missing.join(', ')}`);
  }
}

/**
 * Paths in manifests are relative POSIX paths. `resolveInside` still guards every use (links, Windows names).
 * @param {string} value @param {string} path @param {Report} report
 */
function checkPath(value, path, report) {
  if (value.includes('\\')) report(path, 'must use forward slashes');
  else if (value.includes('\0') || value.trim() === '') report(path, 'must be a file path');
  else if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) report(path, 'must be a relative path');
  else if (value.split('/').includes('..')) report(path, 'must not contain ".."');
}

/** @param {string} cmd @param {string} path @param {Report} report */
function checkCommand(cmd, path, report) {
  if (!MANIFEST_COMMANDS.includes(cmd)) report(path, `must be one of ${MANIFEST_COMMANDS.join(', ')}, got "${cmd}"`);
}

/**
 * A broken schema would otherwise surface only when a tool is called or a config is generated.
 * @param {unknown} schema @param {string} path @param {Report} report
 */
function checkSchema(schema, path, report) {
  const { ok, errors } = validate(META_SCHEMA, schema);
  if (!ok) {
    for (const issue of errors) report(issue.path ? `${path}.${issue.path}` : path, issue.message);
    return;
  }
  walkSchema(schema, path, report);
}

/** @param {any} schema structurally valid @param {string} path @param {Report} report */
function walkSchema(schema, path, report) {
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.length === 0 || types.some((/** @type {unknown} */ t) => !SCHEMA_TYPES.includes(String(t)))) {
      report(`${path}.type`, `must be one of ${SCHEMA_TYPES.join(', ')} (or a list of them)`);
    }
  }
  if (schema.pattern !== undefined) {
    const problem = isPattern(schema.pattern)
      ? patternProblem(schema.pattern) : `is not a valid regular expression: ${JSON.stringify(schema.pattern)}`;
    if (problem) report(`${path}.pattern`, problem);
  }
  for (const [key, sub] of Object.entries(schema.properties ?? {})) {
    walkSchema(sub, `${path}.properties.${key}`, report);
  }
  if (schema.items) walkSchema(schema.items, `${path}.items`, report);
  for (const key of ['anyOf', 'oneOf']) {
    schema[key]?.forEach((/** @type {unknown} */ sub, /** @type {number} */ i) => {
      walkSchema(sub, `${path}.${key}.${i}`, report);
    });
  }
  const extra = schema.additionalProperties;
  if (extra === undefined || typeof extra === 'boolean') return;
  checkSchema(extra, `${path}.additionalProperties`, report);
}

/** Same leniency as the validator: Unicode mode first, then legacy mode. @param {string} source */
function isPattern(source) {
  return ['u', ''].some((flags) => {
    try {
      return Boolean(new RegExp(source, flags));
    } catch {
      return false;
    }
  });
}

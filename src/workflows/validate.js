// @ts-check
/**
 * Validation of workflow definitions: the structure of every step type plus the rules a schema cannot express
 * (unique ids, valid cron expressions, templates that only refer to values that exist at that point).
 *
 * The messages are read by people and fed back to language models, so each one says how to fix the problem.
 */
import { nextCronTime } from '../core/cron.js';
import { ValidationError, errorMessage } from '../core/errors.js';
import { applyDefaults, validate } from '../core/schema-validate.js';
import { evaluateCondition, renderString } from '../core/template.js';
import { isPlainObject } from '../core/util.js';

/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').ValidationIssue} ValidationIssue */
/** @typedef {import('../types.js').ValidationResult} ValidationResult */

/**
 * Names that templates may use at one point of the workflow.
 * @typedef {{ steps: Set<string>, vars: Set<string>, locals: Set<string> }} Visible
 */

const MAX_STEPS = 200;
const MAX_NESTING = 5;
const MAX_ERRORS = 50;
const MAX_VALUE_DEPTH = 100;
const DAY_MS = 86_400_000;
/** Any fixed instant works: it only serves to find out whether a cron expression ever fires. */
const CRON_REFERENCE = Date.UTC(2024, 0, 1);

/** Root names the interpreter provides; a `foreach` variable must not hide them. */
const ROOTS = ['inputs', 'steps', 'vars', 'run', 'now'];
const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** @type {JsonSchema} */
const TEXT = { type: 'string', minLength: 1 };
/** @type {JsonSchema} */
const ROLE = { enum: ['plan', 'code', 'review', 'fast', 'chat'] };
/** @type {JsonSchema} */
const TEXT_LIST = { type: 'array', items: { type: 'string' } };
/** @type {JsonSchema} */
const ANY_OBJECT = { type: 'object' };
/** @type {JsonSchema} */
const STEP_LIST = { type: 'array' };
/** @type {JsonSchema} */
const WORKFLOW_ID = { type: 'string', pattern: '^[a-z][a-z0-9-]{1,48}$' };
/** @type {JsonSchema} */
const TOOL_NAME = { type: 'string', pattern: '^[a-z0-9][a-z0-9_.-]*$' };

/** Fields shared by all step types. @type {Record<string, JsonSchema>} */
const STEP_BASE = {
  id: { type: 'string', pattern: '^[a-z][a-z0-9_]*$' },
  type: { type: 'string' },
  name: { type: 'string' },
  if: {},
  continueOnError: { type: 'boolean' },
};

/** @param {string[]} required @param {Record<string, JsonSchema>} properties @returns {JsonSchema} */
function stepSchema(required, properties) {
  return {
    type: 'object',
    required: ['id', ...required],
    properties: { ...STEP_BASE, ...properties },
    additionalProperties: false,
  };
}

/** @type {Record<string, JsonSchema>} */
const STEP_SCHEMAS = {
  llm: stepSchema(['prompt'], { role: ROLE, system: { type: 'string' }, prompt: TEXT, json: ANY_OBJECT }),
  agent: stepSchema(['goal'], {
    goal: TEXT,
    tools: { type: 'array', items: TOOL_NAME },
    role: ROLE,
    maxSteps: { type: 'integer', minimum: 1, maximum: 100 },
    workspace: TEXT,
  }),
  tool: stepSchema(['tool'], { tool: TOOL_NAME, input: {}, workspace: TEXT }),
  shell: stepSchema(['cmd'], {
    cmd: TEXT,
    args: TEXT_LIST,
    cwd: TEXT,
    timeoutMs: { type: 'integer', minimum: 1, maximum: DAY_MS },
    failOnNonZero: { type: 'boolean' },
  }),
  http: stepSchema(['url'], {
    method: { type: 'string' },
    url: TEXT,
    headers: { type: 'object', additionalProperties: { type: 'string' } },
    body: {},
    timeoutMs: { type: 'integer', minimum: 1, maximum: 3_600_000 },
    failOnHttpError: { type: 'boolean' },
  }),
  human: stepSchema(['kind', 'title'], {
    kind: { enum: ['approval', 'input', 'choice'] },
    title: TEXT,
    body: { type: 'string' },
    schema: ANY_OBJECT,
    options: {
      type: 'array',
      items: {
        type: 'object',
        required: ['value', 'label'],
        properties: { value: TEXT, label: TEXT },
        additionalProperties: false,
      },
    },
  }),
  branch: stepSchema(['condition', 'then'], { condition: {}, then: STEP_LIST, else: STEP_LIST }),
  foreach: stepSchema(['items', 'steps'], {
    items: {},
    as: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' },
    steps: { ...STEP_LIST, minItems: 1 },
    maxItems: { type: 'integer', minimum: 1, maximum: 1000 },
  }),
  build: stepSchema(['request'], {
    request: TEXT,
    mode: { enum: ['auto', 'blueprint', 'scratch'] },
    blueprint: TEXT,
    kind: { enum: ['app', 'capability', 'workflow'] },
    gates: {
      type: 'object',
      properties: { spec: { type: 'boolean' }, plan: { type: 'boolean' }, release: { type: 'boolean' } },
      additionalProperties: false,
    },
  }),
  research: stepSchema(['question'], {
    question: TEXT,
    depth: { enum: ['quick', 'standard', 'deep'] },
    size: { enum: ['small', 'medium', 'large'] },
    collection: TEXT,
  }),
  workflow: stepSchema(['workflow'], { workflow: WORKFLOW_ID, input: {} }),
  wait: stepSchema(['ms'], { ms: { type: 'integer', minimum: 0, maximum: 366 * DAY_MS } }),
  set: stepSchema(['values'], { values: ANY_OBJECT }),
};

/** Step fields that are not templates (or, like nested bodies and conditions, are checked separately). */
const NOT_TEMPLATED = new Set([
  'id', 'type', 'name', 'if', 'condition', 'then', 'else', 'steps', 'as', 'json', 'schema', 'tool', 'tools',
]);

/** @param {string[]} required @param {Record<string, JsonSchema>} properties @returns {JsonSchema} */
function triggerSchema(required, properties) {
  return { type: 'object', required, properties: { type: {}, ...properties }, additionalProperties: false };
}

/** @type {Record<string, JsonSchema>} */
const TRIGGER_SCHEMAS = {
  manual: triggerSchema([], {}),
  schedule: triggerSchema(['cron'], { cron: { type: 'string' }, input: ANY_OBJECT }),
  webhook: triggerSchema(['path'], {
    path: { type: 'string', pattern: '^[a-z0-9][a-z0-9/_-]*$', maxLength: 200 },
    secretRef: TEXT,
  }),
  event: triggerSchema(['event'], {
    event: { type: 'string', pattern: '^(\\*|[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*(\\.\\*)?)$' },
    where: {},
  }),
};

/** @type {JsonSchema} */
const DEFINITION_SCHEMA = {
  type: 'object',
  required: ['id', 'name', 'steps'],
  properties: {
    id: WORKFLOW_ID,
    name: TEXT,
    description: { type: 'string' },
    triggers: { type: 'array' },
    inputs: ANY_OBJECT,
    steps: { type: 'array', minItems: 1 },
    output: {},
  },
  additionalProperties: false,
};

const SCHEMA_TYPE = { enum: ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'] };

/** Schema of a JsonSchema. It refers to itself, which the validator supports for finite values. @type {JsonSchema} */
const META_SCHEMA = { type: 'object' };
META_SCHEMA.properties = {
  type: { anyOf: [SCHEMA_TYPE, { type: 'array', minItems: 1, items: SCHEMA_TYPE }] },
  properties: { type: 'object', additionalProperties: META_SCHEMA },
  required: TEXT_LIST,
  additionalProperties: { anyOf: [{ type: 'boolean' }, META_SCHEMA] },
  items: META_SCHEMA,
  enum: { type: 'array', minItems: 1 },
  minLength: { type: 'number' },
  maxLength: { type: 'number' },
  pattern: { type: 'string' },
  minimum: { type: 'number' },
  maximum: { type: 'number' },
  minItems: { type: 'number' },
  maxItems: { type: 'number' },
  anyOf: { type: 'array', minItems: 1, items: META_SCHEMA },
  oneOf: { type: 'array', minItems: 1, items: META_SCHEMA },
};

/**
 * Check a workflow definition. Never throws, whatever the value is.
 * @param {unknown} definition
 * @param {{ knownTools?: Iterable<string>, knownWorkflows?: Iterable<string> }} [options] when given, references to
 *   tools / workflows outside these names are errors
 * @returns {ValidationResult} at most 50 errors, with paths such as `steps.2.then.0.prompt`
 */
export function validateWorkflow(definition, options = {}) {
  const checker = createChecker(options);
  try {
    checker.definition(definition);
  } catch (err) {
    // Only values that cannot come from JSON (circular, extremely deep) get here.
    checker.errors.push({ path: '', message: `cannot be checked: ${errorMessage(err)}` });
  }
  return { ok: checker.errors.length === 0, errors: checker.errors.slice(0, MAX_ERRORS) };
}

/** @param {{ knownTools?: Iterable<string>, knownWorkflows?: Iterable<string> }} options */
function createChecker(options) {
  const knownTools = options.knownTools && new Set(options.knownTools);
  const knownWorkflows = options.knownWorkflows && new Set(options.knownWorkflows);
  /** @type {ValidationIssue[]} */
  const errors = [];
  /** @type {Map<string, string>} step id → path of its first use */
  const stepPaths = new Map();
  /** Declared input names; undefined when any name is acceptable. @type {Set<string> | undefined} */
  let inputNames;
  let stepCount = 0;

  /** @param {string} path @param {string} message */
  const report = (path, message) => {
    errors.push({ path, message });
  };

  /** @param {JsonSchema} schema @param {unknown} value @param {string} path */
  function structure(schema, value, path) {
    for (const issue of validate(schema, value).errors) report(joinPath(path, issue.path), issue.message);
  }

  /** @param {unknown} value */
  function checkDefinition(value) {
    structure(DEFINITION_SCHEMA, value, '');
    if (!isPlainObject(value)) return;
    if (value.inputs !== undefined) checkInputs(value.inputs);
    if (Array.isArray(value.triggers)) checkTriggers(value.triggers, value.inputs);
    /** @type {Visible} */
    const visible = { steps: new Set(), vars: new Set(), locals: new Set() };
    if (Array.isArray(value.steps)) checkBody(value.steps, 'steps', 0, visible);
    if (stepCount > MAX_STEPS) report('steps', `a workflow may have at most ${MAX_STEPS} steps, nested ones included`);
    checkTemplates(value.output, 'output', workflowNames(visible), 0);
  }

  /** @param {unknown} inputs */
  function checkInputs(inputs) {
    checkSchema(inputs, 'inputs');
    if (!isPlainObject(inputs)) return;
    if (inputs.type !== undefined && inputs.type !== 'object') {
      report('inputs.type', 'must be "object": inputs are named values');
    }
    if (isPlainObject(inputs.properties) && Object.keys(inputs.properties).length > 0) {
      inputNames = new Set(Object.keys(inputs.properties));
    }
  }

  /** @param {unknown} schema @param {string} path */
  function checkSchema(schema, path) {
    structure(META_SCHEMA, schema, path);
    checkPatterns(schema, path, 0);
  }

  /** A broken pattern would make every answer invalid, long after the workflow was saved.
   * @param {unknown} schema @param {string} path @param {number} depth */
  function checkPatterns(schema, path, depth) {
    if (!isPlainObject(schema) || depth > MAX_VALUE_DEPTH) return;
    if (typeof schema.pattern === 'string') {
      const probe = validate({ pattern: schema.pattern }, '').errors.find((e) => e.message.startsWith('schema error'));
      if (probe) report(`${path}.pattern`, probe.message.replace(/^schema error: "pattern" /, ''));
    }
    for (const key of ['items', 'additionalProperties']) checkPatterns(schema[key], `${path}.${key}`, depth + 1);
    for (const key of ['properties', 'anyOf', 'oneOf']) {
      const group = schema[key];
      if (typeof group !== 'object' || group === null) continue;
      for (const [name, item] of Object.entries(group)) checkPatterns(item, `${path}.${key}.${name}`, depth + 1);
    }
  }

  /** @param {unknown[]} triggers @param {unknown} inputs */
  function checkTriggers(triggers, inputs) {
    /** @type {Set<unknown>} */
    const webhookPaths = new Set();
    triggers.forEach((trigger, index) => {
      const path = `triggers.${index}`;
      const schema = typedSchema(trigger, TRIGGER_SCHEMAS, path, 'trigger');
      if (!schema || !isPlainObject(trigger)) return;
      structure(schema, trigger, path);
      if (trigger.type === 'schedule' && typeof trigger.cron === 'string') {
        checkSchedule(trigger.cron, trigger.input, inputs, path);
      } else if (trigger.type === 'webhook') {
        const webhookPath = String(trigger.path).replace(/\/+$/, ''); // outer slashes do not count in requests
        if (webhookPaths.has(webhookPath)) {
          report(`${path}.path`, `another webhook trigger already uses the path "${webhookPath}"`);
        }
        webhookPaths.add(webhookPath);
      } else if (trigger.type === 'event' && trigger.where !== undefined) {
        checkCondition(trigger.where, `${path}.where`, { known: ['payload'], check: () => undefined });
      }
    });
  }

  /** @param {string} cron @param {unknown} input @param {unknown} inputs @param {string} path */
  function checkSchedule(cron, input, inputs, path) {
    try {
      nextCronTime(cron, CRON_REFERENCE); // also refuses dates that never come, such as 30 February
    } catch (err) {
      report(`${path}.cron`, errorMessage(err));
    }
    if (!isPlainObject(inputs) || (input !== undefined && !isPlainObject(input))) return;
    // Nobody is there to correct the input when the schedule fires, so it has to be complete now.
    for (const issue of validate(inputs, applyDefaults(inputs, input ?? {})).errors) {
      if (issue.message.startsWith('schema error')) continue; // reported under "inputs"
      report(joinPath(`${path}.input`, issue.path), `does not fit the workflow inputs: ${issue.message}`);
    }
  }

  /**
   * @param {unknown} value @param {Record<string, JsonSchema>} schemas @param {string} path @param {string} what
   * @returns {JsonSchema | undefined}
   */
  function typedSchema(value, schemas, path, what) {
    const names = Object.keys(schemas).join(', ');
    if (!isPlainObject(value)) {
      report(path, `expected a ${what} object with a "type" (${names})`);
    } else if (typeof value.type !== 'string' || !Object.hasOwn(schemas, value.type)) {
      const found = value.type === undefined ? 'is missing' : `${JSON.stringify(value.type)} is unknown`;
      report(`${path}.type`, `the ${what} type ${found}; use one of ${names}`);
    } else {
      return schemas[value.type];
    }
    return undefined;
  }

  /** @param {unknown[]} steps @param {string} path @param {number} depth @param {Visible} visible grows step by step */
  function checkBody(steps, path, depth, visible) {
    if (depth > MAX_NESTING) {
      report(path, `steps may be nested at most ${MAX_NESTING} levels deep; move this part into its own workflow`);
      return;
    }
    for (const [index, step] of steps.entries()) {
      if (++stepCount > MAX_STEPS || errors.length >= MAX_ERRORS) return;
      checkStep(step, `${path}.${index}`, depth, visible);
    }
  }

  /** @param {unknown} step @param {string} path @param {number} depth @param {Visible} visible */
  function checkStep(step, path, depth, visible) {
    const schema = typedSchema(step, STEP_SCHEMAS, path, 'step');
    if (!isPlainObject(step)) return;
    if (schema) structure(schema, step, path);
    const id = typeof step.id === 'string' ? step.id : '';
    const earlier = stepPaths.get(id);
    if (earlier !== undefined) {
      report(`${path}.id`, `the step id "${id}" is already used at ${earlier}; ids must be unique`);
    } else if (id !== '') {
      stepPaths.set(id, path);
    }

    const names = workflowNames(visible);
    if (step.if !== undefined) checkCondition(step.if, `${path}.if`, names);
    for (const key of Object.keys(step)) {
      if (!NOT_TEMPLATED.has(key)) checkTemplates(step[key], `${path}.${key}`, names, 0);
    }
    checkStepRules(step, path);
    if (step.type === 'branch') checkBranch(step, id, path, depth, visible);
    if (step.type === 'foreach') checkForeach(step, id, path, depth, visible);
    if (step.type === 'set' && isPlainObject(step.values)) {
      for (const name of Object.keys(step.values)) {
        if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) {
          report(`${path}.values.${name}`, 'a variable name must consist of letters, digits, "_" and "-"');
        }
        visible.vars.add(name);
      }
    }
    if (id !== '') visible.steps.add(id);
  }

  /**
   * @param {Record<string, unknown>} step @param {string} id @param {string} path @param {number} depth
   * @param {Visible} visible
   */
  function checkBranch(step, id, path, depth, visible) {
    if (step.condition !== undefined) checkCondition(step.condition, `${path}.condition`, workflowNames(visible));
    // Only one side runs, so neither may refer to steps of the other.
    const sides = ['then', 'else'].map((side) => {
      const inner = copyVisible(visible, id);
      if (Array.isArray(step[side])) checkBody(step[side], `${path}.${side}`, depth + 1, inner);
      return inner;
    });
    sides.forEach((inner) => mergeVisible(visible, inner));
  }

  /**
   * @param {Record<string, unknown>} step @param {string} id @param {string} path @param {number} depth
   * @param {Visible} visible
   */
  function checkForeach(step, id, path, depth, visible) {
    const variable = typeof step.as === 'string' ? step.as : 'item';
    if (ROOTS.includes(variable) || variable === 'index') report(`${path}.as`, `"${variable}" is a reserved name`);
    if (Array.isArray(step.items)) {
      const limit = typeof step.maxItems === 'number' ? step.maxItems : 50;
      if (step.items.length > limit) report(`${path}.items`, `has ${step.items.length} items but maxItems is ${limit}`);
    } else if (typeof step.items !== 'string' || !/^\s*\{\{[^{}|]+\}\}\s*$/.test(step.items)) {
      if (step.items !== undefined) {
        report(`${path}.items`, 'must be an array or a single template such as "{{ steps.list.output }}"');
      }
    }
    const inner = copyVisible(visible, id);
    inner.locals.add(variable).add('index');
    if (Array.isArray(step.steps)) checkBody(step.steps, `${path}.steps`, depth + 1, inner);
    mergeVisible(visible, inner);
  }

  /** Rules between the fields of a single step. @param {Record<string, unknown>} step @param {string} path */
  function checkStepRules(step, path) {
    switch (step.type) {
      case 'llm':
        if (step.json !== undefined) checkSchema(step.json, `${path}.json`);
        break;
      case 'agent':
        if (Array.isArray(step.tools)) step.tools.forEach((tool, i) => checkTool(tool, `${path}.tools.${i}`));
        checkProjectReference(step.workspace, `${path}.workspace`);
        break;
      case 'tool':
        checkTool(step.tool, `${path}.tool`);
        checkProjectReference(step.workspace, `${path}.workspace`);
        break;
      case 'shell':
        checkProjectReference(step.cwd, `${path}.cwd`);
        break;
      case 'http':
        checkHttp(step, path);
        break;
      case 'human':
        checkHuman(step, path);
        break;
      case 'build':
        if (step.blueprint !== undefined && step.mode === 'scratch') {
          report(`${path}.mode`, 'a build with a "blueprint" cannot use the mode "scratch"');
        }
        break;
      case 'research':
        if (step.size !== undefined && step.depth !== 'deep') {
          report(`${path}.size`, 'only a research with the depth "deep" has a size');
        }
        break;
      case 'workflow':
        if (knownWorkflows && typeof step.workflow === 'string' && !knownWorkflows.has(step.workflow)) {
          report(`${path}.workflow`, `unknown workflow "${step.workflow}"${suggestions(knownWorkflows)}`);
        }
        break;
      default:
    }
  }

  /** @param {unknown} name @param {string} path */
  function checkTool(name, path) {
    if (knownTools && typeof name === 'string' && !knownTools.has(name)) {
      report(path, `unknown tool "${name}"${suggestions(knownTools)}`);
    }
  }

  /** @param {unknown} value @param {string} path */
  function checkProjectReference(value, path) {
    if (typeof value === 'string' && !/^project:\S/.test(value)) {
      report(path, 'must have the form "project:<slug>"; other directories are not available to workflows');
    }
  }

  /** @param {Record<string, unknown>} step @param {string} path */
  function checkHttp(step, path) {
    const method = typeof step.method === 'string' ? step.method.toUpperCase() : undefined;
    if (method !== undefined && !HTTP_METHODS.includes(method)) {
      report(`${path}.method`, `use one of ${HTTP_METHODS.join(', ')}`);
    }
    if ((method === 'GET' || method === 'HEAD') && step.body !== undefined) {
      report(`${path}.body`, `a ${method} request cannot have a body`);
    }
    if (typeof step.url === 'string' && !/^\s*(https?:\/\/|\{\{)/i.test(step.url)) {
      report(`${path}.url`, 'must start with http:// or https://');
    }
  }

  /** @param {Record<string, unknown>} step @param {string} path */
  function checkHuman(step, path) {
    if (step.schema !== undefined) checkSchema(step.schema, `${path}.schema`);
    else if (step.kind === 'input') report(`${path}.schema`, 'is required for kind "input": the schema of the answer');
    if (step.kind !== 'choice') return;
    if (!Array.isArray(step.options) || step.options.length === 0) {
      report(`${path}.options`, 'is required for kind "choice": a list of { "value", "label" }');
      return;
    }
    const values = step.options.map((option) => (isPlainObject(option) ? option.value : undefined));
    values.forEach((value, index) => {
      if (value !== undefined && values.indexOf(value) < index) {
        report(`${path}.options.${index}.value`, `the value ${JSON.stringify(value)} is used twice`);
      }
    });
  }

  /** @param {unknown} condition @param {string} path @param {Names} names */
  function checkCondition(condition, path, names) {
    try {
      evaluateCondition(/** @type {any} */ (condition), {});
    } catch (err) {
      // Template problems carry no issue list; checkTemplates reports those with an exact path.
      const [issue] = err instanceof ValidationError ? err.errors : [];
      if (issue) {
        report(joinPath(path, issue.path), `invalid condition: ${issue.message}`);
        return;
      }
    }
    checkTemplates(condition, path, names, 0);
  }

  /**
   * Check every template in a JSON-like value.
   * @param {unknown} value @param {string} path @param {Names} names @param {number} depth
   */
  function checkTemplates(value, path, names, depth) {
    if (depth > MAX_VALUE_DEPTH) {
      report(path, `is nested too deeply (more than ${MAX_VALUE_DEPTH} levels)`);
    } else if (typeof value === 'string') {
      checkText(value, path, names);
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) checkTemplates(item, `${path}.${key}`, names, depth + 1);
    }
  }

  /** @param {string} text @param {string} path @param {Names} names */
  function checkText(text, path, names) {
    if (!text.includes('{{')) return;
    /** @type {string[][]} */
    let references;
    /** @type {string} */
    let rest;
    try {
      ({ references, rest } = findReferences(text));
    } catch (err) {
      report(path, errorMessage(err));
      return;
    }
    /** @type {Set<string>} */
    const problems = new Set();
    for (const reference of references) {
      const problem =
        reference.length === 1 && !names.known.includes(reference[0])
          ? `unknown template name "${reference[0]}"; available here: ${names.known.join(', ')}`
          : names.check(reference);
      if (problem) problems.add(problem);
    }
    // `{{ steps.a.output[0] }}` is not a placeholder and would be used literally; nobody means that.
    for (const [whole, root] of rest.matchAll(/\{\{\s*([A-Za-z_]+)[^{}]*\}\}/g)) {
      if (names.known.includes(root)) {
        const shown = whole.slice(0, 80);
        problems.add(`"${shown}" is not a valid template; write a dotted path such as {{ steps.a.output.0.title }}`);
      }
    }
    for (const problem of problems) report(path, problem);
  }

  /** @typedef {{ known: string[], check: (reference: string[]) => string | undefined }} Names */

  /** @param {Visible} visible @returns {Names} */
  function workflowNames(visible) {
    return {
      known: [...ROOTS, ...visible.locals],
      check(reference) {
        const [root, name, field] = reference;
        if (reference.length === 2) {
          if (root === 'steps' && !visible.steps.has(name)) {
            return `refers to the step "${name}", which is not defined before this point`;
          }
          if (root === 'inputs' && inputNames && !inputNames.has(name)) {
            const declared = [...inputNames].join(', ');
            return `refers to the input "${name}", which "inputs" does not declare (declared: ${declared})`;
          }
          if (root === 'vars' && !visible.vars.has(name)) {
            return `refers to the variable "${name}", which no earlier "set" step defines`;
          }
          if (root === 'run' && name !== 'id') return `"run.${name}" does not exist; only run.id is available`;
        }
        if (reference.length === 3 && root === 'steps' && field !== 'output') {
          return `"steps.${name}.${field}" does not exist; the result of a step is steps.${name}.output`;
        }
        return undefined;
      },
    };
  }

  return { errors, definition: checkDefinition };
}

/**
 * Paths looked up by the templates in `text`, found by rendering against a scope that records every lookup. That
 * way this check and the real template engine can never disagree about what a placeholder is.
 * @param {string} text
 * @returns {{ references: string[][], rest: string }} each prefix of a path is listed too, shortest first
 * @throws {ValidationError} unknown filter
 */
function findReferences(text) {
  /** @type {string[][]} */
  const references = [];
  /** @param {string[]} path @returns {object} */
  const recorder = (path) =>
    new Proxy({}, {
      getOwnPropertyDescriptor(_target, key) {
        references.push([...path, String(key)]);
        return { configurable: true, enumerable: true, writable: true, value: undefined };
      },
      get: (_target, key) => (typeof key === 'string' ? recorder([...path, key]) : undefined),
    });
  return { rest: renderString(text, recorder([])), references };
}

/** @param {Visible} visible @param {string} enclosingId @returns {Visible} */
function copyVisible(visible, enclosingId) {
  const steps = new Set(visible.steps);
  if (enclosingId !== '') steps.add(enclosingId);
  return { steps, vars: new Set(visible.vars), locals: new Set(visible.locals) };
}

/**
 * Steps and variables stay available after a nested body, loop variables do not.
 * @param {Visible} into @param {Visible} from
 */
function mergeVisible(into, from) {
  for (const id of from.steps) into.steps.add(id);
  for (const name of from.vars) into.vars.add(name);
}

/** @param {Set<string>} names */
function suggestions(names) {
  const list = [...names];
  if (list.length === 0) return '; none are available';
  return `; available: ${list.slice(0, 30).join(', ')}${list.length > 30 ? ', …' : ''}`;
}

/** @param {string} base @param {string} path */
function joinPath(base, path) {
  if (base === '' || path === '') return base + path;
  return `${base}.${path}`;
}

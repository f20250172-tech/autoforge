// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateWorkflow } from '../../../src/workflows/validate.js';

/** @param {any} steps @param {Record<string, unknown>} [rest] */
const flow = (steps, rest = {}) => ({ id: 'flow', name: 'Flow', steps, ...rest });
const ok = { id: 'ok', type: 'wait', ms: 0 };
/** @param {string} prompt @param {string} [id] */
const llm = (prompt, id = 'a') => ({ id, type: 'llm', prompt });
/** @param {number} levels */
const nested = (levels) => {
  /** @type {any} */
  let step = { id: 'inner', type: 'wait', ms: 1 };
  for (let i = levels; i > 0; i--) step = { id: `level${i}`, type: 'branch', condition: { truthy: 1 }, then: [step] };
  return step;
};

/** [what, definition, expected path, expected message] @type {Array<[string, unknown, string, RegExp]>} */
const INVALID = [
  ['not an object', null, '', /object/],
  ['an array', [], '', /object/],
  ['missing name', { id: 'flow', steps: [ok] }, 'name', /missing/],
  ['bad id', { id: 'My Flow', name: 'x', steps: [ok] }, 'id', /pattern/],
  ['one-letter id', { id: 'x', name: 'x', steps: [ok] }, 'id', /pattern/],
  ['unknown top-level field', flow([ok], { step: [] }), 'step', /unexpected/],
  ['no steps', flow([]), 'steps', /at least 1/],
  ['steps not a list', flow({}), 'steps', /array/],
  ['step is not an object', flow(['x']), 'steps.0', /step object/],
  ['step without type', flow([{ id: 'a' }]), 'steps.0.type', /missing/],
  ['unknown step type', flow([{ id: 'a', type: 'email' }]), 'steps.0.type', /"email" is unknown/],
  ['step type from the prototype', flow([{ id: 'a', type: 'constructor' }]), 'steps.0.type', /unknown/],
  ['step without id', flow([{ type: 'wait', ms: 1 }]), 'steps.0.id', /missing/],
  ['bad step id', flow([{ id: 'My-Step', type: 'wait', ms: 1 }]), 'steps.0.id', /pattern/],
  ['duplicate step id', flow([ok, ok]), 'steps.1.id', /already used at steps\.0/],
  [
    'duplicate id in a nested body',
    flow([ok, { id: 'loop', type: 'foreach', items: [1], steps: [{ id: 'b', type: 'branch', condition: { truthy: 1 }, then: [], else: [ok] }] }]),
    'steps.1.steps.0.else.0.id', /already used at steps\.0/,
  ],
  ['misspelt field', flow([{ id: 'a', type: 'llm', promt: 'x' }]), 'steps.0.promt', /unexpected/],
  ['llm without prompt', flow([{ id: 'a', type: 'llm' }]), 'steps.0.prompt', /missing/],
  ['llm with unknown role', flow([{ ...llm('x'), role: 'boss' }]), 'steps.0.role', /must be one of/],
  ['llm with broken json schema', flow([{ ...llm('x'), json: { type: 'text' } }]), 'steps.0.json.type', /alternative/],
  [
    'llm with a broken pattern deep in the json schema',
    flow([{ ...llm('x'), json: { type: 'object', properties: { a: { type: 'array', items: { pattern: '(' } } } } }]),
    'steps.0.json.properties.a.items.pattern', /regular expression/,
  ],
  ['agent without goal', flow([{ id: 'a', type: 'agent' }]), 'steps.0.goal', /missing/],
  ['agent with zero steps', flow([{ id: 'a', type: 'agent', goal: 'x', maxSteps: 0 }]), 'steps.0.maxSteps', /at least 1/],
  ['agent with unknown tool', flow([{ id: 'a', type: 'agent', goal: 'x', tools: ['kb.add', 'nope'] }]), 'steps.0.tools.1', /unknown tool "nope"/],
  ['unknown tool', flow([{ id: 'a', type: 'tool', tool: 'nope' }]), 'steps.0.tool', /unknown tool "nope"; available: kb\.add/],
  ['workspace that is a path', flow([{ id: 'a', type: 'tool', tool: 'kb.add', workspace: '/etc' }]), 'steps.0.workspace', /project:<slug>/],
  ['shell with an absolute cwd', flow([{ id: 'a', type: 'shell', cmd: 'node', cwd: 'C:\\' }]), 'steps.0.cwd', /project:<slug>/],
  ['shell args as text', flow([{ id: 'a', type: 'shell', cmd: 'node', args: '--test' }]), 'steps.0.args', /array/],
  ['http with a file URL', flow([{ id: 'a', type: 'http', url: 'file:///etc/passwd' }]), 'steps.0.url', /http/],
  ['http with an unknown method', flow([{ id: 'a', type: 'http', url: 'https://x.test', method: 'FETCH' }]), 'steps.0.method', /GET/],
  ['http GET with a body', flow([{ id: 'a', type: 'http', url: 'https://x.test', method: 'get', body: {} }]), 'steps.0.body', /cannot have a body/],
  ['http header that is not text', flow([{ id: 'a', type: 'http', url: 'https://x.test', headers: { n: 1 } }]), 'steps.0.headers.n', /string/],
  ['human input without schema', flow([{ id: 'a', type: 'human', kind: 'input', title: 'x' }]), 'steps.0.schema', /required/],
  ['human choice without options', flow([{ id: 'a', type: 'human', kind: 'choice', title: 'x', options: [] }]), 'steps.0.options', /required/],
  [
    'human choice with a repeated value',
    flow([{ id: 'a', type: 'human', kind: 'choice', title: 'x', options: [{ value: 'y', label: '1' }, { value: 'y', label: '2' }] }]),
    'steps.0.options.1.value', /used twice/,
  ],
  ['condition with two operators', flow([{ ...ok, if: { eq: [1, 1], ne: [1, 2] } }]), 'steps.0.if', /exactly one operator/],
  ['condition broken inside "and"', flow([{ ...ok, if: { and: [{ truthy: 1 }, { eq: [1] }] } }]), 'steps.0.if.and.1', /two operands/],
  ['condition that is null', flow([{ ...ok, if: null }]), 'steps.0.if', /expected an object/],
  ['branch without condition', flow([{ id: 'a', type: 'branch', then: [] }]), 'steps.0.condition', /missing/],
  ['error in a nested step', flow([ok, ok, { id: 'b', type: 'branch', condition: { truthy: 1 }, then: [{ id: 'c', type: 'llm' }] }].map((s, i) => ({ ...s, id: `s${i}` }))), 'steps.2.then.0.prompt', /missing/],
  ['foreach over text', flow([{ id: 'a', type: 'foreach', items: 'a, b', steps: [ok] }]), 'steps.0.items', /array or a single template/],
  ['foreach over rendered text', flow([{ id: 'a', type: 'foreach', items: '{{ inputs.x | json }}', steps: [ok] }]), 'steps.0.items', /array or a single template/],
  ['foreach with too many literal items', flow([{ id: 'a', type: 'foreach', items: [1, 2], maxItems: 1, steps: [ok] }]), 'steps.0.items', /maxItems is 1/],
  ['foreach with a reserved name', flow([{ id: 'a', type: 'foreach', items: [1], as: 'steps', steps: [ok] }]), 'steps.0.as', /reserved/],
  ['research of an unknown size', flow([{ id: 'a', type: 'research', question: 'q', depth: 'deep', size: 'huge' }]), 'steps.0.size', /must be one of/],
  ['research with a size that is not deep', flow([{ id: 'a', type: 'research', question: 'q', size: 'small' }]), 'steps.0.size', /only .* "deep" has a size/],
  ['build from scratch with a blueprint', flow([{ id: 'a', type: 'build', request: 'x', mode: 'scratch', blueprint: 'shop' }]), 'steps.0.mode', /blueprint/],
  ['unknown workflow', flow([{ id: 'a', type: 'workflow', workflow: 'other' }]), 'steps.0.workflow', /unknown workflow "other"/],
  ['negative wait', flow([{ id: 'a', type: 'wait', ms: -1 }]), 'steps.0.ms', /at least 0/],
  ['wait as text', flow([{ id: 'a', type: 'wait', ms: '5' }]), 'steps.0.ms', /integer/],
  ['variable name with a dot', flow([{ id: 'a', type: 'set', values: { 'a.b': 1 } }]), 'steps.0.values.a.b', /variable name/],
  ['unknown trigger type', flow([ok], { triggers: [{ type: 'cron' }] }), 'triggers.0.type', /unknown/],
  ['cron with six fields', flow([ok], { triggers: [{ type: 'manual' }, { type: 'schedule', cron: '0 0 9 * * *' }] }), 'triggers.1.cron', /5 fields/],
  ['cron that never fires', flow([ok], { triggers: [{ type: 'schedule', cron: '0 0 30 2 *' }] }), 'triggers.0.cron', /does not match any time/],
  [
    'schedule without a required input',
    flow([ok], { inputs: { type: 'object', required: ['q'], properties: { q: { type: 'string' } } }, triggers: [{ type: 'schedule', cron: '* * * * *' }] }),
    'triggers.0.input.q', /does not fit/,
  ],
  ['webhook path with upper case', flow([ok], { triggers: [{ type: 'webhook', path: 'Hook' }] }), 'triggers.0.path', /pattern/],
  ['webhook path that climbs', flow([ok], { triggers: [{ type: 'webhook', path: '../x' }] }), 'triggers.0.path', /pattern/],
  ['two webhooks on one path', flow([ok], { triggers: [{ type: 'webhook', path: 'x', secretRef: 's' }, { type: 'webhook', path: 'x' }] }), 'triggers.1.path', /already uses/],
  ['webhook paths that differ only in a slash', flow([ok], { triggers: [{ type: 'webhook', path: 'x' }, { type: 'webhook', path: 'x/' }] }), 'triggers.1.path', /already uses/],
  ['event pattern with an inner star', flow([ok], { triggers: [{ type: 'event', event: 'run.*.x' }] }), 'triggers.0.event', /pattern/],
  ['broken "where"', flow([ok], { triggers: [{ type: 'event', event: 'x', where: { is: 1 } }] }), 'triggers.0.where', /unknown operator/],
  ['"where" using steps', flow([ok], { triggers: [{ type: 'event', event: 'x', where: { truthy: '{{ steps.ok.output }}' } }] }), 'triggers.0.where.truthy', /unknown template name "steps"/],
  ['inputs that are not an object schema', flow([ok], { inputs: { type: 'string' } }), 'inputs.type', /object/],
  ['template: undeclared input', flow([llm('{{ inputs.b }}')], { inputs: { type: 'object', properties: { a: {} } } }), 'steps.0.prompt', /input "b"/],
  ['template: later step', flow([llm('{{ steps.ok.output }}'), ok]), 'steps.0.prompt', /step "ok", which is not defined before/],
  ['template: the step itself', flow([llm('{{ steps.a.output }}')]), 'steps.0.prompt', /step "a"/],
  ['template: step result without .output', flow([ok, llm('{{ steps.ok.text }}')]), 'steps.1.prompt', /steps\.ok\.output/],
  ['template: variable before set', flow([llm('{{ vars.v }}'), { id: 's', type: 'set', values: { v: 1 } }]), 'steps.0.prompt', /variable "v"/],
  ['template: item outside foreach', flow([{ id: 'a', type: 'foreach', items: [1], steps: [ok] }, llm('{{ item }}', 'b')]), 'steps.1.prompt', /template name "item"/],
  ['template: item when "as" renames it', flow([{ id: 'l', type: 'foreach', items: [1], as: 'x', steps: [llm('{{ item }}')] }]), 'steps.0.steps.0.prompt', /"item"/],
  [
    'template: the other side of a branch',
    flow([{ id: 'b', type: 'branch', condition: { truthy: 1 }, then: [ok], else: [llm('{{ steps.ok.output }}')] }]),
    'steps.0.else.0.prompt', /step "ok"/,
  ],
  ['template: unknown root', flow([llm('{{ env.HOME }}')]), 'steps.0.prompt', /unknown template name "env"/],
  ['template: unknown filter', flow([llm('{{ now | date }}')]), 'steps.0.prompt', /Unknown template filter "date"/],
  ['template: bracket index', flow([ok, llm('{{ steps.ok.output[0] }}')]), 'steps.1.prompt', /not a valid template/],
  ['template: deep in a tool input', flow([{ id: 'a', type: 'tool', tool: 'kb.add', input: { x: [{ y: '{{ steps.z.output }}' }] } }]), 'steps.0.input.x.0.y', /step "z"/],
  ['template: in a condition that is not reached', flow([{ ...ok, if: { or: [{ truthy: 1 }, { eq: ['{{ steps.z.output }}', 1] }] } }]), 'steps.0.if.or.1.eq.0', /step "z"/],
  ['template: in the output', flow([ok], { output: { r: '{{ steps.gone.output }}' } }), 'output.r', /step "gone"/],
  ['six levels of nesting', flow([nested(6)]), 'steps.0.then.0.then.0.then.0.then.0.then.0.then', /at most 5 levels/],
  ['201 steps', flow(Array.from({ length: 201 }, (_, i) => ({ id: `s${i}`, type: 'wait', ms: 1 }))), 'steps', /at most 200/],
];

for (const [what, definition, path, message] of INVALID) {
  test(`invalid: ${what}`, () => {
    const result = validateWorkflow(definition, { knownTools: ['kb.add'], knownWorkflows: ['known'] });
    assert.equal(result.ok, false);
    const issue = result.errors.find((e) => e.path === path);
    assert.ok(issue, `no error at "${path}", got ${JSON.stringify(result.errors)}`);
    assert.match(issue.message, message);
  });
}

test('a definition that uses everything is valid', () => {
  const result = validateWorkflow(
    flow(
      [
        { id: 'ask', type: 'llm', role: 'plan', system: 'S', prompt: '{{ inputs.topic | upper }} {{ now }} {{ run.id }}', json: { type: 'object', properties: { list: { type: ['array', 'null'] } } } },
        { id: 'init', type: 'set', values: { total: 0 } },
        {
          id: 'loop', type: 'foreach', items: '{{ steps.ask.output.list }}', as: 'entry', maxItems: 5,
          steps: [
            { id: 'inner', type: 'tool', tool: 'kb.add', input: { a: '{{ entry.x }}', i: '{{ index }}', before: '{{ vars.total }}' } },
            { id: 'sub', type: 'foreach', items: '{{ entry.list }}', steps: [{ id: 'deep', type: 'llm', prompt: '{{ item }} of {{ entry }} {{ steps.loop.output }}' }] },
          ],
        },
        {
          id: 'choice', type: 'branch', condition: { and: [{ gt: ['{{ vars.total }}', 1] }, { not: { exists: '{{ steps.inner.output }}' } }] },
          then: [{ id: 'x', type: 'build', request: 'r', kind: 'app', gates: { spec: true } }],
          else: [
            { id: 'y', type: 'research', question: 'q', depth: 'quick' },
            { id: 'z', type: 'research', question: 'q', depth: 'deep', size: 'small' },
          ],
        },
        { id: 'http', type: 'http', url: '{{ steps.x.output.url }}', method: 'post', body: { y: '{{ steps.y.output }}' } },
        { id: 'child', type: 'workflow', workflow: 'known', input: { a: 1 } },
        { id: 'sh', type: 'shell', cmd: 'node', args: ['-v'], cwd: 'project:{{ inputs.topic }}' },
        { id: 'person', type: 'human', kind: 'input', title: 't', schema: { type: 'object' }, if: { truthy: '{{ steps.sh.output.code }}' } },
      ],
      {
        description: 'd',
        inputs: { type: 'object', required: ['topic'], properties: { topic: { type: 'string', default: 'x' } } },
        triggers: [
          { type: 'manual' }, { type: 'schedule', cron: '*/5 * * * *' }, { type: 'webhook', path: 'a/b-c', secretRef: 's' },
          { type: 'event', event: 'run.*', where: { eq: ['{{ payload.status }}', 'failed'] } },
        ],
        output: { total: '{{ vars.total }}' },
      },
    ),
    { knownTools: new Set(['kb.add']), knownWorkflows: ['known'] },
  );
  assert.deepEqual(result, { ok: true, errors: [] });
});

test('limits are inclusive, unknown names pass without a list, and ordinary braces are left alone', () => {
  assert.deepEqual(validateWorkflow(flow([nested(5)])).errors, []);
  assert.deepEqual(validateWorkflow(flow(Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, type: 'wait', ms: 1 })))).errors, []);
  assert.deepEqual(validateWorkflow(flow([{ id: 'a', type: 'tool', tool: 'any.thing' }, { id: 'b', type: 'workflow', workflow: 'any-thing' }])).errors, []);
  assert.deepEqual(validateWorkflow(flow([llm('{{ inputs.anything }} {a} {{}} {{ 1 + 1 }}')])).errors, []);
});

test('hostile values are reported instead of thrown', () => {
  /** @type {any} */
  const circular = flow([{ id: 'a', type: 'tool', tool: 'x', input: {} }]);
  circular.steps[0].input.self = circular.steps[0].input;
  assert.equal(validateWorkflow(circular).ok, false);
  /** @type {any} */
  const loop = { id: 'a', type: 'branch', condition: { truthy: 1 }, then: [] };
  loop.then.push(loop);
  assert.equal(validateWorkflow(flow([loop])).ok, false);
  /** @type {any} */
  const schema = { type: 'object', properties: {} };
  schema.properties.self = schema;
  assert.equal(validateWorkflow(flow([ok], { inputs: schema })).ok, false);
  for (const value of [undefined, 1, 'x', new Date(), flow([null]), flow([ok], { triggers: [null] }), flow([ok], { inputs: null })]) {
    assert.equal(validateWorkflow(value).ok, false);
  }
  const many = validateWorkflow(flow(Array.from({ length: 200 }, () => ({ type: 'llm' }))));
  assert.equal(many.errors.length, 50);
});

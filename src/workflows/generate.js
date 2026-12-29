// @ts-check
/**
 * Natural language → workflow definition. The model's answer is only trusted once it passes `validateWorkflow`;
 * saving (and enabling) it is up to the caller.
 */
import { LlmInvalidOutputError, ValidationError } from '../core/errors.js';
import { truncateMiddle } from '../core/util.js';
import { validateWorkflow } from './validate.js';

/**
 * @typedef {import('../types.js').ChatMessage} ChatMessage
 * @typedef {import('../types.js').JsonSchema} JsonSchema
 * @typedef {import('../types.js').LlmRouter} LlmRouter
 * @typedef {import('../types.js').ToolDefinition} ToolDefinition
 * @typedef {import('../types.js').WorkflowDefinition} WorkflowDefinition
 */

const MAX_REPAIRS = 2;
const MAX_ID_LENGTH = 49;
const MAX_DESCRIPTION_CHARS = 20_000;
const MAX_TOOL_CHARS = 1_500;

/** Deliberately loose: problems inside the definition are reported by validateWorkflow with better messages.
 * @type {JsonSchema} */
const ANSWER_SCHEMA = {
  type: 'object',
  required: ['definition', 'notes'],
  properties: {
    definition: { type: 'object', description: 'the workflow definition' },
    notes: { type: 'string', description: 'assumptions, and what the person still has to do; may be empty' },
  },
};

/** @type {WorkflowDefinition} */
const EXAMPLE = {
  id: 'feedback-triage',
  name: 'Feedback triage',
  description: 'Sorts customer feedback every weekday and asks before a bug is fixed.',
  triggers: [
    { type: 'manual' },
    { type: 'schedule', cron: '30 8 * * 1-5', input: { source: 'https://example.com/feedback.json' } },
  ],
  inputs: {
    type: 'object',
    required: ['source'],
    properties: { source: { type: 'string', description: 'JSON feed' } },
  },
  steps: [
    { id: 'fetch', type: 'http', url: '{{ inputs.source }}' },
    {
      id: 'triage',
      type: 'llm',
      prompt: 'List the bug reports in this feedback:\n{{ steps.fetch.output.body | json }}',
      json: {
        type: 'object',
        required: ['bugs'],
        properties: { bugs: { type: 'array', maxItems: 5, items: { type: 'string' } } },
      },
    },
    {
      id: 'each_bug',
      type: 'foreach',
      items: '{{ steps.triage.output.bugs }}',
      as: 'bug',
      steps: [
        { id: 'ask', type: 'human', kind: 'approval', title: 'Fix this bug?', body: '{{ bug }}' },
        {
          id: 'if_approved',
          type: 'branch',
          condition: { eq: ['{{ steps.ask.output.approved }}', true] },
          then: [{ id: 'fix', type: 'build', request: 'Write a tool that fixes: {{ bug }}' }],
        },
      ],
    },
  ],
  output: { bugs: '{{ steps.triage.output.bugs }}' },
};

const GUIDE = `You design workflows for AutoForge, a local automation engine. A workflow is one JSON object:
{ "id", "name", "description"?, "triggers"?, "inputs"?, "steps", "output"? }

- "id": lower-case slug with dashes. "inputs": JSON Schema (type object) of the run input. "output": template value.
- Every step has "id" (lower case, digits, underscores; unique in the WHOLE workflow, nested steps included) and
  "type". Optional on every step: "name", "if" (condition; skipped when false, output null), "continueOnError"
  (true: the output becomes { "error": "message" } instead of failing the run).

Step types (? = optional) and what steps.<id>.output holds afterwards:
- llm: prompt, system?, role? (fast|chat|plan|code|review), json? (JSON Schema) → the text, or the object for "json"
- agent: goal, tools? (tool names it may use), maxSteps?, workspace? → its final answer
- tool: tool, input?, workspace? → the tool's result
- shell: cmd, args? (list), cwd?, timeoutMs?, failOnNonZero? (default true) → { code, output }. No shell syntax: no
  pipes, && or redirects
- http: url, method?, headers?, body?, timeoutMs?, failOnHttpError? (default true) → { status, headers, body }
- human: kind, title, body? → approval: { approved, comment }; input (needs "schema"): the answer object;
  choice (needs "options": [{ "value", "label" }]): { value, comment }
- branch: condition, then (steps), else? (steps) → output of the last step that ran
- foreach: items (list or one template that yields a list), steps, as? (default "item"), maxItems? (default 50)
  → list with the output of the last inner step per item. Inside, {{ item }} (or the "as" name) and {{ index }} exist
- build: request (what software to build, in plain language), kind? (app|capability|workflow) → build result
- research: question, depth? (quick|standard|deep), size? (small|medium|large, only with depth deep) → { answerMd, citations }
- workflow: workflow (id of an existing workflow), input? → its output
- wait: ms → null
- set: values (object) → stores variables, available as {{ vars.<name> }}
"workspace" and "cwd" must be "project:<slug>" of an existing project.

Templates: {{ inputs.x }}, {{ steps.<id>.output.path.0.x }}, {{ vars.x }}, {{ run.id }}, {{ now }}; filters:
{{ path | json }}, upper, lower, trim, length. Only dotted paths: no expressions, function calls or [0] indexes. A
template may only use steps that come earlier. A string that is exactly one template keeps the type of the value.
Conditions: { "eq": [a, b] }, ne, gt, gte, lt, lte, contains: [list or text, item]; { "exists": a }, { "truthy": a };
{ "and": [conditions] }, { "or": [conditions] }, { "not": condition }.
Triggers: { "type": "manual" }; { "type": "schedule", "cron": "0 9 * * 1-5", "input"? } (5 fields, local time);
{ "type": "webhook", "path", "secretRef"? } (run input: { body, headers });
{ "type": "event", "event": "run.status", "where"? } (run input: { event, payload }; "where" may use {{ payload.x }}).

Rules: use only the listed tools and workflows. Put a human approval before anything that is costly, public or hard to
undo. Never put passwords or API keys into a workflow. Keep it as small as the task allows.

A complete example:
${JSON.stringify(EXAMPLE, null, 1)}`;

/**
 * Turn a description into a validated workflow definition. Nothing is saved.
 * @param {{
 *   llm: Pick<LlmRouter, 'completeJson'>,
 *   description: string,
 *   tools?: ToolDefinition[],
 *   workflows?: string[],
 *   signal?: AbortSignal,
 *   runId?: string,
 * }} options `workflows` are the ids that exist already; the new id never equals one of them
 * @returns {Promise<{ definition: WorkflowDefinition, notes: string }>}
 * @throws {ValidationError} for an empty description
 * @throws {LlmInvalidOutputError} when the definition is still invalid after two corrections
 */
export async function generateWorkflow({ llm, description, tools = [], workflows = [], signal, runId }) {
  if (typeof description !== 'string' || description.trim() === '') {
    throw new ValidationError('Describe what the workflow should do.', [{ path: 'description', message: 'is empty' }]);
  }
  const request = truncateMiddle(description.trim(), MAX_DESCRIPTION_CHARS, 'the request');
  /** @type {ChatMessage[]} */
  const messages = [
    { role: 'system', content: GUIDE },
    {
      role: 'user',
      content: [
        `Available tools:\n${tools.map(describeTool).join('\n') || '(none)'}`,
        `Existing workflows: ${workflows.join(', ') || '(none)'}`,
        `Design a workflow for this request:\n${request}`,
        'Answer with { "definition": <the workflow>, "notes": "<assumptions and what the person still has to do>" }.',
      ].join('\n\n'),
    },
  ];
  const known = { knownTools: tools.map((tool) => tool.name), knownWorkflows: workflows };
  for (let attempt = 0; ; attempt++) {
    const { value } = await llm.completeJson({
      role: 'plan',
      purpose: 'workflow.generate',
      messages: [...messages],
      schema: ANSWER_SCHEMA,
      schemaName: 'workflow',
      signal,
      runId,
    });
    const { definition, notes } = /** @type {{ definition: WorkflowDefinition, notes: string }} */ (value);
    const { ok, errors } = validateWorkflow(definition, known);
    if (ok) return withFreeId(definition, notes.trim(), workflows);
    const problems = errors.slice(0, 20).map((e) => `- ${e.path || '(root)'}: ${e.message}`).join('\n');
    if (attempt === MAX_REPAIRS) {
      throw new LlmInvalidOutputError(
        `The model did not produce a valid workflow after ${MAX_REPAIRS + 1} attempts. Try a simpler or more precise ` +
          `description. Remaining problems:\n${problems}`,
        { details: { errors: errors.slice(0, 20) } },
      );
    }
    messages.push(
      { role: 'assistant', content: JSON.stringify(value) },
      {
        role: 'user',
        content:
          `The definition has these problems:\n${problems}\n\n` +
          'Return the complete corrected answer in the same form.',
      },
    );
  }
}

/** @param {ToolDefinition} tool */
function describeTool({ name, description, inputSchema }) {
  return truncateMiddle(`- ${name}: ${description} Input: ${JSON.stringify(inputSchema)}`, MAX_TOOL_CHARS, 'the tool');
}

/**
 * Saving under an id that is taken would replace somebody's workflow.
 * @param {WorkflowDefinition} definition @param {string} notes @param {string[]} taken
 */
function withFreeId(definition, notes, taken) {
  if (!taken.includes(definition.id)) return { definition, notes };
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const id = `${definition.id.slice(0, MAX_ID_LENGTH - suffix.length)}${suffix}`;
    if (taken.includes(id)) continue;
    const renamed = `The id "${definition.id}" is already in use, so the workflow is called "${id}".`;
    return { definition: { ...definition, id }, notes: notes === '' ? renamed : `${notes}\n${renamed}` };
  }
}

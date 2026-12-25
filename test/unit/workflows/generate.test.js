// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { LlmInvalidOutputError, LlmUnavailableError, ValidationError } from '../../../src/core/errors.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { generateWorkflow } from '../../../src/workflows/generate.js';
import { validateWorkflow } from '../../../src/workflows/validate.js';

/** @type {import('../../../src/types.js').ToolDefinition[]} */
const tools = [{ name: 'kb.add', description: 'Stores a text.', inputSchema: { type: 'object', required: ['text'] }, risk: 'write', source: 'builtin', handler: async () => 1 }];
const good = { id: 'saver', name: 'Saver', steps: [{ id: 'a', type: 'tool', tool: 'kb.add', input: { text: 'x' } }] };
const bad = { ...good, steps: [{ id: 'a', type: 'tool', tool: 'mail.send' }] };
/** @param {unknown} definition @param {string} [notes] */
const reply = (definition, notes = '') => JSON.stringify({ definition, notes });

test('a valid answer is returned with its notes', async () => {
  const llm = createMockLlm().on({ role: 'plan', purpose: 'workflow.generate' }, reply(good, ' Check the text. '));
  const signal = new AbortController().signal;
  const result = await generateWorkflow({ llm, description: 'store a text', tools, workflows: ['other-flow'], signal, runId: 'run_1' });
  assert.deepEqual(result, { definition: good, notes: 'Check the text.' });
  const [call] = llm.calls;
  assert.deepEqual([call.runId, call.signal], ['run_1', signal]);
  const prompt = call.messages.map((m) => m.content).join('\n');
  for (const text of ['store a text', 'kb.add: Stores a text. Input: {"type":"object","required":["text"]}', 'other-flow']) assert.ok(prompt.includes(text), text);
});

test('the example in the prompt is itself a valid workflow and every step type is documented', async () => {
  const llm = createMockLlm().on({}, reply(good));
  await generateWorkflow({ llm, description: 'x', tools });
  const guide = llm.calls[0].messages[0].content;
  const example = JSON.parse(guide.slice(guide.indexOf('A complete example:') + 'A complete example:'.length));
  assert.deepEqual(validateWorkflow(example, { knownTools: [], knownWorkflows: [] }).errors, []);
  for (const type of ['llm', 'agent', 'tool', 'shell', 'http', 'human', 'branch', 'foreach', 'build', 'research', 'workflow', 'wait', 'set']) {
    assert.match(guide, new RegExp(`^- ${type}: `, 'm'));
  }
});

test('validation errors are sent back and the corrected answer is used', async () => {
  const llm = createMockLlm().on({}, reply(bad), 1).on({}, reply(good));
  const { definition } = await generateWorkflow({ llm, description: 'x', tools });
  assert.deepEqual(definition, good);
  assert.equal(llm.calls.length, 2);
  const messages = llm.calls[1].messages;
  assert.deepEqual(messages.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.match(messages[3].content, /steps\.0\.tool: unknown tool "mail\.send"; available: kb\.add/);
  assert.equal(llm.calls[0].messages.length, 2, 'earlier requests are not changed afterwards');
});

test('it gives up after two corrections', async () => {
  const llm = createMockLlm().on({}, reply(bad));
  await assert.rejects(generateWorkflow({ llm, description: 'x', tools }), (err) => {
    assert.ok(err instanceof LlmInvalidOutputError);
    assert.match(err.message, /mail\.send/);
    return true;
  });
  assert.equal(llm.calls.length, 3);
});

test('an id that is taken is changed so that saving cannot replace another workflow', async () => {
  const llm = createMockLlm().on({ match: /long/ }, reply({ ...good, id: 'a'.repeat(49) })).on({}, reply(good, 'n'));
  const result = await generateWorkflow({ llm, description: 'x', tools, workflows: ['saver', 'saver-2'] });
  assert.equal(result.definition.id, 'saver-3');
  assert.match(result.notes, /^n\n.*"saver" is already in use/);
  const long = await generateWorkflow({ llm, description: 'long', tools, workflows: ['a'.repeat(49)] });
  assert.equal(long.definition.id, `${'a'.repeat(47)}-2`);
  assert.equal(validateWorkflow(long.definition).ok, true);
});

test('an empty description and an unavailable model are reported as such', async () => {
  const llm = createMockLlm().fail({}, new LlmUnavailableError('none', { retryAt: 1 }));
  await assert.rejects(generateWorkflow({ llm, description: '  ' }), ValidationError);
  await assert.rejects(generateWorkflow({ llm, description: 'x' }), LlmUnavailableError);
});

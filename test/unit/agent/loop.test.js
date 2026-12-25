// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CancelledError, ForgeError, LlmContextError, LlmServerError, LlmUnavailableError, SuspendSignal,
} from '../../../src/core/errors.js';
import { runAgent } from '../../../src/agent/loop.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { estimateMessagesTokens } from '../../../src/llm/text.js';
import { createToolRegistry } from '../../../src/tools/registry.js';

/** @param {string} tool @param {unknown} [input] */
const call = (tool, input = {}) => JSON.stringify({ thought: `use ${tool}`, tool, input });
/** @param {unknown} final */
const done = (final) => JSON.stringify({ thought: 'finished', final });

/** @param {string[]} answers one per model call; running out of answers makes the mock throw */
function scripted(...answers) {
  const llm = createMockLlm();
  for (const answer of answers) llm.on({}, answer, 1);
  return llm;
}

/** @param {Record<string, (input: any, ctx: any) => unknown>} [handlers] */
function toolbox(handlers = {}) {
  const tools = createToolRegistry();
  const all = { 'math.add': (/** @type {any} */ i) => ({ sum: i.a + i.b }), ...handlers };
  for (const [name, handler] of Object.entries(all)) {
    tools.register({
      name, description: `Tool ${name}.`, risk: 'safe', source: 'builtin',
      inputSchema: name === 'math.add'
        ? { type: 'object', required: ['a', 'b'], properties: { a: { type: 'number' }, b: { type: 'number' } } }
        : { type: 'object' },
      handler: async (input, ctx) => handler(input, ctx),
    });
  }
  return tools;
}

/** @param {any} llm @param {Record<string, any>} [patch] */
function agent(llm, patch = {}) {
  const tools = patch.tools ?? toolbox();
  return runAgent({
    llm, tools, toolNames: tools.list().map((/** @type {any} */ t) => t.name), role: 'fast', goal: 'Compute.',
    toolCtx: /** @type {any} */ ({ workspace: null, services: {} }), ...patch,
  });
}
/** @param {any} llm @param {number} index */
const lastMessage = (llm, index) => llm.calls[index].messages.at(-1).content;

test('uses two tools and finishes', async () => {
  const llm = scripted(call('math.add', { a: 1, b: 2 }), call('math.add', { a: 3, b: 4 }), done({ total: 10 }));
  /** @type {any[]} */
  const seen = [];
  const result = await agent(llm, {
    runId: 'run_1', purpose: 'wf.agent', context: 'Numbers are small.', system: 'You are a calculator.',
    onStep: (/** @type {any} */ step, /** @type {number} */ i) => seen.push([i, step]),
  });
  assert.deepEqual(result, {
    status: 'done',
    result: { total: 10 },
    steps: [
      { thought: 'use math.add', tool: 'math.add', input: { a: 1, b: 2 }, observation: '{"sum":3}' },
      { thought: 'use math.add', tool: 'math.add', input: { a: 3, b: 4 }, observation: '{"sum":7}' },
      { thought: 'finished' },
    ],
  });
  assert.deepEqual(seen, result.steps.map((step, i) => [i, step]));
  const [system, user] = llm.calls[0].messages;
  assert.match(system.content, /^You are a calculator\./);
  assert.match(system.content, /### math\.add\nTool math\.add\.\nInput schema: \{/);
  assert.match(system.content, /Example of a tool turn:\n\{.*"tool".*\}\nExample of a final turn:\n\{.*"final".*\}/);
  assert.match(user.content, /Compute\.[\s\S]*Numbers are small\./);
  assert.equal(lastMessage(llm, 1), 'Observation: {"sum":3}');
  assert.ok(llm.calls.every((c) => c.role === 'fast' && c.purpose === 'wf.agent' && c.runId === 'run_1'));
  assert.equal(new Set(llm.calls.map((c) => c.cacheSalt)).size, 3, 'every turn needs its own cache salt');
});

test('accepts JSON in a fence, null for the unused field, and a final value of null', async () => {
  const llm = scripted(
    `Sure!\n\`\`\`json\n{"thought":"a","tool":"math.add","input":{"a":1,"b":1},"final":null}\n\`\`\``,
    '<think>hm {"tool": "x"}</think>{"thought":"b","tool":null,"final":null}',
  );
  const result = await agent(llm);
  assert.equal(result.status, 'done');
  assert.equal(result.result, null);
  assert.equal(result.steps.length, 2);
});

test('a malformed turn gets one correction and does not cost a step', async () => {
  const llm = scripted('I will add the numbers now.', call('math.add', { a: 1, b: 2 }), done('ok'));
  const result = await agent(llm, { maxSteps: 2 });
  assert.equal(result.status, 'done');
  assert.equal(result.steps.length, 2);
  assert.equal(llm.calls[1].messages.length, 4);
  assert.equal(llm.calls[1].messages[2].content, 'I will add the numbers now.');
  assert.match(lastMessage(llm, 1), /could not be used: it is not one complete, valid JSON object/);
});

test('three malformed turns in a row fail; a good turn in between resets the count', async () => {
  const bad = [
    `${call('math.add', { a: 1, b: 1 })}\nObservation: 2\n${done(2)}`, // the model invented the observation
    '{"thought":"x","tool":"math.add","input":{},"final":"both"}',
    '{"thought":"only thinking"}',
  ];
  const failed = await agent(scripted(...bad));
  assert.equal(failed.status, 'failed');
  assert.match(String(failed.result), /3 unusable answers.*neither "tool" nor "final"/);
  assert.deepEqual(failed.steps, []);
  const llm = scripted('', '[1]', call('math.add', { a: 1, b: 1 }), '{"tool": 5}', '{"thought":', done('ok'));
  assert.equal((await agent(llm)).status, 'done');
});

test('unknown tools, tools that were not granted and invalid input become observations the model can recover from', async () => {
  let secretRuns = 0;
  const tools = toolbox({ 'secret.tool': () => { secretRuns++; }, 'bad.tool': () => { throw new Error('disk on fire'); } });
  const llm = scripted(
    call('nope'), call('secret.tool'), call('math.add', { a: 'x' }), call('math.add', 'not an object'), call('bad.tool'),
    done('gave up'),
  );
  const result = await agent(llm, { tools, toolNames: ['math.add', 'bad.tool'] });
  assert.equal(result.status, 'done');
  assert.equal(secretRuns, 0);
  assert.match(lastMessage(llm, 1), /^Observation: \{"error":"There is no tool \\"nope\\"\. Available tools: math\.add, bad\.tool"\}$/);
  assert.match(result.steps[1].error ?? '', /There is no tool "secret\.tool"/);
  assert.match(result.steps[2].error ?? '', /math\.add.*a: expected number/);
  assert.match(result.steps[3].error ?? '', /expected object, got string/);
  assert.match(result.steps[4].error ?? '', /disk on fire/);
  assert.ok(!llm.calls[0].messages[0].content.includes('secret.tool'));
});

test('stops after maxSteps and announces the last turn', async () => {
  const llm = createMockLlm({ fallback: () => call('math.add', { a: 1, b: 1 }) });
  const result = await agent(llm, { maxSteps: 3 });
  assert.equal(result.status, 'max_steps');
  assert.equal(result.result, null);
  assert.equal(result.steps.length, 3);
  assert.equal(llm.calls.length, 3);
  assert.doesNotMatch(lastMessage(llm, 1), /last turn/);
  assert.match(lastMessage(llm, 2), /last turn/);
});

test('control signals and an unavailable model are thrown, from the model and from tools', async () => {
  for (const err of [
    new SuspendSignal('waiting_human'), new CancelledError(), new LlmUnavailableError('none', { retryAt: 5 }),
  ]) {
    const isSame = (/** @type {unknown} */ thrown) => thrown === err;
    await assert.rejects(agent(createMockLlm().fail({}, err)), isSame);
    const tools = toolbox({ 'x.fail': () => { throw err; } });
    await assert.rejects(agent(scripted(call('x.fail'), done(1)), { tools }), isSame);
  }
  const server = new LlmServerError('500');
  await assert.rejects(agent(createMockLlm().fail({}, server)), (thrown) => thrown === server);
  await assert.rejects(agent(scripted(done(1)), { toolNames: ['missing.tool'] }), /missing\.tool/);
});

test('cancellation stops the loop before, during and after a model call and during a tool', async () => {
  const llm = scripted(done(1));
  await assert.rejects(agent(llm, { signal: AbortSignal.abort() }), CancelledError);
  assert.equal(llm.calls.length, 0);

  const duringCall = new AbortController();
  const aborting = createMockLlm().on({}, () => {
    duringCall.abort();
    throw new ForgeError('cancelled', { code: 'E_CANCELLED' });
  });
  await assert.rejects(agent(aborting, { signal: duringCall.signal }), CancelledError);

  const duringTool = new AbortController();
  /** @type {any} */
  let toolSignal;
  const tools = toolbox({
    'x.wait': (_input, ctx) => new Promise((_, reject) => {
      toolSignal = ctx.signal;
      ctx.signal.addEventListener('abort', () => reject(new Error('stopped')));
      setImmediate(() => duringTool.abort());
    }),
  });
  const waiting = scripted(call('x.wait'), done(1));
  // The signal given with the tool context counts as well.
  const toolCtx = { workspace: null, services: {}, signal: duringTool.signal };
  await assert.rejects(agent(waiting, { tools, toolCtx, signal: new AbortController().signal }), CancelledError);
  assert.equal(toolSignal.aborted, true);
  assert.equal(waiting.calls.length, 1);
});

test('long observations are shortened and the oldest are omitted to stay within the budget', async () => {
  let n = 0;
  const tools = toolbox({ 'x.big': () => ({ id: `result-${++n}`, text: 'y'.repeat(20_000) }) });
  const llm = createMockLlm({ fallback: (_req, i) => (i < 10 ? call('x.big', { note: 'w'.repeat(5_000) }) : done('ok')) });
  const maxContextTokens = 6_000;
  const result = await agent(llm, { tools, maxContextTokens });
  assert.equal(result.status, 'done');
  assert.ok(result.steps.slice(0, -1).every((s) => (s.observation?.length ?? 0) <= 6_000));
  assert.equal(/** @type {any} */ (result.steps[0].input).note.length, 5_000, 'the record keeps the full input');
  for (const { messages } of llm.calls) {
    assert.ok(estimateMessagesTokens(messages) <= maxContextTokens, `${estimateMessagesTokens(messages)} tokens`);
  }
  const last = llm.calls[9].messages;
  assert.match(last.at(-1)?.content ?? '', /result-9.*omitted/s);
  assert.equal(last[3].content, 'Observation: (omitted)');
  assert.match(last[1].content, /GOAL\nCompute\./);
});

test('an oversized context is cut, and a smaller model window shrinks the conversation instead of failing', async () => {
  const llm = scripted(done('ok'));
  await agent(llm, { context: `head${'c'.repeat(500_000)}tail` });
  assert.ok(estimateMessagesTokens(llm.calls[0].messages) < 24_000);
  assert.match(llm.calls[0].messages[1].content, /head.*omitted.*tail/s);

  const tools = toolbox({ 'x.big': () => 'z'.repeat(5_000) });
  /** @type {number[]} */
  const sizes = [];
  const small = createMockLlm({
    fallback: (req) => {
      const size = estimateMessagesTokens(req.messages);
      sizes.push(size);
      if (size > 4_000) throw new LlmContextError('too long');
      return sizes.length < 6 ? call('x.big') : done('ok');
    },
  });
  assert.equal((await agent(small, { tools })).status, 'done');
  assert.ok(sizes.some((s) => s > 4_000), 'the scenario must actually hit the limit');

  const never = createMockLlm({ fallback: () => { throw new LlmContextError('too long'); } });
  await assert.rejects(agent(never), LlmContextError);
});

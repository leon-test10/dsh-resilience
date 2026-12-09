/** Native DSH stream, replay and tool recovery with a local deterministic model. */
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cohort = process.argv[2] ?? '0.2.2-rc.1';
const project = fileURLToPath(new URL('../', import.meta.url));
const packageDir = process.argv[3] ?? project;
const modules = process.env.RESILIENCE_DSH_MODULES ?? join(project, 'tests', 'fixtures', 'dsh-' + cohort, 'node_modules');
const load = name => import(pathToFileURL(join(modules, '@deepseek-ai', name, 'lib', 'index.js')).href);
const { Context } = await load('cordis');
const { LlmAdapter, createUserMessage } = await load('dsh-llm');
const root = mkdtempSync(join(tmpdir(), 'dsh-resilience-live-'));
const ctx = new Context();
const task = 'Use the verified local result to complete the sample task.';
const verified = 'Verified result from the local test tool.';
const useful = 'The sample task has a verified result.';
const prefix = 'The required input is complete. ';
const repeat = /Let me write|Let me go|Start\. Again\./;
const sourceKind = 'plugin:dsh-resilience-guard';
const thoughts = [
  'Start from the user objective. The new information is the budget and the desired timeline. A useful answer should compare the baseline and the expected improvements, mentioning all assumptions explicitly. The goal is to avoid jumping immediately to the most expensive choice, so I should first assess the obvious variations.',
  'The repository already contains a configuration reader and a validator. Check the difference between defaults and explicit overrides, then inspect the expected report in the fixtures. A patch that only modifies the root object may fail on nested service definitions, so a small mapping would make the behavior consistent.',
];

function userMessage(text) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } });
}

function* block(channel, text) {
  yield { type: 'block-start', index: 0, blockType: channel };
  yield { type: channel + '-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: channel, text } };
}

const body = message => message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
const turnEnds = agent => agent.session.snapshotEvents().filter(event => event.type === 'turn/end').map(event => event.data.reason);

async function waitForTurns(agent, length) {
  for (let tries = 0; tries < 120 && turnEnds(agent).length < length; tries++) await delay(25);
  // Also observe accidental silent-turn or autonomous retries.
  await delay(150);
  assert.equal(turnEnds(agent).length, length, JSON.stringify(turnEnds(agent)));
}

try {
  mkdirSync(join(root, 'lib'));
  copyFileSync(join(packageDir, 'lib', 'index.js'), join(root, 'lib', 'index.js'));
  copyFileSync(join(packageDir, 'package.json'), join(root, 'package.json'));
  symlinkSync(modules, join(root, 'node_modules'), 'junction');
  const modern = cohort.startsWith('0.2.3-');
  if (modern) {
    await ctx.plugin(await load('dsh-session-persistence-jsonl'), { root: join(root, 'sessions') });
    await ctx.plugin((await load('dsh-session-data-persisted')).default, {});
  }
  const toolRuntime = modern ? ['dsh-tool-registry-native'] : cohort.startsWith('0.2.1') ? [] : ['dsh-tool-executor-native'];
  for (const name of [modern ? 'dsh-session-store' : 'dsh-session', 'dsh-agent', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-session-projection', ...toolRuntime, 'dsh-agent-loop']) {
    const service = await load(name);
    await ctx.plugin(service.default ?? service, {});
  }
  await ctx.plugin((await load('dsh-host-webserver')).default, { host: '127.0.0.1', port: 0 });

  let toolRuns = 0;
  ctx.tools.register({
    name: 'verify_existing_result', description: 'Read a local test result.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
    environment: 'independent',
    execute: async () => { toolRuns += 1; return verified; },
  });

  const outcomes = new Map();
  class Model extends LlmAdapter {
    async *stream(options) {
      const outcome = outcomes.get(options.sessionId);
      assert.ok(outcome, 'expected an agent-loop request');
      if (outcome.seed) {
        yield { type: 'block-start', index: 0, blockType: 'reasoning' };
        const fragment = 'Let me write. Let me go. ';
        for (let index = 0; index < 300; index++) yield { type: 'reasoning-delta', index: 0, text: fragment };
        yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: fragment.repeat(300) } };
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
        return;
      }
      outcome.requests += 1;
      const { requests } = outcome;
      assert.ok(requests <= outcome.expectCalls, 'unexpected extra request');
      const messages = options.messages;
      const context = JSON.stringify(messages);
      const stages = messages.filter(message => message.source.kind === sourceKind)
        .map(message => message.source.summary).filter(summary => !summary.includes('omitted'));
      outcome.prompts.push({ context, stages });

      if (outcome.channel === 'across') {
        yield* block('reasoning', thoughts[requests - 1]);
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      if (outcome.tool && requests === 1) {
        const tool = { type: 'tool-call', id: 'checkpoint_call', name: 'verify_existing_result', arguments: '{}' };
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index: 0, id: tool.id, name: tool.name, argumentsDelta: tool.arguments };
        yield { type: 'block-end', index: 0, block: tool };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      if (outcome.manual && requests === 2) {
        yield { type: 'block-start', index: 0, blockType: 'reasoning' };
        yield { type: 'reasoning-delta', index: 0, text: 'Work in progress.' };
        ctx.agents.get(options.sessionId).cancel({ kind: 'user' });
        return;
      }
      if (outcome.completes && requests === outcome.expectCalls) {
        assert.match(context, /complete the sample task/);
        assert.doesNotMatch(context, repeat);
        if (outcome.channel === 'text') assert.match(context, /The required input is complete/);
        if (outcome.tool) {
          assert.ok(messages.some(message => message.role === 'assistant' &&
            message.content.some(part => part.type === 'tool-call' && part.id === 'checkpoint_call')));
          assert.ok(messages.some(message => message.role === 'tool' &&
            message.toolCallId === 'checkpoint_call' && body(message) === verified));
        }
        yield* block('text', useful);
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      if (outcome.empty && requests > 1) {
        yield* block('reasoning', 'Gathering the available results.');
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      const channel = outcome.channel;
      yield { type: 'block-start', index: 0, blockType: channel };
      yield { type: channel + '-delta', index: 0, text: prefix };
      const fragment = channel === 'reasoning' ? 'Let me write. Let me go. ' : 'Start. Again. ';
      for (let index = 0; index < 500; index++) {
        outcome.loopChunks += 1;
        yield { type: channel + '-delta', index: 0, text: fragment };
      }
      throw new Error('The real runtime did not cut the repetitive request');
    }
  }
  ctx.llm.registerAdapter(['test'], new Model());

  const historyId = 'existing-repeated-history';
  const newOutcome = options => ({ requests: 0, loopChunks: 0, prompts: [], ...options });
  const addAgent = (sessionId, options) => {
    outcomes.set(sessionId, newOutcome(options));
    return ctx.agents.create({ sessionId, agentOptions: { provider: 'test', model: 'local' } });
  };
  const { agent: history } = await addAgent(historyId, { channel: 'reasoning', seed: true, expectCalls: 2, completes: true });
  const historyOutcome = outcomes.get(historyId);
  history.followup(userMessage('Record the earlier attempt.'));
  await waitForTurns(history, 1);
  assert.deepEqual(turnEnds(history), [{ kind: 'max-tokens' }]);
  historyOutcome.seed = false;

  await ctx.plugin(await import(pathToFileURL(join(root, 'lib', 'index.js')).href), {
    scanOnBoot: false, graceMs: 10, cooldownMs: 20, pauseWhenOffline: false, locale: 'en', verbose: false,
    sessionModes: { 'persistent-loop': 'loop' },
    loopDetection: { maxThinkingSteps: 2, minReasoningChars: 256, escalate: 'cancel' },
  });

  const scenarios = [
    ['existing-repeated-history', history, historyOutcome, 1, 2],
  ];
  for (const [id, options] of [
    ['visible-output', { channel: 'text', expectCalls: 2, completes: true }],
    ['second-stage', { channel: 'reasoning', expectCalls: 4, completes: true, tool: true }],
    ['persistent-loop', { channel: 'reasoning', expectCalls: 3 }],
    ['user-stop', { channel: 'reasoning', expectCalls: 2, manual: true }],
    ['empty-recovery', { channel: 'reasoning', expectCalls: 3, empty: true }],
  ]) {
    const { agent } = await addAgent(id, options);
    const omitted = options.channel === 'text' ? 0 : options.empty ? 1 : options.tool ? 2 : options.expectCalls - (options.manual ? 1 : 0);
    scenarios.push([id, agent, outcomes.get(id), 0, omitted]);
  }

  for (const [id, agent, outcome, initialTurns, omitted] of scenarios) {
    agent.followup(userMessage(task));
    await waitForTurns(agent, initialTurns + 1);
    const ends = turnEnds(agent);
    const events = agent.session.snapshotEvents();
    assert.equal(outcome.requests, outcome.expectCalls, id + ': ' + JSON.stringify(ends));
    assert.ok(outcome.loopChunks < 140, id + ' should clip while still streaming');
    assert.deepEqual(ends.at(-1), outcome.manual ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' }, id);
    const replacements = events.filter(event => event.type === 'user/message' && event.surfaceOp?.op === 'replace');
    assert.equal(replacements.length, omitted, id);
    for (const replacement of replacements) {
      const original = agent.session.eventAt(replacement.sourceEventSeqs[0]);
      assert.equal(original.type, 'assistant/message');
      assert.match(original.data.message.content.map(part => part.text).join(''), repeat);
    }
    const last = outcome.prompts.at(-1);
    assert.ok(last.stages.includes('Session Recovery: take the next step'), id);
    if (id === historyId) assert.match(outcome.prompts[0].context, repeat, 'seed was still in context before the first intervention');
    if (outcome.tool || outcome.empty || id === 'persistent-loop') assert.ok(last.stages.includes('Session Recovery: deliver available results'), id);
    assert.doesNotMatch(last.context, repeat, id);
    const hold = events.find(event => event.type === 'user/message' && event.data.source.summary === 'Session Recovery paused');
    assert.equal(Boolean(hold), !outcome.completes && !outcome.manual, id);
    const delivered = events.some(event => event.type === 'assistant/message' && body(event.data.message) === useful);
    assert.equal(delivered, Boolean(outcome.completes), id);
  }
  assert.equal(toolRuns, 1, 'recovery kept the existing tool result without re-executing the tool');

  const { agent } = await addAgent('reasoning-only-across-calls', { channel: 'across', expectCalls: 2 });
  agent.followup(userMessage(task));
  await waitForTurns(agent, 2);
  assert.deepEqual(turnEnds(agent), [
    { kind: 'completed' },
    { kind: 'aborted', reason: { kind: 'hook', reason: 'dsh-resilience:stall:thinking-loop' } },
  ]);
  console.log('DSH ' + cohort + ': same-turn recovery, context cleanup, tool pairing, terminal limit and user stop passed');
} finally {
  await ctx.fiber.dispose();
  rmSync(root, { recursive: true, force: true });
}

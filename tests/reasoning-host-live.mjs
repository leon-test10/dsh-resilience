/** Real DSH agent loop and stream assembler, with a deterministic local model. */
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cohort = process.argv[2] ?? '0.2.2-rc.1';
const project = fileURLToPath(new URL('../', import.meta.url));
const packageDir = process.argv[3] ?? project;
const modules = join(project, 'tests', 'fixtures', `dsh-${cohort}`, 'node_modules');
const load = name => import(pathToFileURL(join(modules, '@deepseek-ai', name, 'lib', 'index.js')).href);
const { Context } = await load('cordis');
const { LlmAdapter, createUserMessage } = await load('dsh-llm');
const root = mkdtempSync(join(tmpdir(), 'dsh-resilience-live-'));
const ctx = new Context();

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
  for (const name of [modern ? 'dsh-session-store' : 'dsh-session', 'dsh-agent', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-session-projection', modern ? 'dsh-tool-registry-native' : 'dsh-tool-executor-native', 'dsh-agent-loop']) {
    const service = await load(name);
    await ctx.plugin(service.default ?? service, {});
  }
  await ctx.plugin((await load('dsh-host-webserver')).default, { host: '127.0.0.1', port: 0 });
  const outcomes = new Map();
  const thoughts = [
    'Start from the user objective. The new information is the budget and the desired timeline. A useful answer should compare the baseline and the expected improvements, mentioning all assumptions explicitly. The goal is to avoid jumping immediately to the most expensive choice, so I should first assess the obvious variations.',
    'The repository already contains a configuration reader and a validator. Check the difference between defaults and explicit overrides, then inspect the expected report in the fixtures. A patch that only modifies the root object may fail on nested service definitions, so a small mapping would make the behavior consistent.',
  ];
  class Model extends LlmAdapter {
    async *stream(options) {
      const outcome = outcomes.get(options.sessionId);
      assert.ok(outcome, 'expected an agent loop request');
      outcome.requests += 1;
      assert.ok(outcome.requests <= 2, 'a second automatic retry escaped the limit');
      if (outcome.channel === 'reasoning-only') {
        const text = thoughts[outcome.requests - 1];
        yield { type: 'block-start', index: 0, blockType: 'reasoning' };
        yield { type: 'reasoning-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'reasoning', text } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      if (outcome.requests === 2) {
        const context = JSON.stringify(options.messages);
        assert.match(context, /Work on this task\./);
        assert.match(context, /different approach/i);
        assert.match(context, /The required input is complete/);
        assert.doesNotMatch(context, /Let me write|Let me go|Start\. Again\./);
        outcome.cleanRecovery = true;
        if (outcome.completes) {
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text: 'Task completed after recovery.' };
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Task completed after recovery.' } };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
      }
      const { channel } = outcome;
      yield { type: 'block-start', index: 0, blockType: channel };
      yield { type: `${channel}-delta`, index: 0, text: 'The required input is complete. ' };
      for (let index = 0; index < 1000; index++) {
        outcome.loopChunks += 1;
        yield { type: `${channel}-delta`, index: 0, text: channel === 'reasoning' ? 'Let me write. Let me go. ' : 'Start. Again. ' };
      }
      throw new Error('The real runtime did not stop the repetitive model');
    }
  }
  ctx.llm.registerAdapter(['test'], new Model());
  await ctx.plugin(await import(pathToFileURL(join(root, 'lib', 'index.js')).href), {
    scanOnBoot: false, graceMs: 10, cooldownMs: 20, pauseWhenOffline: false, locale: 'en', verbose: false,
    loopDetection: { maxThinkingSteps: 2, minReasoningChars: 256, escalate: 'cancel' },
  });
  for (const [sessionId, completes, channel] of [
    ['recovery-completes', true, 'reasoning'],
    ['recovery-still-loops', false, 'reasoning'],
    ['visible-output-recovery', true, 'text'],
  ]) {
    const abortReason = { kind: 'aborted', reason: { kind: 'hook', reason: `dsh-resilience:${channel === 'text' ? 'output' : 'reasoning'}-loop` } };
    const outcome = { requests: 0, loopChunks: 0, cleanRecovery: false, completes, channel };
    outcomes.set(sessionId, outcome);
    const { agent } = await ctx.agents.create({ sessionId, agentOptions: { provider: 'test', model: 'local' } });
    const turnEnds = () => agent.session.snapshotEvents().filter(event => event.type === 'turn/end');
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Work on this task.' }], source: { kind: 'user' } }));
    for (let tries = 0; tries < 120 && turnEnds().length < 2; tries++) await delay(25);
    await delay(150);
    const ends = turnEnds().map(event => event.data.reason);
    assert.equal(outcome.requests, 2, JSON.stringify(ends));
    assert.equal(ends.length, 2);
    assert.ok(outcome.cleanRecovery, 'the follow-up carries progress without the repeated reasoning');
    assert.ok(outcome.loopChunks < 120, `stopped the stream early (${outcome.loopChunks} chunks)`);
    assert.deepEqual(ends[0], abortReason);
    assert.deepEqual(ends[1], completes ? { kind: 'completed' } : abortReason);
    if (completes) assert.match(JSON.stringify(agent.session.snapshotEvents()), /Task completed after recovery/);
  }
  const sessionId = 'reasoning-only-across-calls';
  const outcome = { requests: 0, channel: 'reasoning-only' };
  outcomes.set(sessionId, outcome);
  const { agent } = await ctx.agents.create({ sessionId, agentOptions: { provider: 'test', model: 'local' } });
  const turnEnds = () => agent.session.snapshotEvents().filter(event => event.type === 'turn/end');
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Work on this task.' }], source: { kind: 'user' } }));
  for (let tries = 0; tries < 120 && turnEnds().length < 2; tries++) await delay(25);
  await delay(150);
  assert.equal(outcome.requests, 2);
  assert.deepEqual(turnEnds().map(event => event.data.reason), [
    { kind: 'completed' },
    { kind: 'aborted', reason: { kind: 'hook', reason: 'dsh-resilience:stall:thinking-loop' } },
  ]);
  console.log(`DSH ${cohort}: reasoning and output loops recovered, a repeated failure stopped, and repeated reasoning-only calls were cancelled`);
} finally {
  await ctx.fiber.dispose();
  rmSync(root, { recursive: true, force: true });
}

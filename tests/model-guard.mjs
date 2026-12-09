import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import { makeHost, turnEnd, turnStart } from './host-fixture.mjs';

function setup(t, config = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const host = makeHost({ scanOnBoot: false, ...config });
  const agent = host.agent('model-guard');
  const actions = [];
  agent.cancel = cause => actions.push({ method: 'cancel', cause });
  agent.inject = message => actions.push({ method: 'warn', message });
  agent.steer = message => actions.push({ method: 'steer', message });
  host.start();
  host.emit(agent, turnStart(1));
  t.after(() => host.dispose());
  return { host, agent, actions };
}

function* content(channel, parts, index = 0) {
  yield { type: 'block-start', index, blockType: channel };
  for (const text of parts) yield { type: `${channel}-delta`, index, text };
  yield { type: 'block-end', index, block: { type: channel, text: parts.join('') } };
}

async function run(host, agent, parts, { channel = 'reasoning', text } = {}) {
  let emitted = 0;
  async function* model() {
    for (const chunk of content(channel, parts)) {
      emitted += 1;
      yield chunk;
    }
    if (text) yield* content('text', [text], 1);
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
  const request = markAgentLoopRequest({ sessionId: agent.session.id });
  for await (const _ of host.stream(request, model())) { /* drain */ }
  return emitted;
}

test('shuffled short fragments trip during generation even without newline or upstream periodic rules', async t => {
  const { host, agent, actions } = setup(t, { loopDetection: { shortPhraseLoop: true, maxRepeatedReasoningCycleChars: 0, maxRepeatedReasoningLineChars: 0 } });
  const phrases = ['Let me check. ', 'Go. ', 'Let me write. ', 'OK. '];
  const order = [0, 1, 0, 3, 2, 2, 1, 0, 0, 2, 3, 0, 1, 1, 2, 0, 3, 3];
  const shuffled = order.map(index => phrases[index]).join('').repeat(25);
  const splitLikeProvider = shuffled.match(/.{1,3}/gu);
  const emitted = await run(host, agent, splitLikeProvider);
  assert.ok(emitted < 125, 'interrupt while the first few phrases are still streaming');
  assert.deepEqual(actions, []);
  assert.equal(host.stats().looped, 1);
});

test('distinct short Let me phrases remain valid', async t => {
  const { host, agent, actions } = setup(t, { loopDetection: { shortPhraseLoop: true } });
  const verbs = ['check the inputs', 'read earlier notes', 'compare both alternatives', 'find the existing output',
    'review recent changes', 'inspect the request', 'write a small test', 'verify the rendered result',
    'summarize next steps', 'identify an owner', 'list open questions', 'read the current settings',
    'open the reference manual', 'confirm the project location', 'check the exit status', 'show the outcome'];
  await run(host, agent, verbs.map(verb => `Let me ${verb}. `), { text: 'A normal answer.' });
  assert.deepEqual(actions, []);
});

test('consecutive bare Let me phrases trigger without punctuation', async t => {
  const { host, agent, actions } = setup(t, { loopDetection: { shortPhraseLoop: true } });
  const repeated = 'Let me '.repeat(400).match(/.{1,2}/gu);
  assert.ok(await run(host, agent, repeated) < 60);
  assert.deepEqual(actions, []);
  assert.equal(host.stats().looped, 1);
});

test('unlike the opt-in short-phrase rule, the default tolerates a short reasoning burst', async t => {
  const { host, agent } = setup(t);
  const repeated = 'Let me '.repeat(12).match(/.{1,2}/gu);
  await run(host, agent, repeated, { text: 'The artifact has been generated.' });
  assert.equal(host.stats().looped, 0);
});

test('visible output is clipped and the host stopping event steers the same turn', async t => {
  const { host, agent, actions } = setup(t);
  const loop = Array(500).fill('Start. Again. ');
  assert.ok(await run(host, agent, loop, { channel: 'text' }) < loop.length);
  assert.deepEqual(actions, []);
  host.turnStopping(agent, 1);
  assert.equal(agent.followups.length, 0);
  assert.equal(actions[0].method, 'steer');
  assert.equal(actions[0].message.source.kind, 'plugin:dsh-resilience-guard');
  assert.equal(host.stats().looped, 1);
});

const REASONING_SAMPLES = [
  'Start from the user objective. The new information is the budget and the desired timeline. A useful answer should compare the baseline and the expected improvements, mentioning all assumptions explicitly. The goal is to avoid jumping immediately to the most expensive choice, so I should first assess the obvious variations.',
  'The repository already contains a configuration reader and a validator. Check the difference between defaults and explicit overrides, then inspect the expected report in the fixtures. A patch that only modifies the root object may fail on nested service definitions, so a small mapping would make the behavior consistent.',
  'This file appears to contain a history export rather than the original data stream. Use the metadata alongside the timestamps, preserve the relevant order, and avoid guessing which events are missing. A set comparison will distinguish exact reposts from two independent records with similar descriptions.',
];

for (const escalate of ['warn', 'steer', 'cancel']) {
  test(`cross-call reasoning-only detection uses ${escalate} with the configured threshold`, async t => {
    const { host, agent, actions } = setup(t, { loopDetection: { maxThinkingSteps: 2, minReasoningChars: 256, maxFires: 1, escalate } });
    await run(host, agent, [REASONING_SAMPLES[0]]);
    assert.equal(actions.length, 0);
    await run(host, agent, [REASONING_SAMPLES[1]]);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].method, escalate);
    if (escalate === 'cancel') {
      host.emit(agent, turnEnd(1, 'aborted', { reason: actions[0].cause }));
      t.mock.timers.tick(100);
      assert.equal(agent.followups.length, 0, 'explicit cancel does not restart a stalled call');
    } else {
      for (const sample of REASONING_SAMPLES) await run(host, agent, [sample]);
      assert.equal(actions.length, 1, 'the configured reaction budget is enforced');
    }
  });
}

test('repeated material is detected across calls that still emit visible output', async t => {
  const { host, agent, actions } = setup(t, { loopDetection: { maxThinkingSteps: 2, minReasoningChars: 256 } });
  for (const text of ['Checked one area.', 'Checked another area.', 'Checking again.']) {
    await run(host, agent, [REASONING_SAMPLES[0]], { text });
  }
  assert.equal(actions.length, 1);
  assert.equal(actions[0].method, 'steer');
  assert.match(actions[0].message.source.summary, /repeated the same reasoning/);
});

test('stream recovery can be disabled independently from interruption and correction', async t => {
  const { host, agent, actions } = setup(t, { loopDetection: { resumeAfterBreak: false, breakCorrection: false } });
  await run(host, agent, Array(170).fill('Let me run again. '));
  host.turnStopping(agent, 1);
  host.emit(agent, turnEnd(1, 'completed'));
  t.mock.timers.tick(100);
  assert.deepEqual(actions, []);
  assert.equal(agent.followups.length, 0);
  assert.equal(host.stats().looped, 1);
});

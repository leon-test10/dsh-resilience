import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import { makeHost, turnEnd, turnStart } from './host-fixture.mjs';

function setup(t, config = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const host = makeHost({ scanOnBoot: false, ...config });
  t.after(() => host.dispose());
  const agent = host.agent('main');
  const cancels = [];
  agent.cancel = (cause, options) => cancels.push({ cause, options });
  host.start();
  host.emit(agent, turnStart(1));
  return { host, agent, cancels };
}

async function run(host, agent, text, options = {}) {
  let produced = 0;
  let closed = false;
  const chunks = [];
  async function* provider() {
    try {
      if (options.tool) yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'block-start', index: 1, blockType: 'reasoning' };
      for (const fragment of text) {
        produced += 1;
        yield { type: 'reasoning-delta', index: 1, text: fragment };
      }
    } finally {
      closed = true;
    }
  }
  const request = { sessionId: agent.session.id };
  for await (const chunk of host.stream(options.unmarked ? request : markAgentLoopRequest(request), provider())) chunks.push(chunk);
  assert.equal(closed, true);
  return { produced, last: chunks.at(-1) };
}

const REPEATED = Array(300).fill('Let me write. Go. ');

test('closes the stream, steers twice in the original turn and suppresses generic recovery after the limit', async t => {
  const { host, agent, cancels } = setup(t);
  const first = await run(host, agent, REPEATED);
  assert.ok(first.produced < REPEATED.length, 'upstream was stopped early');
  assert.deepEqual(first.last, { type: 'finish', reason: { kind: 'stop' } });
  assert.deepEqual(cancels, []);
  assert.equal(agent.steers.length, 0, 'wait for the host stopping boundary');
  host.turnStopping(agent, 1);
  host.turnStopping(agent, 1);
  assert.equal(agent.steers.length, 1);
  assert.match(agent.steers[0].content[0].text, /concrete, verifiable step/i);
  await run(host, agent, REPEATED);
  host.turnStopping(agent, 1);
  assert.equal(agent.steers.length, 2);
  assert.match(agent.steers[1].content[0].text, /usable result now/i);
  await run(host, agent, REPEATED);
  host.turnStopping(agent, 1);
  host.emit(agent, turnEnd(1, 'completed'));
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.equal(agent.steers.length, 2);
  assert.equal(agent.followups.length, 0);
  assert.equal(agent.appended[0].data.source.summary, 'Session Recovery paused');
  assert.equal(host.stats().looped, 3);
  assert.equal(host.stats().recovered, 0);
});

test('normal reasoning, a disabled guard, non-agent calls and tool settlement all pass through', async t => {
  const { host, agent, cancels } = setup(t);
  const normal = Array.from({ length: 180 }, (_, n) => `Review entry ${n} against its own balance of ${n * n + 1}.\n`);
  assert.equal((await run(host, agent, normal)).produced, normal.length);
  assert.equal((await run(host, agent, REPEATED, { unmarked: true })).produced, REPEATED.length);
  assert.equal((await run(host, agent, REPEATED, { tool: true })).produced, REPEATED.length);
  host.config.loopGuard = false;
  assert.equal((await run(host, agent, REPEATED)).produced, REPEATED.length);
  assert.deepEqual(cancels, []);
});

test('user stop and an unconfirmed tool result never start a reasoning recovery', async t => {
  const { host, agent } = setup(t);
  await run(host, agent, REPEATED);
  host.turnStopping(agent, 1, AbortSignal.abort());
  host.emit(agent, turnEnd(1, 'aborted', { reason: { kind: 'user' } }));
  t.mock.timers.tick(100);
  assert.equal(agent.steers.length, 0);
  assert.equal(agent.followups.length, 0);
  host.emit(agent, turnStart(2));
  host.emit(agent, { type: 'tool/call', seq: 12, time: Date.now(), data: { turn: 2, step: 1, callId: 'write', name: 'write', arguments: '{}' } });
  await run(host, agent, REPEATED);
  host.turnStopping(agent, 2);
  host.emit(agent, turnEnd(2, 'completed'));
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.equal(agent.steers.length, 0);
  assert.equal(agent.followups.length, 0);
  assert.match(agent.appended[0].data.content[0].text, /unconfirmed/);
});

test('a queued human instruction takes priority over recovery', async t => {
  const { host, agent } = setup(t);
  await run(host, agent, REPEATED);
  agent.inbox.nextTurn.push({ content: [{ type: 'text', text: 'Use this new input.' }], source: { kind: 'user' } });
  host.turnStopping(agent, 1);
  host.emit(agent, turnEnd(1, 'completed'));
  t.mock.timers.tick(100);
  assert.equal(agent.steers.length, 0);
  assert.equal(agent.followups.length, 0);
  assert.equal(agent.appended.length, 0);
});

test('a smaller configured retry budget takes priority over the two-stage policy', async t => {
  const { host, agent } = setup(t, { maxConsecutive: 1 });
  await run(host, agent, REPEATED);
  host.turnStopping(agent, 1);
  await run(host, agent, REPEATED);
  host.turnStopping(agent, 1);
  host.emit(agent, turnEnd(1, 'completed'));
  t.mock.timers.tick(100);
  assert.equal(agent.steers.length, 1);
  assert.equal(agent.followups.length, 0);
  assert.equal(host.stats().gaveUp, 1);
});

for (const settled of [true, false]) {
  test(`modern tool result identity ${settled ? 'releases' : 'holds'} stream recovery`, async t => {
    const { host, agent } = setup(t);
    const position = { turn: 1, step: 1 };
    host.emit(agent, { type: 'tool/call', seq: 12, data: { ...position, callId: 'write', name: 'write', arguments: '{}' } });
    host.emit(agent, {
      type: 'tool/result', seq: 13, surfaceOp: 'append',
      data: { ...position, message: {
        role: 'tool', source: { kind: 'tool', callId: 'write' }, toolCallId: settled ? 'write' : 'other',
        content: [{ type: 'text', text: 'Result written.' }],
      } },
    });
    await run(host, agent, REPEATED);
    host.turnStopping(agent, 1);
    assert.equal(agent.steers.length, settled ? 1 : 0);
  });
}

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
  async function* provider() {
    try {
      if (options.tool) yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      for (const fragment of text) {
        produced += 1;
        yield { type: 'reasoning-delta', index: 1, text: fragment };
      }
    } finally {
      closed = true;
    }
  }
  const request = { sessionId: agent.session.id };
  for await (const _ of host.stream(options.unmarked ? request : markAgentLoopRequest(request), provider())) { /* drain */ }
  assert.equal(closed, true);
  return produced;
}

const REPEATED = Array(300).fill('Let me write. Go. ');

test('cuts a live reasoning loop and schedules one attributed recovery after durable abort', async t => {
  const { host, agent, cancels } = setup(t);
  assert.ok(await run(host, agent, REPEATED) < REPEATED.length, 'upstream was stopped early');
  assert.equal(cancels.length, 1);
  assert.equal(cancels[0].options.keepInbox, true);
  t.mock.timers.tick(100);
  assert.equal(agent.followups.length, 0, 'wait for the abort event');
  const reason = cancels[0].cause;
  host.emit(agent, turnEnd(1, 'aborted', { reason }));
  host.emit(agent, turnEnd(1, 'aborted', { reason }));
  t.mock.timers.tick(100);
  assert.equal(agent.followups.length, 1);
  host.emit(agent, turnStart(2));
  await run(host, agent, REPEATED);
  assert.equal(cancels.length, 2, 'the resumed turn can still be cut during cooldown');
  host.emit(agent, turnEnd(2, 'aborted', { reason }));
  t.mock.timers.tick(100);
  assert.equal(agent.followups.length, 1, 'a second reasoning loop stays stopped');
});

test('normal reasoning, a disabled guard, non-agent calls and tool settlement all pass through', async t => {
  const { host, agent, cancels } = setup(t);
  const normal = Array.from({ length: 180 }, (_, n) => `Review entry ${n} against its own balance of ${n * n + 1}.\n`);
  assert.equal(await run(host, agent, normal), normal.length);
  assert.equal(await run(host, agent, REPEATED, { unmarked: true }), REPEATED.length);
  assert.equal(await run(host, agent, REPEATED, { tool: true }), REPEATED.length);
  host.config.loopGuard = false;
  assert.equal(await run(host, agent, REPEATED), REPEATED.length);
  assert.deepEqual(cancels, []);
});

test('user stop and an unconfirmed tool result never start a reasoning recovery', async t => {
  const { host, agent, cancels } = setup(t);
  await run(host, agent, REPEATED);
  host.emit(agent, turnEnd(1, 'aborted', { reason: { kind: 'user' } }));
  t.mock.timers.tick(100);
  assert.equal(agent.followups.length, 0);
  host.emit(agent, turnStart(2));
  host.emit(agent, { type: 'tool/call', seq: 12, time: Date.now(), data: { turn: 2, step: 1, callId: 'write', name: 'write', arguments: '{}' } });
  await run(host, agent, REPEATED);
  host.emit(agent, turnEnd(2, 'aborted', { reason: cancels[1].cause }));
  t.mock.timers.tick(100);
  assert.equal(agent.followups.length, 0);
});

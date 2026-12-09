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
  let requests = 0;
  let loopChunks = 0;
  class Model extends LlmAdapter {
    async *stream() {
      requests += 1;
      if (requests <= 2) {
        yield { type: 'block-start', index: 0, blockType: 'reasoning' };
        for (let index = 0; index < 1000; index++) {
          loopChunks += 1;
          yield { type: 'reasoning-delta', index: 0, text: 'Let me write. Let me go. ' };
        }
        throw new Error('The real runtime did not stop the repetitive model');
      }
      throw new Error('A second automatic retry escaped the limit');
    }
  }
  ctx.llm.registerAdapter(['test'], new Model());
  await ctx.plugin(await import(pathToFileURL(join(root, 'lib', 'index.js')).href), {
    scanOnBoot: false, graceMs: 10, cooldownMs: 20, pauseWhenOffline: false, verbose: false,
  });
  const { agent } = await ctx.agents.create({ sessionId: 'reasoning-recovery', agentOptions: { provider: 'test', model: 'local' } });
  const turnEnds = () => agent.session.snapshotEvents().filter(event => event.type === 'turn/end');
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Work on this task.' }], source: { kind: 'user' } }));
  for (let tries = 0; tries < 120 && turnEnds().length < 2; tries++) await delay(25);
  await delay(150);
  const ends = turnEnds().map(event => event.data.reason);
  assert.equal(requests, 2, JSON.stringify(ends));
  assert.equal(ends.length, 2);
  for (const end of ends) {
    assert.deepEqual(end, { kind: 'aborted', reason: { kind: 'hook', reason: 'dsh-resilience:reasoning-loop' } });
  }
  assert.ok(loopChunks < 120, `stopped both streams early (${loopChunks} chunks)`);
  console.log(`DSH ${cohort}: stopped two live reasoning loops (after ${loopChunks} chunks total), queued one follow-up`);
} finally {
  await ctx.fiber.dispose();
  rmSync(root, { recursive: true, force: true });
}

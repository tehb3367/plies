import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { defaultConfig } from '../../src/core/config.ts';
import { resolveLocalSource } from '../../src/core/git.ts';
import { Session } from '../../src/server/session.ts';
import { LOCAL_INTERVAL_MS, PR_INTERVAL_MS, startWatch } from '../../src/server/watch.ts';
import { commitAll, initRepo, sh, tempDir, write } from '../helpers.ts';

const RV = resolve(import.meta.dir, '../../src/index.ts');

function repo() {
  const dir = initRepo();
  write(dir, 'a.ts', 'export const a = 1;\n');
  commitAll(dir, 'base');
  sh(['git', 'checkout', '-q', '-b', 'feat'], dir);
  write(dir, 'a.ts', 'export const a = 2;\n');
  commitAll(dir, 'change');
  return dir;
}

async function until(cond: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await Bun.sleep(25);
  return cond();
}

describe('watch', () => {
  test('on by default in the config', () => {
    expect(defaultConfig().watch).toBe(true);
    expect(LOCAL_INTERVAL_MS).toBe(1500);
    expect(PR_INTERVAL_MS).toBe(30_000);
  });

  test('reloads when the working tree changes, and keeps the plan', async () => {
    const dir = repo();
    const resolver = () => resolveLocalSource(dir, { range: 'main', worktree: true });
    const s = await Session.open(await resolver(), resolver, { debounceMs: 5 });
    const ids = s.hunks.map((h) => h.id);
    s.setStack({ version: 1, title: 'P', layers: [{ id: 'L1', title: 'T', why: 'w', risk: 'low', hunks: ids }] });
    let reloads = 0;
    s.bus.on((e) => e.type === 'reload' && reloads++);
    const stop = startWatch(s, { intervalMs: 50 });
    try {
      await Bun.sleep(200);
      expect(reloads).toBe(0); // nothing changed, nothing reloaded
      write(dir, 'b.ts', 'export const b = 1;\n'); // an agent creates a file
      expect(await until(() => s.hunks.length === 2)).toBe(true);
      expect(s.rec.stale).toBe(true);
      expect(s.rec.newHunks).toHaveLength(1);
      expect(s.rec.view.layers.map((l) => l.id)).toEqual(['L1', 'Unplaced']);
      expect(reloads).toBe(1);
    } finally {
      stop();
    }
  });

  test('follows a range set with rv reload -- <args> instead of flipping back', async () => {
    const dir = repo();
    write(dir, 'c.ts', 'export const c = 1;\n');
    commitAll(dir, 'third');
    const resolver = (args?: string[]) => resolveLocalSource(dir, { range: args?.[0] ?? 'main..feat' });
    const s = await Session.open(await resolver(), resolver, { debounceMs: 5 });
    expect(s.hunks).toHaveLength(2);
    await s.reload(['HEAD~1..HEAD']);
    expect(s.hunks).toHaveLength(1);
    const stop = startWatch(s, { intervalMs: 30 });
    await Bun.sleep(300);
    stop();
    expect(s.hunks).toHaveLength(1);
    expect(s.src.baseLabel).toBe('HEAD~1');
  });

  test('--no-watch and --watch are accepted, together they are an error', async () => {
    const dir = repo();
    const env = { ...process.env, RV_HOME: tempDir() };
    const both = Bun.spawnSync(['bun', RV, 'diff', '--watch', '--no-watch', '--headless'], { cwd: dir, env });
    expect(both.exitCode).toBe(1);
    expect(both.stderr.toString()).toContain('cannot be combined');
    for (const flag of ['--no-watch', '--watch']) {
      const p = Bun.spawn(['bun', RV, 'diff', 'main', flag, '--headless', '--json'], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
      const reader = p.stdout.getReader();
      const { value } = await reader.read();
      expect(JSON.parse(new TextDecoder().decode(value)).id).toMatch(/^s_/);
      p.kill();
      await p.exited;
    }
  });
});

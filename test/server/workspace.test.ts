import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveLocalSource } from '../../src/core/git.ts';
import { findWorkspace, resolveWorkspaceSource } from '../../src/core/workspace.ts';
import { startServer, type RunningServer } from '../../src/server/server.ts';
import { Session } from '../../src/server/session.ts';
import { makeWorkspace } from '../fixtures/workspace.ts';
import { tempDir } from '../helpers.ts';

const RV = resolve(import.meta.dir, '../../src/index.ts');
const home = tempDir('plies-home-');
process.env.PLIES_HOME = home;
let root: string;
let session: Session;
let server: RunningServer;

async function plies(args: string[], cwd: string, stdin?: string) {
  const p = Bun.spawn(['bun', RV, ...args], { cwd, env: { ...process.env, PLIES_HOME: home }, stdin: stdin ? Buffer.from(stdin) : 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  let json: any;
  try {
    json = JSON.parse(out);
  } catch {
    /* not json */
  }
  return { code, out, err, json };
}

beforeAll(async () => {
  root = realpathSync(makeWorkspace(join(tempDir('plies-ws-'), 'proj')));
  const found = (await findWorkspace(root))!;
  const resolver = () => resolveWorkspaceSource(found, {});
  session = await Session.open(await resolver(), resolver, { debounceMs: 5 });
  server = startServer(session);
});
afterAll(() => server.stop());

describe('workspace sessions over the CLI', () => {
  test('registry lists the workspace and its repos', async () => {
    const r = await plies(['session', 'list', '--json'], root);
    expect(r.json).toEqual([
      expect.objectContaining({ id: server.entry.id, repoRoot: root, workspace: true, repos: ['be', 'config', 'fe'].map((n) => join(root, n)) }),
    ]);
  });

  test('found from the workspace folder, a plain folder in it, and from inside any repo', async () => {
    for (const cwd of [root, join(root, 'docs'), join(root, 'fe', 'src'), join(root, 'config')]) {
      const r = await plies(['status', '--json'], cwd);
      expect(r.code).toBe(0);
      expect(r.json.layers.map((l: any) => l.id)).toEqual(['Unstacked:be', 'Unstacked:config', 'Unstacked:fe']);
    }
    expect((await plies(['status', '--json'], tempDir())).code).toBe(3);
  });

  test('plies review reports repos and prefixed paths; a plan can cross repos', async () => {
    const r = await plies(['review', '--json'], root);
    expect(r.json.workspace).toBe(root);
    expect(r.json.repos.map((x: any) => [x.name, x.range])).toEqual([
      ['be', 'main..feature'],
      ['config', 'main..feature'],
      ['fe', 'main..feature'],
    ]);
    expect(r.json.files.map((f: any) => [f.repo, f.path])).toEqual([
      ['be', 'be/src/api.ts'],
      ['config', 'config/cache.yaml'],
      ['fe', 'fe/src/User.tsx'],
    ]);
    const id = (repo: string) => r.json.files.find((f: any) => f.repo === repo).hunks[0].id;
    const plan = {
      version: 1,
      title: 'Cache users',
      layers: [
        { id: 'L1', title: 'Config', why: 'w', risk: 'med', hunks: [id('config')] },
        { id: 'L2', title: 'API and UI', why: 'w', risk: 'high', dependsOn: ['L1'], hunks: [id('be'), id('fe')] },
      ],
    };
    const set = await plies(['stack', 'set', '--stdin', '--json'], join(root, 'be'), JSON.stringify(plan));
    expect(set.code).toBe(0);
    const md = await plies(['export', '--md'], root);
    expect(md.out).toContain('# Review: Cache users');
    expect(session.store.path.startsWith(join(home, 'workspaces'))).toBe(true);
  });

  test('a single-repo session for be makes discovery inside be ambiguous, but not elsewhere', async () => {
    const be = join(root, 'be');
    const s2 = await Session.open(await resolveLocalSource(be, {}), () => resolveLocalSource(be, {}));
    const other = startServer(s2);
    try {
      const inside = await plies(['status', '--json'], be);
      expect(inside.code).toBe(1);
      expect(inside.err).toContain('--session');
      expect(inside.err).toContain('workspace');
      expect((await plies(['status', '--json'], join(root, 'fe'))).code).toBe(0);
    } finally {
      await other.stop();
    }
  });

  test('plies pr outside a repo says to cd into it', async () => {
    const r = await plies(['pr', '7', '--headless'], root);
    expect(r.code).toBe(1);
    expect(r.err).toContain('run it inside that repo');
  });
});

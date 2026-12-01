import { describe, expect, test } from 'bun:test';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconcilePlan, unstackedPlan } from '../../src/core/plan.ts';
import { HighlightEngine, TokenCache, Tokenizer } from '../../src/core/highlight.ts';
import { loadTheme } from '../../src/core/theme.ts';
import {
  findWorkspace,
  loadHunks,
  locate,
  readCodeWorkspace,
  resolveWorkspaceSource,
  scanForRepos,
  splitPaths,
} from '../../src/core/workspace.ts';
import { makeWorkspace } from '../fixtures/workspace.ts';
import { initRepo, sh, tempDir } from '../helpers.ts';

function ws() {
  return realpathSync(makeWorkspace(join(tempDir('plies-ws-'), 'proj')));
}

describe('finding a workspace', () => {
  test('scans the folders below for git repos, skipping plain folders and node_modules', () => {
    const root = ws();
    mkdirSync(join(root, 'node_modules', 'x', '.git'), { recursive: true });
    expect(scanForRepos(root).map((r) => r.name)).toEqual(['be', 'config', 'fe']);
  });

  test('looks one level deeper when the first level has no repos', () => {
    const outer = tempDir('plies-ws-');
    makeWorkspace(join(outer, 'clients'));
    expect(scanForRepos(outer).map((r) => r.name)).toEqual(['clients-be', 'clients-config', 'clients-fe']);
  });

  test('reads a VS Code .code-workspace file (JSONC, names, relative paths, non-repos left out)', () => {
    const root = ws();
    const file = join(root, 'proj.code-workspace');
    writeFileSync(
      file,
      `{
        // the backend and frontend
        "folders": [
          { "path": "be", "name": "backend" },
          { "path": "./fe" },
          { "path": "docs" },
        ],
        "settings": {}
      }`,
    );
    const w = readCodeWorkspace(file);
    expect(w.from).toBe('code-workspace');
    expect(w.name).toBe('proj');
    expect(w.repos.map((r) => [r.name, r.root])).toEqual([
      ['backend', join(root, 'be')],
      ['fe', join(root, 'fe')],
    ]);
  });

  test('findWorkspace: null inside a repo; the folder or a single .code-workspace file otherwise', async () => {
    const root = ws();
    expect(await findWorkspace(join(root, 'be', 'src'))).toBeNull();
    expect((await findWorkspace(root))!.repos.map((r) => r.name)).toEqual(['be', 'config', 'fe']);
    expect((await findWorkspace(root, undefined, ['fe']))!.repos.map((r) => r.name)).toEqual(['fe']);
    await expect(findWorkspace(root, undefined, ['nope'])).rejects.toThrow('not in the workspace: nope');
    writeFileSync(join(root, 'w.code-workspace'), '{"folders":[{"path":"config"}]}');
    expect((await findWorkspace(root))!.repos.map((r) => r.name)).toEqual(['config']);
    expect((await findWorkspace(join(root, 'be'), join(root, 'w.code-workspace')))!.from).toBe('code-workspace');
    await expect(findWorkspace(tempDir())).rejects.toThrow('no git repos were found');
  });

  test('splitPaths routes "be/src" to be as "src"; a bare repo name selects the whole repo', () => {
    const repos = [
      { name: 'be', root: '/x/be' },
      { name: 'fe', root: '/x/fe' },
    ];
    expect(splitPaths([], repos)).toBeNull();
    expect([...splitPaths(['be/src', './fe', 'be/README.md'], repos)!]).toEqual([
      ['be', ['src', 'README.md']],
      ['fe', []],
    ]);
    expect(() => splitPaths(['ops/x'], repos)).toThrow('not inside any workspace repo');
  });
});

describe('workspace sources', () => {
  test('one source per repo, prefixed hunk paths, unique IDs, and an Unstacked layer per repo', async () => {
    const root = ws();
    const found = (await findWorkspace(root))!;
    const src = await resolveWorkspaceSource(found, {});
    expect(src.workspace!.repos.map((r) => [r.name, r.src.baseLabel, r.src.headLabel])).toEqual([
      ['be', 'main', 'feature'],
      ['config', 'main', 'feature'],
      ['fe', 'main', 'feature'],
    ]);
    expect(src.key).toBe('workspace');
    const hunks = await loadHunks(src);
    expect(hunks.map((h) => [h.repo, h.path])).toEqual([
      ['be', 'be/src/api.ts'],
      ['config', 'config/cache.yaml'],
      ['fe', 'fe/src/User.tsx'],
    ]);
    expect(new Set(hunks.map((h) => h.id)).size).toBe(3);
    const plan = unstackedPlan(hunks);
    expect(plan.layers.map((l) => [l.id, l.title, l.group])).toEqual([
      ['Unstacked:be', 'be', 'Repos'],
      ['Unstacked:config', 'config', 'Repos'],
      ['Unstacked:fe', 'fe', 'Repos'],
    ]);
    expect(reconcilePlan(null, hunks).view).toEqual(plan);
    expect(locate(src, 'fe/src/User.tsx')).toEqual({ src: src.workspace!.repos[2]!.src, path: 'src/User.tsx' });
  });

  test('repos that cannot be diffed are skipped with the reason; per-repo ranges and paths apply', async () => {
    const root = ws();
    const odd = join(root, 'scratch');
    mkdirSync(odd);
    sh(['git', 'init', '-q', '-b', 'trunk'], odd);
    sh(['git', 'commit', '-q', '--allow-empty', '-m', 'x'], odd);
    const found = (await findWorkspace(root))!;
    const src = await resolveWorkspaceSource(found, { ranges: { config: 'HEAD~1..HEAD' }, paths: ['be/src', 'config', 'scratch'] });
    expect(src.workspace!.repos.map((r) => r.name)).toEqual(['be', 'config']);
    expect(src.workspace!.skipped.map((s) => s.name)).toEqual(['scratch']);
    expect(src.workspace!.skipped[0]!.reason).toContain('cannot find a default base');
    expect(src.workspace!.repos[1]!.src.baseLabel).toBe('HEAD~1');
    expect(src.workspace!.repos[0]!.src.paths).toEqual(['src']);
    const none = initRepo();
    void none;
    await expect(resolveWorkspaceSource({ ...found, repos: found.repos.filter((r) => r.name === 'scratch') }, {})).rejects.toThrow(
      'no workspace repo could be diffed',
    );
  });

  test('highlighting reads each file from its own repo', async () => {
    const root = ws();
    const src = await resolveWorkspaceSource((await findWorkspace(root))!, {});
    const engine = new HighlightEngine(src, await Tokenizer.create(await loadTheme('synthwave-84')), { cache: new TokenCache(null) });
    engine.setFiles(src, [{ path: 'be/src/api.ts', status: 'modified' }, { path: 'fe/src/User.tsx', status: 'modified' }]);
    const be = await engine.highlightFile({ path: 'be/src/api.ts', status: 'modified' });
    expect(be.old![0]!.map((t) => t[0]).join('')).toBe('export function getUser(id: string) {');
    expect(be.new![0]!.map((t) => t[0]).join('')).toBe('export async function getUser(id: string) {');
    const fe = await engine.highlightFile({ path: 'fe/src/User.tsx', status: 'modified' });
    expect(fe.new![0]![0]![0]).toBe('export');
  });
});

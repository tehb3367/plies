import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { parseDiff } from './diff.ts';
import { RvError, loadDiffText, repoRootOf, resolveLocalSource, type LocalOptions } from './git.ts';
import { pliesHome } from './paths.ts';
import { stripJsonc } from './theme.ts';
import type { DiffSource, Hunk, WorkspaceInfo, WorkspaceRepo } from './types.ts';

/**
 * Multi-repo workspaces: a folder holding several git repos (backend, frontend, config…), or a VS Code
 * `.code-workspace` file listing them. plies reviews them as one session, with paths prefixed by repo name.
 */

export type FoundRepo = { name: string; root: string };
export type FoundWorkspace = { name: string; root: string; from: WorkspaceInfo['from']; repos: FoundRepo[] };

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'vendor', '.venv', 'venv', '__pycache__']);

function isGitRepo(dir: string): boolean {
  return existsSync(join(dir, '.git'));
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/** Give every repo a unique, path-safe name. */
function uniqueNames(repos: FoundRepo[]): FoundRepo[] {
  const seen = new Map<string, number>();
  return repos.map((r) => {
    const base = r.name.replace(/[\s/\\]+/g, '-') || 'repo';
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...r, name: n === 1 ? base : `${base}-${n}` };
  });
}

/** Git repos directly inside `dir`, or one level further down when there are none at the first level. */
export function scanForRepos(dir: string, depth = 2): FoundRepo[] {
  const out: FoundRepo[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return out;
  }
  const subdirs = entries.filter((e) => {
    if (e.startsWith('.') || SKIP_DIRS.has(e)) return false;
    try {
      return statSync(join(dir, e)).isDirectory();
    } catch {
      return false;
    }
  });
  for (const e of subdirs) if (isGitRepo(join(dir, e))) out.push({ name: e, root: real(join(dir, e)) });
  if (out.length === 0 && depth > 1) {
    for (const e of subdirs) {
      for (const r of scanForRepos(join(dir, e), depth - 1)) out.push({ name: `${e}/${r.name}`.replace(/\//g, '-'), root: r.root });
    }
  }
  return out;
}

/** Read the folders of a VS Code `.code-workspace` file. Folders that aren't git repos are left out. */
export function readCodeWorkspace(file: string): FoundWorkspace {
  let parsed: { folders?: { path?: string; name?: string }[] };
  try {
    parsed = JSON.parse(stripJsonc(readFileSync(file, 'utf8')));
  } catch (e) {
    throw new RvError(`cannot read ${file}: ${(e as Error).message}`);
  }
  const dir = dirname(real(file));
  const repos: FoundRepo[] = [];
  for (const f of parsed.folders ?? []) {
    if (!f.path) continue;
    const p = isAbsolute(f.path) ? f.path : join(dir, f.path);
    if (!isGitRepo(p)) continue;
    repos.push({ name: f.name || basename(p), root: real(p) });
  }
  return { name: basename(file).replace(/\.code-workspace$/, ''), root: dir, from: 'code-workspace', repos: uniqueNames(repos) };
}

/**
 * Find a workspace: an explicit `.code-workspace` file or folder, or (when `cwd` is not inside a git repo)
 * a single `.code-workspace` file in `cwd`, else the repos below `cwd`. Returns null when `cwd` is a repo.
 */
export async function findWorkspace(cwd: string, explicit?: string, only?: string[]): Promise<FoundWorkspace | null> {
  let ws: FoundWorkspace | null = null;
  if (explicit) {
    const p = resolve(cwd, explicit);
    if (!existsSync(p)) throw new RvError(`no such workspace: ${explicit}`);
    if (statSync(p).isFile()) ws = readCodeWorkspace(p);
    else ws = { name: basename(real(p)), root: real(p), from: 'folder', repos: uniqueNames(scanForRepos(p)) };
  } else {
    if (await repoRootOf(cwd)) return null;
    const files = readdirSync(cwd).filter((f) => f.endsWith('.code-workspace'));
    if (files.length === 1) ws = readCodeWorkspace(join(cwd, files[0]!));
    else ws = { name: basename(real(cwd)), root: real(cwd), from: 'folder', repos: uniqueNames(scanForRepos(cwd)) };
  }
  if (only?.length) {
    const unknown = only.filter((n) => !ws!.repos.some((r) => r.name === n));
    if (unknown.length) throw new RvError(`not in the workspace: ${unknown.join(', ')} (repos: ${ws.repos.map((r) => r.name).join(', ')})`);
    ws.repos = ws.repos.filter((r) => only.includes(r.name));
  }
  if (ws.repos.length === 0) {
    throw new RvError(
      explicit
        ? `no git repos found in ${explicit}`
        : 'not inside a git repository, and no git repos were found in the folders below this one',
    );
  }
  return ws;
}

/** Split `-- paths` between repos: `be/src` goes to repo `be` as `src`; a bare `be` selects the whole repo. */
export function splitPaths(paths: string[], repos: FoundRepo[]): Map<string, string[]> | null {
  if (!paths.length) return null;
  const out = new Map<string, string[]>();
  for (const raw of paths) {
    const p = raw.replace(/^\.\//, '').replace(/\/+$/, '');
    const repo = repos.find((r) => p === r.name || p.startsWith(r.name + '/'));
    if (!repo) throw new RvError(`path ${raw} is not inside any workspace repo (repos: ${repos.map((r) => r.name).join(', ')})`);
    const list = out.get(repo.name) ?? [];
    if (p !== repo.name) list.push(p.slice(repo.name.length + 1));
    out.set(repo.name, list);
  }
  return out;
}

export function workspaceStateDir(root: string): string {
  return join(pliesHome(), 'workspaces', createHash('sha1').update(root).digest('hex').slice(0, 12));
}

export type WorkspaceOptions = LocalOptions & { ranges?: Record<string, string> };

/** One DiffSource per repo, wrapped in a workspace source. Repos whose range can't be resolved are skipped. */
export async function resolveWorkspaceSource(ws: FoundWorkspace, opts: WorkspaceOptions): Promise<DiffSource> {
  const byRepo = splitPaths(opts.paths ?? [], ws.repos);
  const repos: WorkspaceRepo[] = [];
  const skipped: WorkspaceInfo['skipped'] = [];
  await Promise.all(
    ws.repos.map(async (r, i) => {
      if (byRepo && !byRepo.has(r.name)) return;
      try {
        const src = await resolveLocalSource(r.root, {
          range: opts.ranges?.[r.name] ?? opts.range,
          staged: opts.staged,
          worktree: opts.worktree,
          paths: byRepo?.get(r.name) ?? [],
        });
        repos[i] = { name: r.name, src };
      } catch (e) {
        skipped.push({ name: r.name, root: r.root, reason: (e as Error).message });
      }
    }),
  );
  const ok = repos.filter(Boolean);
  if (ok.length === 0) {
    throw new RvError(`no workspace repo could be diffed:\n${skipped.map((s) => `  ${s.name}: ${s.reason}`).join('\n')}`);
  }
  const headMode: DiffSource['headMode'] = opts.staged ? 'index' : opts.worktree ? 'worktree' : 'commit';
  const rangeLabel = opts.range ?? 'default branches';
  const headLabel = headMode === 'index' ? 'INDEX' : headMode === 'worktree' ? 'WORKTREE' : 'HEAD';
  const key = ['workspace', opts.range, opts.staged && 'staged', opts.worktree && 'worktree']
    .filter(Boolean)
    .join('-')
    .replace(/[/\\:]/g, '_');
  return {
    repoRoot: ws.root,
    gitDir: workspaceStateDir(ws.root),
    base: 'workspace',
    head: ok.map((r) => r.src.head.slice(0, 8)).join(','),
    headMode,
    baseLabel: rangeLabel,
    headLabel,
    key,
    paths: opts.paths ?? [],
    workspace: { name: ws.name, root: ws.root, from: ws.from, repos: ok, skipped: skipped.sort((a, b) => a.name.localeCompare(b.name)) },
  };
}

/** Which repo and repo-relative path a workspace display path belongs to. */
export function locate(src: DiffSource, path: string): { src: DiffSource; path: string } {
  if (!src.workspace) return { src, path };
  for (const r of src.workspace.repos) if (path.startsWith(r.name + '/')) return { src: r.src, path: path.slice(r.name.length + 1) };
  return { src, path };
}

/** All hunks of a source: one repo, or every workspace repo with `<repo>/` path prefixes. */
export async function loadHunks(src: DiffSource): Promise<Hunk[]> {
  if (!src.workspace) return parseDiff(await loadDiffText(src));
  const parts = await Promise.all(src.workspace.repos.map(async (r) => parseDiff(await loadDiffText(r.src), { repo: r.name })));
  return parts.flat();
}

/** The raw diff text, for change detection (`--watch`). */
export async function sourceDiffText(src: DiffSource): Promise<string> {
  if (!src.workspace) return loadDiffText(src);
  const parts = await Promise.all(src.workspace.repos.map(async (r) => `### ${r.name} ${r.src.base} ${r.src.head}\n` + (await loadDiffText(r.src))));
  return parts.join('\n');
}

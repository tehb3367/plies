// A workspace folder holding three repos (be, fe, config) plus a plain folder, each repo on a feature branch.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.com',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};
function git(args: string[], cwd: string): string {
  const r = Bun.spawnSync(['git', '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], { cwd, env });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.toString().trim();
}
function write(root: string, rel: string, data: string) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), data);
}

type RepoSpec = { name: string; base: Record<string, string>; feature: Record<string, string> };

export function makeWorkspace(root: string, specs: RepoSpec[] = DEFAULT): string {
  mkdirSync(root, { recursive: true });
  for (const spec of specs) {
    const dir = join(root, spec.name);
    mkdirSync(dir, { recursive: true });
    git(['init', '-q'], dir);
    for (const [f, c] of Object.entries(spec.base)) write(dir, f, c);
    git(['add', '-A'], dir);
    git(['commit', '-q', '-m', 'base'], dir);
    git(['checkout', '-q', '-b', 'feature'], dir);
    for (const [f, c] of Object.entries(spec.feature)) write(dir, f, c);
    git(['add', '-A'], dir);
    git(['commit', '-q', '-m', 'feature'], dir);
  }
  write(root, 'docs/notes.md', '# not a repo\n');
  return root;
}

const DEFAULT: RepoSpec[] = [
  {
    name: 'be',
    base: { 'src/api.ts': "export function getUser(id: string) {\n  return db.users.find(id);\n}\n" },
    feature: { 'src/api.ts': "export async function getUser(id: string) {\n  return await cache.wrap(`user:${id}`, () => db.users.find(id));\n}\n" },
  },
  {
    name: 'fe',
    base: { 'src/User.tsx': "export const User = ({ id }: { id: string }) => <div>{id}</div>;\n" },
    feature: { 'src/User.tsx': "export const User = ({ id }: { id: string }) => <div className=\"user\">{useUser(id).name}</div>;\n" },
  },
  {
    name: 'config',
    base: { 'cache.yaml': 'cache:\n  enabled: false\n' },
    feature: { 'cache.yaml': 'cache:\n  enabled: true\n  ttlSeconds: 60\n' },
  },
];

if (import.meta.main) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: bun workspace.ts <dir>');
  console.log(makeWorkspace(out));
}

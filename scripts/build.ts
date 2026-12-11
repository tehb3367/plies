// Builds single-file plies binaries with `bun build --compile --bytecode` for macOS arm64, macOS x64 and Linux x64.
// OpenTUI ships its native renderer as per-platform packages; missing ones are fetched with `npm pack`.
//
// `--aot` compiles the JavaScript to machine code instead (`bun build --compile --aot`, a Bun canary
// feature at the time of writing). First paint drops about 3.5x versus a plain bundle, but --aot can't
// cross-compile, so it only builds the target matching the machine it runs on.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pkg from '../package.json' with { type: 'json' };

const ROOT = join(import.meta.dir, '..');
const OPENTUI = pkg.dependencies['@opentui/core'];

// Every platform package OpenTUI may import; all but the target's are left external.
const NATIVES = ['darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64', 'linux-x64-musl', 'linux-arm64-musl'].map(
  (p) => `core-${p}`,
);

const ALL = [
  { target: 'bun-darwin-arm64', native: 'core-darwin-arm64', out: 'plies-darwin-arm64' },
  { target: 'bun-darwin-x64', native: 'core-darwin-x64', out: 'plies-darwin-x64' },
  { target: 'bun-linux-x64', native: 'core-linux-x64', out: 'plies-linux-x64' },
];

function sh(cmd: string[], cwd = ROOT): void {
  const r = Bun.spawnSync(cmd, { cwd, stdout: 'inherit', stderr: 'inherit' });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed`);
}

function ensureNative(name: string): void {
  const dest = join(ROOT, 'node_modules', '@opentui', name);
  if (existsSync(join(dest, 'package.json'))) return;
  const tmp = mkdtempSync(join(tmpdir(), 'plies-native-'));
  console.log(`fetching @opentui/${name}@${OPENTUI}`);
  sh(['npm', 'pack', '--silent', `@opentui/${name}@${OPENTUI}`], tmp);
  const tgz = [...new Bun.Glob('*.tgz').scanSync(tmp)][0];
  if (!tgz) throw new Error(`npm pack produced nothing for ${name}`);
  mkdirSync(dest, { recursive: true });
  sh(['tar', '-xzf', join(tmp, tgz), '-C', dest, '--strip-components=1']);
  rmSync(tmp, { recursive: true, force: true });
}

const args = process.argv.slice(2);
const aot = args.includes('--aot');
const only = args.filter((a) => a !== '--aot');
const HOST = `bun-${process.platform}-${process.arch}`;
let targets = only.length ? ALL.filter((t) => only.some((o) => t.out.includes(o) || t.target.includes(o))) : ALL;
if (aot) {
  const cross = targets.filter((t) => t.target !== HOST);
  if (only.length && cross.length) throw new Error(`--aot only builds for this machine (${HOST}), not ${cross.map((t) => t.target).join(', ')}`);
  targets = targets.filter((t) => t.target === HOST);
  if (!targets.length) throw new Error(`--aot: no plies target matches this machine (${HOST})`);
}
mkdirSync(join(ROOT, 'dist'), { recursive: true });
for (const t of targets) {
  ensureNative(t.native);
  console.log(`building dist/${t.out} (${t.target}${aot ? ', aot' : ''})`);
  sh([
    'bun', 'build', '--compile', '--minify',
    ...(aot ? ['--aot'] : ['--bytecode', '--format=esm', `--target=${t.target}`]),
    ...NATIVES.filter((n) => n !== t.native).flatMap((n) => ['--external', `@opentui/${n}`]),
    'src/index.ts', 'src/core/highlight-worker.ts',
    '--outfile', join('dist', t.out),
  ]);
}

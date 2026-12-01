// Turns the compiled binaries in dist/ into npm packages, the way esbuild and biome ship theirs:
//
//   plies                main package: a tiny Node launcher plus optionalDependencies on every platform package
//   plies-darwin-arm64   the macOS Apple-silicon binary   (os: darwin, cpu: arm64)
//   plies-darwin-x64     the macOS Intel binary           (os: darwin, cpu: x64)
//   plies-linux-x64      the Linux x64 binary             (os: linux,  cpu: x64, libc: glibc)
//
// npm installs only the platform package that matches the machine; the launcher finds it and runs it.
//
//   bun run scripts/npm.ts                 write the packages to dist/npm/
//   bun run scripts/npm.ts --pack          ...and npm-pack them into dist/npm/*.tgz
//   bun run scripts/npm.ts --check-tag v1.2.3   fail unless the tag matches package.json's version
//   bun run scripts/npm.ts --publish       npm publish every package (platform packages first)
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import root from '../package.json' with { type: 'json' };

const ROOT = join(import.meta.dir, '..');
const DIST = join(ROOT, 'dist');
const OUT = join(DIST, 'npm');
const NAME = 'plies';
const VERSION = root.version;
const DESCRIPTION = root.description;
const REPOSITORY = { type: 'git', url: 'git+https://github.com/tehb3367/plies.git' };

export const PLATFORMS = [
  { os: 'darwin', cpu: 'arm64', binary: 'plies-darwin-arm64' },
  { os: 'darwin', cpu: 'x64', binary: 'plies-darwin-x64' },
  { os: 'linux', cpu: 'x64', binary: 'plies-linux-x64', libc: 'glibc' },
] as const;

const pkgName = (p: (typeof PLATFORMS)[number]) => `${NAME}-${p.os}-${p.cpu}`;

function sh(cmd: string[], cwd = ROOT): string {
  const r = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'inherit' });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed`);
  return r.stdout.toString();
}

function json(path: string, data: unknown): void {
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
}

const LAUNCHER = `#!/usr/bin/env node
// Runs the plies binary for this platform, installed by npm as an optional dependency.
'use strict';
const { spawn } = require('node:child_process');

const PACKAGES = ${JSON.stringify(Object.fromEntries(PLATFORMS.map((p) => [`${p.os}-${p.cpu}`, pkgName(p)])), null, 2)};

function binaryPath() {
  if (process.env.PLIES_BINARY) return process.env.PLIES_BINARY;
  const key = process.platform + '-' + process.arch;
  const pkg = PACKAGES[key];
  if (!pkg) {
    console.error('plies: there is no build for ' + key + ' yet. Supported: ' + Object.keys(PACKAGES).join(', ') + '.');
    process.exit(1);
  }
  try {
    return require.resolve(pkg + '/bin/plies');
  } catch {
    console.error(
      'plies: the ' + pkg + ' package is missing. It is an optional dependency, so it is skipped by\\n' +
        '  --no-optional / --omit=optional installs, and on Linux it needs glibc (not musl/Alpine).\\n' +
        '  Reinstall with: npm install -g ${NAME}',
    );
    process.exit(1);
  }
}

const child = spawn(binaryPath(), process.argv.slice(2), { stdio: 'inherit' });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
child.on('error', (e) => {
  console.error('plies: ' + e.message);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  } else process.exit(code === null ? 1 : code);
});
`;

function build(): string[] {
  rmSync(OUT, { recursive: true, force: true });
  const dirs: string[] = [];
  for (const p of PLATFORMS) {
    const src = join(DIST, p.binary);
    if (!existsSync(src)) throw new Error(`missing ${src}: run \`bun run build\` first`);
    const dir = join(OUT, pkgName(p));
    mkdirSync(join(dir, 'bin'), { recursive: true });
    copyFileSync(src, join(dir, 'bin', 'plies'));
    chmodSync(join(dir, 'bin', 'plies'), 0o755);
    json(join(dir, 'package.json'), {
      name: pkgName(p),
      version: VERSION,
      description: `The ${p.os}-${p.cpu} binary for ${NAME}. Install \`${NAME}\` instead.`,
      repository: REPOSITORY,
      os: [p.os],
      cpu: [p.cpu],
      ...('libc' in p ? { libc: [p.libc] } : {}),
      files: ['bin/plies'],
      preferUnplugged: true,
    });
    writeFileSync(join(dir, 'README.md'), `# ${pkgName(p)}\n\nThe ${p.os}-${p.cpu} binary for [${NAME}](https://www.npmjs.com/package/${NAME}). Install \`${NAME}\` instead:\n\n\`\`\`sh\nnpm install -g ${NAME}\n\`\`\`\n`);
    dirs.push(dir);
  }
  const main = join(OUT, NAME);
  mkdirSync(join(main, 'bin'), { recursive: true });
  writeFileSync(join(main, 'bin', 'plies.js'), LAUNCHER);
  chmodSync(join(main, 'bin', 'plies.js'), 0o755);
  copyFileSync(join(ROOT, 'README.md'), join(main, 'README.md'));
  json(join(main, 'package.json'), {
    name: NAME,
    version: VERSION,
    description: DESCRIPTION,
    keywords: ['code-review', 'pull-request', 'diff', 'tui', 'terminal', 'agent', 'claude', 'git'],
    repository: REPOSITORY,
    homepage: 'https://github.com/tehb3367/plies#readme',
    bin: { plies: 'bin/plies.js' },
    files: ['bin/plies.js', 'README.md'],
    engines: { node: '>=18' },
    optionalDependencies: Object.fromEntries(PLATFORMS.map((p) => [pkgName(p), VERSION])),
  });
  dirs.push(main); // the main package goes last, after every package it depends on
  return dirs;
}

const args = process.argv.slice(2);
const tagIdx = args.indexOf('--check-tag');
if (tagIdx >= 0) {
  const tag = args[tagIdx + 1] ?? '';
  if (tag.replace(/^v/, '') !== VERSION) {
    console.error(`tag ${tag} does not match package.json version ${VERSION}`);
    process.exit(1);
  }
  console.log(`tag ${tag} matches version ${VERSION}`);
} else {
  const dirs = build();
  console.log(`wrote ${dirs.length} packages for ${NAME}@${VERSION} to ${OUT}`);
  if (args.includes('--pack')) for (const d of dirs) console.log(sh(['npm', 'pack', '--pack-destination', OUT], d).trim());
  if (args.includes('--publish')) {
    for (const d of dirs) {
      console.log(`publishing ${d}`);
      sh(['npm', 'publish', '--access', 'public'], d);
    }
  }
}

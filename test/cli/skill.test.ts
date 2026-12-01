import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempDir } from '../helpers.ts';

const RV = resolve(import.meta.dir, '../../src/index.ts');

test('plies skill path extracts SKILL.md with the plies frontmatter', () => {
  const home = tempDir();
  const r = Bun.spawnSync(['bun', RV, 'skill', 'path'], { env: { ...process.env, PLIES_HOME: home } });
  expect(r.exitCode).toBe(0);
  const p = r.stdout.toString().trim();
  expect(p).toBe(join(home, 'skill', 'SKILL.md'));
  const text = readFileSync(p, 'utf8');
  expect(text.startsWith('---\nname: plies\ndescription: Use when the user runs /plies')).toBe(true);
  expect(text).toContain('plies findings import --stdin');
  expect(text).toContain('plies stack set --stdin');
  expect(text).toContain('Never drop real hunks');
  expect(readFileSync(join(home, 'skill', '.version'), 'utf8').trim()).toBe('1.0.0');
});

test('plies --version and help', () => {
  expect(Bun.spawnSync(['bun', RV, '--version']).stdout.toString().trim()).toBe('1.0.0');
  expect(Bun.spawnSync(['bun', RV, 'help']).stdout.toString()).toContain('plies stack set --stdin');
  expect(Bun.spawnSync(['bun', RV, 'bogus']).exitCode).toBe(1);
});

test('release tag check: the tag must match package.json', () => {
  const script = resolve(import.meta.dir, '../../scripts/npm.ts');
  expect(Bun.spawnSync(['bun', script, '--check-tag', 'v1.0.0']).exitCode).toBe(0);
  const bad = Bun.spawnSync(['bun', script, '--check-tag', 'v9.9.9']);
  expect(bad.exitCode).toBe(1);
  expect(bad.stderr.toString()).toContain('does not match package.json version 1.0.0');
});

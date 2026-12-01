import { describe, expect, test } from 'bun:test';
import { parseDiff } from '../../src/core/diff.ts';
import { findingBody, parseFindings, placeFinding, resolvePath } from '../../src/core/findings.ts';

const hunks = parseDiff(`diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -10,4 +10,4 @@
 keep
-old line
+new line
 tail
 end
@@ -40,2 +40,3 @@
 forty
+added
 more
diff --git a/img.png b/img.png
Binary files a/img.png and b/img.png differ
`);

describe('review findings', () => {
  test('parse the /code-review shape and plain arrays; reject bad input with every reason', () => {
    const ok = parseFindings({ findings: [{ file: './src/a.ts', line: 11, summary: 's', severity: 'important', failure_scenario: 'f', category: 'correctness', short_summary: 'x' }] });
    expect(ok.errors).toEqual([]);
    expect(ok.findings[0]).toMatchObject({ file: 'src/a.ts', line: 11, severity: 'important', failure_scenario: 'f' });
    expect(parseFindings([{ file: 'b/src/a.ts', summary: 's' }]).findings[0]!.file).toBe('src/a.ts');
    expect(parseFindings({ nope: 1 }).errors).toEqual(['expected an array of findings, or { "findings": [...] }']);
    const bad = parseFindings([{ summary: 's' }, { file: 'a', summary: '' }, { file: 'a', summary: 's', line: 0 }, { file: 'a', summary: 's', severity: 'huge' }]);
    expect(bad.errors).toEqual([
      'findings[0].file is required',
      'findings[1].summary is required',
      'findings[2].line must be a positive whole number',
      'findings[3].severity must be one of important, pre_existing, nit',
    ]);
  });

  test('placed on the hunk and line they name: new side, then removed lines', () => {
    const added = placeFinding({ file: 'src/a.ts', line: 11, summary: 's' }, hunks);
    expect(added.ok && [added.hunk.id, added.line, added.nearby]).toEqual([hunks[0]!.id, { side: 'new', number: 11 }, false]);
    const ctx = placeFinding({ file: 'src/a.ts', line: 41, summary: 's' }, hunks);
    expect(ctx.ok && ctx.hunk.id).toBe(hunks[1]!.id);
    const old = placeFinding({ file: 'src/a.ts', line: 13, summary: 's' }, hunks); // only exists as context on both sides
    expect(old.ok && old.line).toEqual({ side: 'new', number: 13 });
  });

  test('a line outside the diff goes on the nearest hunk; a file outside the diff is not placed', () => {
    const near = placeFinding({ file: 'src/a.ts', line: 35, summary: 's' }, hunks);
    expect(near.ok && [near.hunk.id, near.line, near.nearby]).toEqual([hunks[1]!.id, undefined, true]);
    const whole = placeFinding({ file: 'img.png', summary: 's' }, hunks);
    expect(whole.ok && whole.hunk.id).toBe(hunks[2]!.id);
    const missing = placeFinding({ file: 'src/b.ts', line: 1, summary: 's' }, hunks);
    expect(missing).toEqual({ ok: false, reason: 'src/b.ts is not in this diff' });
  });

  test('workspace paths: --repo prefixes, and an unambiguous repo-relative path resolves alone', () => {
    const ws = [
      ...parseDiff('--- a/src/api.ts\n+++ b/src/api.ts\n@@ -1 +1 @@\n-a\n+b\n', { repo: 'be' }),
      ...parseDiff('--- a/src/User.tsx\n+++ b/src/User.tsx\n@@ -1 +1 @@\n-a\n+b\n', { repo: 'fe' }),
      ...parseDiff('--- a/src/api.ts\n+++ b/src/api.ts\n@@ -1 +1 @@\n-c\n+d\n', { repo: 'gw' }),
    ];
    expect(resolvePath('src/api.ts', ws, 'be')).toBe('be/src/api.ts');
    expect(resolvePath('src/User.tsx', ws)).toBe('fe/src/User.tsx');
    expect(resolvePath('src/api.ts', ws)).toBeNull(); // in two repos: needs --repo
    expect(resolvePath('be/src/api.ts', ws)).toBe('be/src/api.ts');
  });

  test('body includes the failure scenario', () => {
    expect(findingBody({ file: 'a', summary: ' Drops writes ', failure_scenario: 'Disk full' })).toBe('Drops writes\n\nWhen: Disk full');
  });
});

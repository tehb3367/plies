import type { FindingSeverity, Hunk } from './types.ts';

/**
 * Review findings from tools like Claude Code's /code-review, in the shape they report them
 * (`{ file, line, summary, failure_scenario, severity, category, short_summary, verdict }`), placed onto
 * the hunks of the diff under review. No UI imports.
 */

export type FindingInput = {
  file: string;
  line?: number;
  summary: string;
  failure_scenario?: string;
  severity?: FindingSeverity;
  category?: string;
  short_summary?: string;
  verdict?: string;
};

export type Placement =
  | { ok: true; hunk: Hunk; line?: { side: 'new' | 'old'; number: number }; nearby: boolean; path: string }
  | { ok: false; reason: string };

const SEVERITIES: FindingSeverity[] = ['important', 'pre_existing', 'nit'];

/** Validate the import payload: an array of findings, or `{ findings: [...] }` (the /code-review shape). */
export function parseFindings(input: unknown): { findings: FindingInput[]; errors: string[] } {
  const raw = Array.isArray(input) ? input : (input as { findings?: unknown })?.findings;
  const errors: string[] = [];
  if (!Array.isArray(raw)) return { findings: [], errors: ['expected an array of findings, or { "findings": [...] }'] };
  const findings: FindingInput[] = [];
  raw.forEach((f, i) => {
    const o = f as Record<string, unknown>;
    if (typeof o !== 'object' || o === null) return errors.push(`findings[${i}] must be an object`);
    if (typeof o.file !== 'string' || !o.file) return errors.push(`findings[${i}].file is required`);
    if (typeof o.summary !== 'string' || !o.summary.trim()) return errors.push(`findings[${i}].summary is required`);
    if (o.line !== undefined && (typeof o.line !== 'number' || !Number.isInteger(o.line) || o.line < 1))
      return errors.push(`findings[${i}].line must be a positive whole number`);
    if (o.severity !== undefined && !SEVERITIES.includes(o.severity as FindingSeverity))
      return errors.push(`findings[${i}].severity must be one of ${SEVERITIES.join(', ')}`);
    const str = (k: string) => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string) : undefined);
    findings.push({
      file: o.file.replace(/^\.\//, '').replace(/^[ab]\//, ''),
      line: o.line as number | undefined,
      summary: o.summary,
      failure_scenario: str('failure_scenario'),
      severity: o.severity as FindingSeverity | undefined,
      category: str('category'),
      short_summary: str('short_summary'),
      verdict: str('verdict'),
    });
  });
  return { findings, errors };
}

/** The diff path a finding's file refers to: exact, or (in a workspace) `<repo>/<file>`. */
export function resolvePath(file: string, hunks: Hunk[], repo?: string): string | null {
  const paths = [...new Set(hunks.map((h) => h.path))];
  const want = repo ? `${repo}/${file}` : file;
  if (paths.includes(want)) return want;
  if (!repo) {
    const inRepo = paths.filter((p) => p.endsWith('/' + file) && hunks.some((h) => h.path === p && h.repo && p === `${h.repo}/${file}`));
    if (inRepo.length === 1) return inRepo[0]!;
  }
  return null;
}

/**
 * Put a finding on the hunk holding its line (new side first, then old). A line outside every hunk of the
 * file goes on the nearest hunk, unanchored and marked `nearby`; a file that isn't in the diff can't be placed.
 */
export function placeFinding(f: FindingInput, hunks: Hunk[], repo?: string): Placement {
  const path = resolvePath(f.file, hunks, repo);
  if (!path) return { ok: false, reason: `${repo ? `${repo}/` : ''}${f.file} is not in this diff` };
  const inFile = hunks.filter((h) => h.path === path);
  if (f.line === undefined) return { ok: true, hunk: inFile[0]!, nearby: false, path };
  for (const h of inFile)
    if (h.lines.some((l) => l.kind !== 'del' && l.newNo === f.line)) return { ok: true, hunk: h, line: { side: 'new', number: f.line }, nearby: false, path };
  for (const h of inFile)
    if (h.lines.some((l) => l.kind === 'del' && l.oldNo === f.line)) return { ok: true, hunk: h, line: { side: 'old', number: f.line }, nearby: false, path };
  const distance = (h: Hunk) => {
    if (h.pseudo) return Number.MAX_SAFE_INTEGER;
    const start = h.newStart;
    const end = h.newStart + Math.max(0, h.newLines - 1);
    return f.line! < start ? start - f.line! : f.line! > end ? f.line! - end : 0;
  };
  const nearest = [...inFile].sort((a, b) => distance(a) - distance(b))[0]!;
  return { ok: true, hunk: nearest, nearby: true, path };
}

/** The comment body shown for a finding. */
export function findingBody(f: FindingInput): string {
  let body = f.summary.trim();
  if (f.failure_scenario) body += `\n\nWhen: ${f.failure_scenario.trim()}`;
  return body;
}

import { readFileSync } from 'node:fs';
import { RvError } from '../core/git.ts';
import { flagBool, flagStr, parseArgs, rejectUnknown } from './args.ts';
import { call } from './client.ts';
import { COMMON, session } from './common.ts';
import { emit, readStdin } from './output.ts';

type ImportResult = {
  imported: number;
  ids: string[];
  duplicates: number;
  nearby: { id: string; file: string; line?: number }[];
  skipped: { file: string; line?: number; reason: string }[];
};

/** plies findings import --stdin | --file f [--repo name] [--source name] */
export async function run(argv: string[]): Promise<number> {
  const p = parseArgs(argv, ['json', 'stdin']);
  if (p.positionals[0] !== 'import') throw new RvError('usage: plies findings import --stdin | --file findings.json [--repo <name>] [--source <skill>]');
  rejectUnknown(p, [...COMMON, 'stdin', 'file', 'repo', 'source']);
  const file = flagStr(p, 'file');
  if (!file && !flagBool(p, 'stdin')) throw new RvError('plies findings import needs --stdin or --file <findings.json>');
  const text = file ? readFileSync(file, 'utf8') : await readStdin();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new RvError(`findings are not valid JSON: ${(e as Error).message}`);
  }
  const e = await session(p);
  const { data } = await call<ImportResult>(e, 'POST', '/findings', {
    findings: parsed,
    repo: flagStr(p, 'repo'),
    source: flagStr(p, 'source'),
  });
  emit(flagBool(p, 'json'), data, () =>
    [
      `imported ${data.imported} finding${data.imported === 1 ? '' : 's'}${data.duplicates ? `, ${data.duplicates} already there` : ''}`,
      ...data.nearby.map((n) => `  ${n.file}${n.line ? `:${n.line}` : ''} is outside the diff; attached to the nearest hunk`),
      ...data.skipped.map((s) => `  skipped ${s.file}${s.line ? `:${s.line}` : ''}: ${s.reason}`),
    ].join('\n'),
  );
  return 0;
}

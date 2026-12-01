import { createHash } from 'node:crypto';
import { log } from '../core/paths.ts';
import type { DiffSource } from '../core/types.ts';
import { sourceDiffText } from '../core/workspace.ts';
import type { Session } from './session.ts';

export type WatchOptions = {
  /** Shortest gap between checks. */
  intervalMs?: number;
  /** A check that takes longer than this pushes the next one out (big repos). */
  backoffFactor?: number;
  maxIntervalMs?: number;
};

export const LOCAL_INTERVAL_MS = 1500;
/** PR sessions ask GitHub for new pushes on every check, so they check far less often. */
export const PR_INTERVAL_MS = 30_000;

async function diffHash(src: DiffSource): Promise<string> {
  return createHash('sha1').update(src.base + src.head).update(await sourceDiffText(src)).digest('hex');
}

/**
 * Reload the session whenever its diff changes: new commits, edits in the working tree (with --worktree),
 * or new pushes to a PR. Follows the session's current range, including one set with `plies reload -- <args>`.
 * Returns a function that stops watching.
 */
export function startWatch(session: Session, opts: WatchOptions = {}): () => void {
  const base = opts.intervalMs ?? (session.src.prNumber !== undefined ? PR_INTERVAL_MS : LOCAL_INTERVAL_MS);
  const factor = opts.backoffFactor ?? 5;
  const max = opts.maxIntervalMs ?? Math.max(base, 30_000);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last: string | null = null;
  let lastError = '';

  const tick = async () => {
    let delay = base;
    const t0 = performance.now();
    try {
      const src = await session.resolveCurrent();
      const h = await diffHash(src);
      if (last !== null && h !== last && !stopped) await session.reload();
      last = h;
      lastError = '';
      // A slow diff (huge repo) spaces the checks out so watching never hogs the machine.
      delay = Math.min(max, Math.max(base, (performance.now() - t0) * factor));
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== lastError) log(`watch: ${msg}`);
      lastError = msg;
      delay = Math.min(max, base * 4);
    }
    if (!stopped) {
      timer = setTimeout(tick, delay);
      (timer as { unref?: () => void }).unref?.();
    }
  };
  timer = setTimeout(tick, 0);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

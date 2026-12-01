import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function pliesHome(): string {
  return process.env.PLIES_HOME ?? join(homedir(), '.plies');
}

export function sessionsDir(): string {
  return join(pliesHome(), 'sessions');
}

export function cacheDir(): string {
  const base = process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache');
  return join(base, 'plies');
}

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  return join(base, 'plies');
}

/** Append a line to ~/.plies/plies.log. Never throws. */
export function log(message: string): void {
  try {
    mkdirSync(pliesHome(), { recursive: true });
    appendFileSync(join(pliesHome(), 'plies.log'), `${new Date().toISOString()} ${message}\n`);
  } catch {
    /* ignore */
  }
}

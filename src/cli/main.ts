import { RvError } from '../core/git.ts';
import { VERSION } from '../version.ts';
import type { UiRunner, SubmitterFactory } from './start.ts';

export const HELP = `plies ${VERSION} — review large PRs as agent-planned layers

Open a review (human):
  plies diff [range] [-- paths]   --staged --worktree --watch --theme <name> --transparent --learn
                                  run in a folder of repos (or pass --workspace <dir|file.code-workspace>,
                                  --repos be,fe) to review them all as one workspace
  plies pr <number or url>        same flags as plies diff
  plies reload [-- <diff args>]   reload the open session, optionally with a new range

Agent commands (all take --json and --session <id>):
  plies session list
  plies review [--patch] [--layer <id>] [--unreviewed]
  plies stack get
  plies stack set --stdin | --file plan.json
  plies note add --hunk <id> --body <md> [--line new:42] [--stdin]
  plies comments [--kind ask] [--pending]
  plies reply --to <commentId> --body <md> [--stdin]
  plies findings import --stdin | --file f.json [--repo <name>] [--source <skill>]
  plies wait [--timeout 600]
  plies navigate --layer <id> | --hunk <id> | --comment <id>
  plies status
  plies export --md [--out file]
  plies submit [--event comment|approve|request-changes|draft] [--include-asks]
  plies skill path

Exit codes: 0 ok, 1 error, 2 plan validation failed, 3 no live session, 4 bad token or version mismatch.
`;

export type Hooks = { ui: UiRunner | null; submitter?: SubmitterFactory };

export async function main(argv: string[], hooks: Hooks): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(HELP);
      return 0;
    case '--version':
    case 'version':
      process.stdout.write(`${VERSION}\n`);
      return 0;
    case 'diff':
      return (await import('./start.ts')).runDiff(rest, hooks.ui);
    case 'pr':
      return (await import('./start.ts')).runPr(rest, hooks.ui, hooks.submitter);
    case 'reload':
      return (await import('./reload.ts')).run(rest);
    case 'session':
      return (await import('./session-list.ts')).run(rest);
    case 'review':
      return (await import('./review.ts')).run(rest);
    case 'stack':
      return (await import('./stack.ts')).run(rest);
    case 'note':
      return (await import('./note.ts')).run(rest);
    case 'comments':
      return (await import('./comments.ts')).run(rest);
    case 'findings':
      return (await import('./findings.ts')).run(rest);
    case 'reply':
      return (await import('./reply.ts')).run(rest);
    case 'wait':
      return (await import('./wait.ts')).run(rest);
    case 'navigate':
      return (await import('./navigate.ts')).run(rest);
    case 'status':
      return (await import('./status.ts')).run(rest);
    case 'export':
      return (await import('./export.ts')).run(rest);
    case 'submit':
      return (await import('./submit.ts')).run(rest);
    case 'skill':
      return (await import('./skill.ts')).run(rest);
    default:
      throw new RvError(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

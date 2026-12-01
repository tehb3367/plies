export type DiffLine = {
  kind: 'add' | 'del' | 'ctx';
  oldNo?: number;
  newNo?: number;
  text: string;
  /** Set when the line is followed by "\ No newline at end of file". */
  noNewline?: boolean;
};

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'binary' | 'mode';

export type Hunk = {
  id: string;
  path: string;
  oldPath?: string;
  fileStatus: FileStatus;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
  /** True for binary, pure-rename, mode-only and empty-file pseudo-hunks. */
  pseudo?: boolean;
  /** Workspace sessions: the repo this hunk belongs to. `path` then starts with `<repo>/`. */
  repo?: string;
};

export type Risk = 'low' | 'med' | 'high';

export type Layer = {
  id: string;
  group?: string;
  title: string;
  why: string;
  risk: Risk;
  dependsOn?: string[];
  hunks: string[];
  /** Learning mode: a longer, plain-language explanation for people new to code (at most 2000 characters). */
  explain?: string;
};

export type Plan = { version: 1; title: string; summary?: string; layers: Layer[] };

export type CommentKind = 'review' | 'ask' | 'note' | 'reply' | 'finding';
export type CommentStatus = 'draft' | 'pending' | 'answered' | 'resolved';

export type Comment = {
  id: string;
  hunkId: string;
  line?: { side: 'old' | 'new'; number: number };
  author: 'human' | 'agent';
  kind: CommentKind;
  parentId?: string;
  body: string;
  status: CommentStatus;
  createdAt: string;
  /** Set once an ask has been handed to an agent through `plies wait`. */
  deliveredAt?: string;
  /** Set once a review comment has been posted to GitHub. */
  postedAt?: string;
  /** Set on asks made in learning mode: answer for someone new to code. */
  learning?: boolean;
  /** Set on `finding` comments: an automated review finding (for example from Claude Code's /code-review). */
  finding?: FindingMeta;
};

export type FindingSeverity = 'important' | 'pre_existing' | 'nit';

export type FindingMeta = {
  /** Where it came from, e.g. "code-review". */
  source: string;
  severity?: FindingSeverity;
  category?: string;
  /** One-line label (the finding's short_summary). */
  short?: string;
  /** Concrete inputs or state that make it go wrong (failure_scenario). */
  scenario?: string;
  verdict?: string;
  /** The file and line exactly as the finding gave them. */
  file: string;
  givenLine?: number;
  /** True when the line wasn't in the diff and the finding was attached to the nearest hunk instead. */
  nearby?: boolean;
  /** The review comment created when the reviewer accepted this finding. */
  acceptedAs?: string;
};

export type SavedState = {
  plan: Plan | null;
  reviewed: Record<string, string>;
  comments: Comment[];
  updatedAt: string;
};

/** What a session diffs. `head` may be the index or the working tree. */
export type DiffSource = {
  repoRoot: string;
  gitDir: string;
  /** Resolved base commit SHA. */
  base: string;
  /** Resolved head commit SHA, or the special values for index / working tree. */
  head: string;
  headMode: 'commit' | 'index' | 'worktree';
  baseLabel: string;
  headLabel: string;
  /** Key used for the saved state file. */
  key: string;
  paths: string[];
  prNumber?: number;
  prUrl?: string;
  prRepo?: string;
  /** Set for a multi-repo workspace session; each repo has its own source. */
  workspace?: WorkspaceInfo;
};

export type WorkspaceRepo = { name: string; src: DiffSource };

export type WorkspaceInfo = {
  /** Display name: the folder or the .code-workspace file name. */
  name: string;
  root: string;
  /** Where the workspace was read from: a folder scan or a VS Code .code-workspace file. */
  from: 'folder' | 'code-workspace';
  repos: WorkspaceRepo[];
  /** Repos found but left out, with why (for example no default branch). */
  skipped: { name: string; root: string; reason: string }[];
};

export type FileSummary = {
  path: string;
  oldPath?: string;
  status: FileStatus;
  hunks: Hunk[];
};

export const UNSTACKED_ID = 'Unstacked';

/** Unstacked layers: `Unstacked`, or `Unstacked:<repo>` per repo in a workspace. */
export function isUnstackedId(id: string): boolean {
  return id === UNSTACKED_ID || id.startsWith(UNSTACKED_ID + ':');
}
export const UNPLACED_ID = 'Unplaced';

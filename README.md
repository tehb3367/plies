# rv

Terminal tool for reviewing large PRs as agent-planned layers. Bring your own agent via the bundled skill.

Your coding agent breaks a PR (or local branch) into ordered **layers**, each with a title, a "why" and a
risk level, and guarantees every hunk is in exactly one layer so nothing gets skipped. You review layer by
layer in the terminal, ask the agent questions inline, and submit the review to GitHub or export it as
markdown.

See [SPEC.md](SPEC.md) for the full build spec.

## Install

Download the binary for your platform from the releases page (`rv-darwin-arm64`, `rv-darwin-x64`,
`rv-linux-x64`), put it on your `PATH` as `rv`, and make it executable. Or run from source with
[Bun](https://bun.sh):

```sh
bun install
bun run src/index.ts diff          # or: bun link, then rv diff
bun run build                      # single binaries in dist/
```

`rv pr` and `rv submit` need the GitHub CLI (`gh`), logged in with `gh auth login`.

## Quick start

```sh
rv diff                 # review merge-base(origin/HEAD, HEAD)..HEAD
rv diff main..feature   # or a..b, a...b, a single ref; -- paths to limit
rv diff --worktree      # include uncommitted changes; --staged for the index
rv diff --no-watch      # don't reload by itself when the diff changes
rv pr 482               # review a GitHub PR (number or URL)
```

Then, in your agent (in the same repo): *"plan this review in rv"*. With the skill loaded, the agent reads
the diff with `rv review`, posts a plan with `rv stack set`, and answers your questions with `rv wait` and
`rv reply`. Without an agent, rv still works: everything sits in one `Unstacked` layer in file order.

## Live updates

rv watches the diff and reloads by itself when it changes, so you can leave it open while you or your
agent work: new commits show up, and with `--worktree` so do uncommitted edits and new files. Local
sessions check every 1.5 seconds (less often if a diff is slow to compute); PR sessions check GitHub for
new pushes every 30 seconds.

The plan is kept across reloads. New changes land in an `Unplaced` layer with a "plan is stale" banner,
reviewed marks stay on chunks that didn't change, and a chunk that changed again comes back unreviewed.

Turn it off with `--no-watch` or `watch = false` in the config; `R` or `rv reload` then reloads by hand.
Plans, replies, notes and `rv navigate` from the agent always appear immediately, watch or not.

## Keys

| Key | Action |
| --- | --- |
| `j` / `k`, arrows | Move cursor |
| `Ctrl-d` / `Ctrl-u` | Half page down / up |
| `g` / `G` | Top / bottom of layer |
| `n` / `p` | Next / previous hunk |
| `]` / `[` | Next / previous layer |
| `N` | Next unreviewed hunk in any layer |
| `Tab` | Switch pane focus; `Enter` opens a layer |
| `space` | Mark hunk reviewed and move on (again to unmark) |
| `V` | Mark the whole layer reviewed |
| `o` | Expand or collapse the hunk |
| `c` | Review comment on the cursor line |
| `?` | Ask the agent about the cursor line |
| `e` / `d` / `r` | Edit own comment / delete a draft / resolve thread |
| `S` | Send all draft asks to the agent |
| `E` | Export markdown (clipboard via OSC 52, and `<git dir>/rv/export.md`) |
| `P` | Submit to GitHub (Comment, Approve, Request changes, Draft) |
| `R` | Reload the diff |
| `w` | Toggle line wrap (on by default in compact layouts) |
| `b` | Toggle layers pane |
| `L` | Learning mode on/off |
| `x` | Ask the agent to explain the cursor line for a beginner |
| `H` | Help |
| `q` | Quit (confirms if asks are unsent or review comments unsubmitted) |

In the comment editor: `Enter` saves, `Ctrl-j` adds a newline, `Ctrl-e` opens `$EDITOR`, `Esc` cancels.
Mouse: the wheel scrolls the pane under the pointer, and clicking a layer opens it.

## Multi-repo workspaces

If a project lives in several repos side by side (say `be/`, `fe/` and `config/` in one folder, the way a
VS Code multi-root workspace holds them), run rv from that folder:

```sh
cd ~/code/myproject        # holds be/, fe/, config/
rv diff                    # every repo, each against its own default branch
rv diff --worktree         # include uncommitted changes in every repo
rv diff main..HEAD         # the same range in every repo
rv diff -- be/src fe       # only be/src and all of fe
rv diff --repos be,fe      # only some repos
rv diff --workspace ~/code/myproject.code-workspace
```

- rv notices it isn't inside a git repo and reviews the repos below it (one level down, or two if the
  first level has none). If the folder has a single `.code-workspace` file, its `folders` (and their
  names) are used instead; `--workspace <dir or file>` picks one explicitly.
- File paths carry the repo name as a coloured badge (`be src/api.ts`). Without a plan, the layers pane
  lists one layer per repo. With the skill, the agent plans **across** repos (config, then backend, then
  frontend) so a change and the code that depends on it sit in neighbouring layers.
- Agent commands work from the workspace folder or from inside any of its repos.
- A repo whose range can't be resolved (for example no `main` and no `origin/HEAD`) is skipped with a
  notice; `rv review --json` lists why. The review state lives in `~/.rv/workspaces/`.
- Workspace reviews export to markdown (`E`); to post to GitHub, run `rv pr` inside the repo that has the PR.

Per-workspace settings go in a `.rv.toml` in the workspace folder:

```toml
[workspace]
repos = ["be", "fe", "config"]        # optional: only these
[workspace.ranges]
config = "origin/release..HEAD"       # optional: a different range for one repo
```

## Small screens and phones

rv adapts to the terminal size, so it works over SSH from a phone (Termius, Blink, a mobile terminal app):

- **Under 100 columns** the layers pane hides; `b` (or `Tab`) opens it as an overlay, `Enter` picks a layer.
- **Under 60 columns or 24 rows** rv switches to a compact layout: no pane border (the layer title is a
  single row), one line-number column instead of two, line wrap on by default (breaking at word
  boundaries; `w` toggles it), shortened paths, and a short header and key hint line. Help (`H`) scrolls
  with `j`/`k`, and dialogs wrap to the screen.
- **Under 24×8** rv shows a "terminal too small" notice until you resize.

Touch scrolling arrives as mouse-wheel events and scrolls the pane under your finger. Without an `Esc` key,
saving an empty comment also closes the editor.

## Learning mode

For people who don't read code yet but want to learn from reviewing it. Turn it on with
`rv diff --learn` (or `rv pr <n> --learn`), `learn = true` in the config, or `L` at any time.

- **Learn panel:** a panel under the diff explains whatever the cursor is on, with no agent needed:
  what green `+` and red `-` lines mean, what a hunk's `@@ -40,6 +40,9 @@` address says, what kind of
  file this is (TypeScript, Python, Go, a lockfile, an image…), what each risk level means, and the code
  words on the current line (`import`, `async`, `await`, `=>`, `def`, `func`, JSX tags, comments, strings
  and more).
- **`x` explains a line:** sends the agent "Explain this line to me like I'm new to code" for the cursor
  line in one press (no need to type a question or press `S`).
- **Beginner plans and answers:** rv tells the agent learning mode is on. Following the skill, it adds a
  plain-language `explain` to each layer (shown on the layer card as "In plain words") and answers
  questions from the basics.

Learning mode works in compact layouts too; on a phone the panel takes three or four rows.

## Install the agent skill

The skill ships inside the binary. `rv skill path` extracts it to `~/.rv/skill/SKILL.md` (refreshed when
rv is upgraded) and prints the path. Link it into your agent's skills folder:

**Claude Code**

```sh
mkdir -p ~/.claude/skills/rv-review
ln -sf "$(rv skill path)" ~/.claude/skills/rv-review/SKILL.md
```

**Codex**

```sh
mkdir -p ~/.codex/skills/rv-review
ln -sf "$(rv skill path)" ~/.codex/skills/rv-review/SKILL.md
```

**opencode**

```sh
mkdir -p ~/.config/opencode/skills/rv-review
ln -sf "$(rv skill path)" ~/.config/opencode/skills/rv-review/SKILL.md
```

(opencode also picks up skills from `~/.claude/skills`, so the Claude Code link works for both.)

**Any other agent**: paste the contents of `cat "$(rv skill path)"` into its instructions. It only needs
to be able to run shell commands.

## Agent CLI

Every agent command takes `--json` and `--session <id>`, and talks to the live session for the current
repo.

| Command | Does |
| --- | --- |
| `rv session list` | Live sessions |
| `rv review [--patch] [--layer <id>] [--unreviewed]` | Files and hunks, with stable hunk ids |
| `rv stack get` | The current plan, `stale` and `newHunks` |
| `rv stack set --stdin \| --file p.json` | Validate and install a plan (exit 2 with the problems) |
| `rv note add --hunk <id> --body <md> [--line new:42]` | Agent note |
| `rv comments [--kind ask] [--pending]` | Comments |
| `rv reply --to <id> --body <md>` | Answer an ask |
| `rv wait [--timeout 600]` | Block until asks arrive or the review ends |
| `rv navigate --layer\|--hunk\|--comment <id>` | Move the TUI |
| `rv status` | Progress per layer |
| `rv export --md [--out f]` | Markdown review |
| `rv submit [--event comment\|approve\|request-changes\|draft] [--include-asks]` | Post the GitHub review |
| `rv reload [-- <diff args>]` | Reload, optionally with a new range |
| `rv skill path` | Path of the bundled SKILL.md |

Exit codes: `0` ok, `1` error, `2` plan validation failed, `3` no live session, `4` bad token or version
mismatch.

## Config

`~/.config/rv/config.toml`, overridden by `<repo>/.rv.toml`, overridden by flags:

```toml
theme = "synthwave-84"   # any bundled Shiki theme, or a path to a VS Code theme JSON
transparent = false      # true: leave the terminal background unpainted
learn = false            # true: start in learning mode (plain-language explanations)
watch = true             # false: don't reload by itself (same as --no-watch)

[asks]
autoSend = false         # true: asks go to the agent as soon as you save them

[highlight]
maxFileLines = 5000
maxFileBytes = 500000
skip = ["*.lock", "package-lock.json", "pnpm-lock.yaml", "*.min.js"]

[layout]
sidebarWidth = 34
wrap = false

[keys]                   # override any binding, e.g.
ask = "?"
send = "S"
```

Colours come from the theme's `colors` map (editor background, sidebar, line numbers, focus border, diff
tints, ANSI colours). rv targets truecolor; if `COLORTERM` isn't `truecolor` or `24bit`, colours are
quantized to the 256-colour palette.

## Files

- `~/.rv/sessions/<id>.json`: registry of live sessions (port and token, mode 0600, removed on exit).
- `<git dir>/rv/<key>.json`: saved plan, reviewed marks and comments, restored when you reopen the same
  range or PR (`~/.rv/workspaces/<id>/rv/` for multi-repo workspaces).
- `~/.cache/rv/tokens/`: highlighting cache.
- `~/.rv/rv.log`: diagnostics (grammar failures, worker errors).

## Development

```sh
bun test                # unit and integration tests
bun run typecheck
bash test/e2e.sh        # end-to-end suite in tmux
bun run build           # binaries for macOS arm64, macOS x64 and Linux x64
```

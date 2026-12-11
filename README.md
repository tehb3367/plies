# plies

Terminal tool for reviewing large PRs as agent-planned layers. Bring your own agent via the bundled skill.

Your coding agent breaks a PR (or local branch) into ordered **layers**, each with a title, a "why" and a
risk level, and guarantees every hunk is in exactly one layer so nothing gets skipped. You review layer by
layer in the terminal, ask the agent questions inline, and submit the review to GitHub or export it as
markdown.

See [SPEC.md](SPEC.md) for the full build spec (written when the tool was still called `rv`).

## Install

```sh
npm install -g plies
plies --version
```

The package ships a compiled binary for **macOS (Apple silicon and Intel)** and **Linux x64 (glibc)**;
npm downloads only the one for your machine, so nothing else (not even Bun) is needed. You can also run it
without installing: `npx plies diff`.

`plies pr` and `plies submit` need the GitHub CLI (`gh`), logged in with `gh auth login`.

From source, with [Bun](https://bun.sh):

```sh
bun install
bun run src/index.ts diff          # or: bun link, then plies diff
bun run build                      # single binaries in dist/
```

## Quick start

```sh
plies diff                 # review merge-base(origin/HEAD, HEAD)..HEAD
plies diff main..feature   # or a..b, a...b, a single ref; -- paths to limit
plies diff --worktree      # include uncommitted changes; --staged for the index
plies diff --watch         # reload by itself when the diff changes
plies pr 482               # review a GitHub PR (number or URL)
```

Then, in your agent (in the same repo): *"plan this review in plies"*. With the skill loaded, the agent reads
the diff with `plies review`, posts a plan with `plies stack set`, and answers your questions with `plies wait` and
`plies reply`. Without an agent, plies still works: everything sits in one `Unstacked` layer in file order.

## Plan and review in one go: `/plies`

With the skill installed, run `/plies` in your agent (Claude Code, Codex, opencode…) while a plies
session is open. The agent:

1. reads the diff and posts a layered plan,
2. runs **your preferred code-review skill** over the same change and puts its findings into plies,
3. stays in the loop to answer your questions.

Findings appear inline on the lines they're about, coloured by severity (important, pre-existing, nit),
with a count in the header. `F` jumps to the next one, `a` keeps a finding as your own review comment (so it
is posted with the review when you submit), and `r` dismisses it. Findings you don't accept are never
posted.

Which review skill: one you name (`/plies use security-review`), else the one in your config, else one your
own agent instructions name, else `/code-review` if you have it, else the agent reviews the change itself.
To pin it:

```toml
# ~/.config/plies/config.toml or <repo>/.plies.toml
[review]
skill = "code-review"
```

Agents put findings in with `plies findings import`, using the same JSON shape `/code-review` reports
(`file`, `line`, `summary`, `severity`, `failure_scenario`, …). A finding on a line just outside the diff
is attached to the nearest chunk; one for a file that isn't in the diff is reported back as skipped.

## Picking up new changes

Press `R` (or have your agent run `plies reload`) after code changes to reload the diff. With `--worktree`
that includes uncommitted edits and new files. Plans, replies, notes and `plies navigate` from the agent
appear immediately without a reload.

The plan is kept across reloads. New changes land in an `Unplaced` layer with a "plan is stale" banner,
reviewed marks stay on chunks that didn't change, and a chunk that changed again comes back unreviewed.

To have plies reload by itself, start it with `--watch`: local sessions check every 1.5 seconds (less often
if a diff is slow to compute), PR sessions check GitHub for new pushes every 30 seconds.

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
| `a` | Keep a review finding as your own review comment |
| `F` | Jump to the next open review finding |
| `S` | Send all draft asks to the agent |
| `E` | Export markdown (clipboard via OSC 52, and `<git dir>/plies/export.md`) |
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
VS Code multi-root workspace holds them), run plies from that folder:

```sh
cd ~/code/myproject        # holds be/, fe/, config/
plies diff                    # every repo, each against its own default branch
plies diff --worktree         # include uncommitted changes in every repo
plies diff main..HEAD         # the same range in every repo
plies diff -- be/src fe       # only be/src and all of fe
plies diff --repos be,fe      # only some repos
plies diff --workspace ~/code/myproject.code-workspace
```

- plies notices it isn't inside a git repo and reviews the repos below it (one level down, or two if the
  first level has none). If the folder has a single `.code-workspace` file, its `folders` (and their
  names) are used instead; `--workspace <dir or file>` picks one explicitly.
- File paths carry the repo name as a coloured badge (`be src/api.ts`). Without a plan, the layers pane
  lists one layer per repo. With the skill, the agent plans **across** repos (config, then backend, then
  frontend) so a change and the code that depends on it sit in neighbouring layers.
- Agent commands work from the workspace folder or from inside any of its repos.
- A repo whose range can't be resolved (for example no `main` and no `origin/HEAD`) is skipped with a
  notice; `plies review --json` lists why. The review state lives in `~/.plies/workspaces/`.
- Workspace reviews export to markdown (`E`); to post to GitHub, run `plies pr` inside the repo that has the PR.

Per-workspace settings go in a `.plies.toml` in the workspace folder:

```toml
[workspace]
repos = ["be", "fe", "config"]        # optional: only these
[workspace.ranges]
config = "origin/release..HEAD"       # optional: a different range for one repo
```

## Small screens and phones

plies adapts to the terminal size, so it works over SSH from a phone (Termius, Blink, a mobile terminal app):

- **Under 100 columns** the layers pane hides; `b` (or `Tab`) opens it as an overlay, `Enter` picks a layer.
- **Under 60 columns or 24 rows** plies switches to a compact layout: no pane border (the layer title is a
  single row), one line-number column instead of two, line wrap on by default (breaking at word
  boundaries; `w` toggles it), shortened paths, and a short header and key hint line. Help (`H`) scrolls
  with `j`/`k`, and dialogs wrap to the screen.
- **Under 24×8** plies shows a "terminal too small" notice until you resize.

Touch scrolling arrives as mouse-wheel events and scrolls the pane under your finger. Without an `Esc` key,
saving an empty comment also closes the editor.

## Learning mode

For people who don't read code yet but want to learn from reviewing it. Turn it on with
`plies diff --learn` (or `plies pr <n> --learn`), `learn = true` in the config, or `L` at any time.

- **Learn panel:** a panel under the diff explains whatever the cursor is on, with no agent needed:
  what green `+` and red `-` lines mean, what a hunk's `@@ -40,6 +40,9 @@` address says, what kind of
  file this is (TypeScript, Python, Go, a lockfile, an image…), what each risk level means, and the code
  words on the current line (`import`, `async`, `await`, `=>`, `def`, `func`, JSX tags, comments, strings
  and more).
- **`x` explains a line:** sends the agent "Explain this line to me like I'm new to code" for the cursor
  line in one press (no need to type a question or press `S`).
- **Beginner plans and answers:** plies tells the agent learning mode is on. Following the skill, it adds a
  plain-language `explain` to each layer (shown on the layer card as "In plain words") and answers
  questions from the basics.

Learning mode works in compact layouts too; on a phone the panel takes three or four rows.

## Install the agent skill

The skill ships inside the binary. `plies skill path` extracts it to `~/.plies/skill/SKILL.md` (refreshed when
plies is upgraded) and prints the path. Link it into your agent's skills folder:

**Claude Code**

```sh
mkdir -p ~/.claude/skills/plies
ln -sf "$(plies skill path)" ~/.claude/skills/plies/SKILL.md
```

**Codex**

```sh
mkdir -p ~/.codex/skills/plies
ln -sf "$(plies skill path)" ~/.codex/skills/plies/SKILL.md
```

**opencode**

```sh
mkdir -p ~/.config/opencode/skills/plies
ln -sf "$(plies skill path)" ~/.config/opencode/skills/plies/SKILL.md
```

(opencode also picks up skills from `~/.claude/skills`, so the Claude Code link works for both.)

**Any other agent**: paste the contents of `cat "$(plies skill path)"` into its instructions. It only needs
to be able to run shell commands.

## Agent CLI

Every agent command takes `--json` and `--session <id>`, and talks to the live session for the current
repo.

| Command | Does |
| --- | --- |
| `plies session list` | Live sessions |
| `plies review [--patch] [--layer <id>] [--unreviewed]` | Files and hunks, with stable hunk ids |
| `plies stack get` | The current plan, `stale` and `newHunks` |
| `plies stack set --stdin \| --file p.json` | Validate and install a plan (exit 2 with the problems) |
| `plies note add --hunk <id> --body <md> [--line new:42]` | Agent note |
| `plies comments [--kind ask] [--pending]` | Comments |
| `plies reply --to <id> --body <md>` | Answer an ask |
| `plies findings import --stdin \| --file f.json [--repo <name>] [--source <skill>]` | Add review findings (the `/code-review` JSON shape) |
| `plies wait [--timeout 600]` | Block until asks arrive or the review ends |
| `plies navigate --layer\|--hunk\|--comment <id>` | Move the TUI |
| `plies status` | Progress per layer |
| `plies export --md [--out f]` | Markdown review |
| `plies submit [--event comment\|approve\|request-changes\|draft] [--include-asks]` | Post the GitHub review |
| `plies reload [-- <diff args>]` | Reload, optionally with a new range |
| `plies skill path` | Path of the bundled SKILL.md |

Exit codes: `0` ok, `1` error, `2` plan validation failed, `3` no live session, `4` bad token or version
mismatch.

## Config

`~/.config/plies/config.toml`, overridden by `<repo>/.plies.toml`, overridden by flags:

```toml
theme = "synthwave-84"   # any bundled Shiki theme, or a path to a VS Code theme JSON
transparent = false      # true: leave the terminal background unpainted
learn = false            # true: start in learning mode (plain-language explanations)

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
tints, ANSI colours). plies targets truecolor; if `COLORTERM` isn't `truecolor` or `24bit`, colours are
quantized to the 256-colour palette.

## Files

- `~/.plies/sessions/<id>.json`: registry of live sessions (port and token, mode 0600, removed on exit).
- `<git dir>/plies/<key>.json`: saved plan, reviewed marks and comments, restored when you reopen the same
  range or PR (`~/.plies/workspaces/<id>/plies/` for multi-repo workspaces).
- `~/.cache/plies/tokens/`: highlighting cache.
- `~/.plies/plies.log`: diagnostics (grammar failures, worker errors).

## Releasing

plies is published to npm as one small main package, `plies`, plus one package per platform
(`plies-darwin-arm64`, `plies-darwin-x64`, `plies-linux-x64`) that holds the compiled binary. The main
package lists the platform packages as optional dependencies, so npm installs only the one matching the
machine, and its `plies` command is a few lines of Node that run that binary (the same layout esbuild and
biome use).

1. Bump `version` in `package.json` and commit.
2. `git tag v<version> && git push origin v<version>`.

The `release` workflow then checks the tag matches, runs the tests, builds all three binaries and publishes
the platform packages followed by `plies`. It needs an npm automation token in the `NPM_TOKEN` repository
secret. To try the packages locally first: `bun run build && bun run npm:pack`, then
`npm install -g dist/npm/plies-linux-x64-<version>.tgz dist/npm/plies-<version>.tgz`.

## Development

```sh
bun test                # unit and integration tests
bun run typecheck
bash test/e2e.sh        # end-to-end suite in tmux
bun run build           # binaries for macOS arm64, macOS x64 and Linux x64 (with a bytecode cache)
bun run build --aot     # this machine's binary only, compiled to machine code (needs a Bun canary)
```

`--aot` binaries start about 3.5x faster than a plain bundle (first paint ~67 ms vs ~234 ms on Linux x64;
bytecode alone gets ~147 ms), but `--aot` can't cross-compile, so each platform must be built on its own OS.

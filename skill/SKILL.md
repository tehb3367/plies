---
name: plies
description: Use when the user runs /plies, when a live plies session is open for this repo, or when the user asks you to plan, review or walk them through a change in plies. Builds a layered review plan for the diff, runs the user's preferred code-review skill and puts its findings into plies, then answers the reviewer's questions.
---

# plies review

plies is a terminal tool where a human reviews a large diff as an ordered stack of layers that **you** plan.
The human runs the TUI; you drive it only through `plies` CLI commands. Every command below takes `--json`;
always pass it and parse the output.

Exit codes: `0` ok, `1` error, `2` plan validation failed, `3` no live session, `4` bad token or version mismatch.

**When the user runs `/plies`** (with no other instructions), do the whole job in order: find the session
(1), read the change (2), build and submit the plan (3–4), run a code review into plies (5), add notes
(6), then answer questions in a loop (7). Tell the user in one line when the plan is up and again when the
findings are in, so they can start reviewing while you work.

## 1. Find the session

```sh
plies session list --json
```

- An empty list means no review is open. Tell the user to run `plies diff` (local branch) or `plies pr <number>`
  in another terminal, then stop. **Never start one yourself**: it is an interactive TUI.
- If several sessions are live for this repo, add `--session <id>` to every later command.

## 2. Read the change

```sh
plies review --json --patch
```

This returns `{ files: [{ path, status, hunks: [{ id, header, added, removed, lines }] }] }`.
Every hunk has a stable `id`; the plan, notes and replies all refer to hunks by that id.

For very large diffs (thousands of lines), read `plies review --json` without `--patch` first to see the
shape, then read the patch a layer or file at a time with your own tools (`git diff <base>..<head> -- <path>`).
Binary files, pure renames, mode-only changes and empty files appear as one hunk with no lines; they must
still be placed in a layer.

## 3. Build the plan

A plan is JSON:

```json
{
  "version": 1,
  "title": "Add session persistence",
  "summary": "optional, one paragraph",
  "layers": [
    {
      "id": "L1",
      "group": "Storage",
      "title": "Session schema",
      "why": "Adds the Session type the store writes. Check the optional fields default sensibly.",
      "risk": "low",
      "hunks": ["3f9a1c22be", "a01b77e4c0"],
      "explain": "optional: a plain-language explanation for learning mode (see below)"
    },
    {
      "id": "L2",
      "group": "Storage",
      "title": "Persist sessions to disk",
      "why": "Sessions now survive restarts. Look at error handling on write and at concurrent saves.",
      "risk": "med",
      "dependsOn": ["L1"],
      "hunks": ["9c0d11ef42"]
    }
  ]
}
```

How to slice it:

- Group into cohorts (`group`), then ordered layers. Foundations come before what depends on them:
  types, schema and config first, then core logic, then API surfaces, then UI.
- Tests go in the layer they cover, or straight after it if they are large.
- Mechanical changes (renames, formatting, generated code, lockfiles) go in a final low-risk layer.
- Aim for 3 to 12 layers of no more than about 400 changed lines each.
- `why` explains intent and what the reviewer should check. Never just restate the diff. If you wrote the
  change, use what you know about why it was made.
- `risk` is `high` for auth, data migrations, concurrency, money and public APIs; `med` for core logic;
  `low` for the rest.
- Inside a layer, list hunks in reading order (definitions before uses).

Hard rules, enforced by `plies stack set`:

1. Every hunk id in the diff appears in **exactly one** layer.
2. No unknown hunk ids.
3. Layer ids are unique, there are 1 to 30 layers, and no layer is empty.
4. `dependsOn` only names layers earlier in the list.
5. `title` is at most 60 characters, `why` at most 800, `explain` (optional) at most 2000, and `risk` is
   `low`, `med` or `high`.

## 4. Submit

```sh
plies stack set --stdin --json < plan.json
```

On exit code 2 the output lists what is wrong:

```json
{ "ok": false, "missing": [{ "id": "…", "path": "…", "header": "…" }],
  "duplicated": [{ "id": "…", "layers": ["L2", "L4"] }], "unknown": ["…"], "errors": ["…"] }
```

Fix the plan from that JSON and resubmit. Put each `missing` hunk in the layer it belongs to, keep each
`duplicated` hunk in one layer only, drop `unknown` ids. **Never drop real hunks to pass validation.**

Once accepted, the TUI switches to layer view. If the diff later changes, `plies stack get --json` returns
`stale: true` with `newHunks`; place them and resubmit the whole plan.

## 5. Run a code review into plies

Run a code-review skill over the same change and put what it finds into plies, so the reviewer sees the
findings inline, on the lines they're about, inside your layers.

**Which review skill.** Use the first that applies:

1. One the user named for this run (for example `/plies use security-review`).
2. `reviewSkill` in `plies review --json` (the user set it in `.plies.toml` as `[review] skill = "..."`).
3. One the user's own instructions (CLAUDE.md, memory, settings) name as their preferred code review.
4. A skill called `code-review`, if you have one.
5. Otherwise review the change yourself, looking for real bugs (wrong behaviour, crashes, security,
   data loss), not style, and report them in the shape below.

**Which change.** Point the skill at exactly what the session shows: the PR number when `prNumber` is set,
otherwise the session's range (`range`, or `base`..`head`); for `--worktree` and `--staged` sessions, the
working tree or index. In a workspace, review each repo in `repos` on its own (from that repo's `root`)
and import each repo's findings with `--repo <name>`. Don't let the skill post comments to GitHub or apply
fixes: the reviewer decides that in plies. If the skill offers those as options, leave them off.

**Import.** Collect the findings the skill reports (keep only ones it verified, if it says) and send them
to plies as JSON. This is the same shape `/code-review` reports:

```sh
plies findings import --stdin --source code-review --json <<'EOF'
{ "findings": [
  { "file": "src/session/store.ts", "line": 44,
    "severity": "important",
    "short_summary": "Write error is swallowed",
    "summary": "save() catches the atomicWrite error and returns normally, so callers think it saved.",
    "failure_scenario": "Disk full during save(): the session is lost on restart and nothing is logged.",
    "category": "correctness" }
] }
EOF
```

- `file` is the path inside the repo, `line` the line in the **new** version (use the old line for a
  removed line); leave `line` out for a whole-file finding. `severity` is `important`, `pre_existing` or
  `nit`. Only `file` and `summary` are required.
- The result says how many were `imported`, which landed `nearby` (the line was just outside the diff, so
  plies attached it to the closest hunk) and which were `skipped` (the file isn't in the diff). Don't
  retry skipped ones; mention them to the user if they matter.
- Importing the same findings again is harmless; duplicates are ignored. If the code changes and the
  reviewer reloads, run the review again and import again.
- Don't also restate findings as notes. The reviewer can accept a finding (it becomes their own review
  comment and goes to GitHub with the review) or dismiss it.

If no review skill is available and you can't review, skip this step and say so.

## 6. Notes, sparingly

```sh
plies note add --hunk <id> --line new:42 --body "Retry is unbounded here; see L4." --json
```

Only for things that are not obvious from the code: at most one note per hunk and about 10 in total.
`--line new:<n>` anchors to a line in the new file, `old:<n>` to a deleted line; leave it out to attach the
note to the whole hunk. Use `--stdin` for long markdown bodies.

## 7. Answer questions in a loop

```sh
plies wait --timeout 600 --json
```

- `{ "event": "asks", "asks": [...] }`: answer each ask with
  `plies reply --to <askId> --body "<markdown>" --json`. When your answer mentions other code, point the
  reviewer at it with `plies navigate --hunk <id>` (or `--layer <id>`, `--comment <id>`). Then wait again.
- `{ "event": "timeout" }`: wait again.
- `{ "event": "done" }`: the reviewer closed plies. Stop.

Each ask is delivered once. `plies comments --kind ask --pending --json` lists asks still waiting for an answer
if you lose track.

If an ask requests a code change, make it only if the user has allowed edits in this session. Otherwise
reply with the proposed patch in a fenced block. After editing files, run `plies reload --json` so the review
picks up the change, then check `plies stack get --json` for new hunks.

## Multi-repo workspaces

A session can cover several repos at once (for example `be/`, `fe/` and `config/` in one project folder).
You can tell from `plies review --json`: it has `"workspace": "<folder>"` and a `repos` list with each repo's
`name`, `root` and `range`. In a workspace:

- Every file path starts with its repo name (`be/src/api.ts`), and each file has a `repo` field. Hunk ids
  are still unique across the whole workspace; use them exactly as given.
- To read code beyond the patch, run git in that repo, with the path inside the repo:
  `git -C <repos[].root> diff <base>..<head> -- src/api.ts` (base and head are in `repos`).
- **Plan across repos, by feature.** Order layers so contracts come before their users: shared config,
  schemas and API definitions first, then the backend that implements them, then the frontend that calls
  them. Put a backend change and the frontend change that depends on it in adjacent layers with
  `dependsOn`, and say in `why` how they connect ("the UI reads the `name` field added in L2").
  Group (`group`) by feature or by repo, whichever reads better.
- **One change that spans repos is one layer.** If a field, function or variable is renamed or reshaped in
  the backend and every place the frontend (or config) uses it changes with it, put all of those hunks,
  from every repo, in the same layer, so the reviewer can check that each use moved together. This
  applies even to a pure rename: keep cross-repo renames together rather than splitting them per repo.
  Unrelated changes in the same repos get their own layers.
- Without a plan, plies shows one `Unstacked:<repo>` layer per repo; these ids are not part of your plan.
- `plies submit` doesn't apply to workspaces (each repo has its own PRs); `plies export --md` does.
- `plies` commands find the workspace session from the workspace folder or from inside any of its repos.

## Learning mode

The reviewer may be new to code. When `"learning": true` appears in `plies review`, `plies stack get`,
`plies status` or an `plies wait` result (and on every ask marked `"learning": true`), adapt everything you write:

- **Plan:** give every layer an `explain` field (up to 2000 characters) in plain language, in addition
  to `why`. Say what this part of the program is for in everyday terms, what the change does for a user,
  and what a careful reader should notice. Define any technical word the first time you use it
  ("a *cache* keeps a copy of an answer so it doesn't have to be fetched again"). Prefer concrete
  analogies to jargon. Keep `why` short and technical as usual; `explain` is the beginner version.
- **Notes:** you may add up to one note per hunk (the ~10 total limit does not apply) where a line uses
  an idea a beginner would not know. Explain the idea, not the syntax plies already explains.
- **Answers:** start from the basics, then build up. Say what the code does before how. Use a tiny
  example when it helps, and avoid unexplained abbreviations. Asks that begin "Explain this line to me
  like I'm new to code" come from the `x` key: answer in 3–6 short sentences, quote the line's key words
  and say what each does, then why the change was likely made.
- Never be condescending, and never refuse to explain something because it is "obvious".

plies already shows a built-in panel that explains diff basics (+ and - lines, hunk headers, file types,
common keywords), so spend your words on what this particular code means and why it changed.

## Never

- Never post review findings to GitHub yourself, or apply a review skill's fixes, unless the user asks.
- Never run `plies submit` unless the user explicitly asks you to post the review to GitHub.
- Never call plies' HTTP routes directly or read its registry or state files; use the CLI.
- Never start `plies diff` or `plies pr` yourself.

#!/usr/bin/env bash
# End-to-end suite: drives the real TUI in tmux, with a scripted agent and a stub gh.
# Usage: bash test/e2e.sh            (UPDATE_SNAPSHOTS=1 to rewrite snapshots, PLIES_BIN=dist/plies-linux-x64 to test a binary)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SNAP="$ROOT/test/e2e/snapshots"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/plies-e2e.XXXXXX")"
TMUX_A="plies-e2e-a-$$"
TMUX_B="plies-e2e-b-$$"
PASS=0

cleanup() {
  tmux kill-session -t "$TMUX_A" 2>/dev/null || true
  tmux kill-session -t "$TMUX_B" 2>/dev/null || true
  [[ -n "${KEEP:-}" ]] || rm -rf "$WORK"
}
trap cleanup EXIT

say() { printf '\033[1m▶ %s\033[0m\n' "$*"; }
ok() { PASS=$((PASS + 1)); printf '  \033[32m✓\033[0m %s\n' "$*"; }
die() {
  printf '  \033[31m✗ %s\033[0m\n' "$*" >&2
  for s in "$TMUX_A" "$TMUX_B"; do
    tmux has-session -t "$s" 2>/dev/null && { echo "--- $s ---" >&2; tmux capture-pane -p -t "$s" >&2 || true; }
  done
  [[ -f "$WORK/plies-a.err" ]] && { echo "--- plies-a stderr ---" >&2; cat "$WORK/plies-a.err" >&2; }
  exit 1
}

# ---- environment: isolated homes, an `plies` on PATH, the stub gh ----
export PLIES_HOME="$WORK/plies-home"
export XDG_CACHE_HOME="$WORK/cache"
export XDG_CONFIG_HOME="$WORK/config"
export COLORTERM=truecolor
mkdir -p "$WORK/bin" "$WORK/ghbin" "$PLIES_HOME"
if [[ -n "${PLIES_BIN:-}" ]]; then
  ln -s "$(cd "$(dirname "$PLIES_BIN")" && pwd)/$(basename "$PLIES_BIN")" "$WORK/bin/plies"
else
  printf '#!/bin/sh\nexec bun "%s/src/index.ts" "$@"\n' "$ROOT" > "$WORK/bin/plies"
  chmod +x "$WORK/bin/plies"
fi
cp "$ROOT/test/fixtures/stub-gh" "$WORK/ghbin/gh"
export PATH="$WORK/bin:$PATH"
export PLIES_CMD="$WORK/bin/plies"
export PLIES_STUB_GH_LOG="$WORK/gh.log"

capture() { tmux capture-pane -p -t "$1"; }
capture_e() { tmux capture-pane -p -e -t "$1"; }
wait_for() { # session pattern [timeout-seconds]
  local deadline=$((SECONDS + ${3:-10}))
  while ((SECONDS < deadline)); do
    capture "$1" | grep -qF -- "$2" && return 0
    sleep 0.1
  done
  die "timed out waiting for \"$2\" in $1"
}
keys() { local s="$1"; shift; for k in "$@"; do tmux send-keys -t "$s" "$k"; sleep 0.08; done; }
type_text() { tmux send-keys -t "$1" -l "$2"; sleep 0.1; }
wait_live() { # dir
  local deadline=$((SECONDS + 15))
  while ((SECONDS < deadline)); do
    [[ "$(cd "$1" && plies session list --json)" != "[]" ]] && return 0
    sleep 0.1
  done
  die "no live session in $1"
}
snapshot() { # name file
  if [[ -n "${UPDATE_SNAPSHOTS:-}" || ! -f "$SNAP/$1" ]]; then
    cp "$2" "$SNAP/$1"
    ok "snapshot $1 written"
  else
    diff -u "$SNAP/$1" "$2" || die "$1 does not match the snapshot (UPDATE_SNAPSHOTS=1 to accept)"
    ok "$1 matches the snapshot"
  fi
}

# ---- 1. fixture repo ----
say "1. build the fixture repo"
FIX="$(bun "$ROOT/test/e2e/fixture.ts" "$WORK/fixture")"
REPO_A="$(echo "$FIX" | python3 -c 'import json,sys;print(json.load(sys.stdin)["a"])')"
REPO_B="$(echo "$FIX" | python3 -c 'import json,sys;print(json.load(sys.stdin)["b"])')"
export PLIES_STUB_GH_PR_JSON="$(echo "$FIX" | python3 -c 'import json,sys;print(json.load(sys.stdin)["prJson"])')"
ok "TS, TSX, Python and Go edits, a rename, a binary file and a lockfile change"

# ---- 2. start plies diff ----
say "2. start plies diff in tmux (160x48)"
tmux new-session -d -s "$TMUX_A" -x 160 -y 48 -c "$REPO_A" \
  "env PATH='$PATH' PLIES_HOME='$PLIES_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' COLORTERM=truecolor plies diff main..feature 2>'$WORK/plies-a.err'; sleep 600"
wait_live "$REPO_A"
wait_for "$TMUX_A" "Unstacked"
ok "session is live"

# ---- 3. fake agent plans ----
say "3. the fake agent submits a bad plan, then the corrected one"
(cd "$REPO_A" && bun "$ROOT/test/e2e/fake-agent.ts" plan) || die "fake agent plan failed"
ok "plan missing one hunk was rejected with exit 2 and that ID; the corrected plan was accepted"

# ---- 4. layer titles and truecolor ----
say "4. capture shows the layers and Synthwave '84 colours"
wait_for "$TMUX_A" "Cached API and active rows"
for t in "L1 Cached API" "L2 Report format" "L3 Rename, logo" "Core" "Tools" "Mechanical"; do
  capture "$TMUX_A" | grep -qF "$t" || die "layer pane is missing \"$t\""
done
ok "layer titles and groups are shown"
deadline=$((SECONDS + 10))
ESC=$'\e'
until capture_e "$TMUX_A" | grep -qE "${ESC}\[38;2;254;222;93m(${ESC}\[48;2;[0-9;]*m)?(import|export|const|function)"; do
  ((SECONDS < deadline)) || die "no Synthwave '84 keyword colour (#FEDE5D) in the capture"
  sleep 0.2
done
ok "keywords use Synthwave '84 #FEDE5D as a truecolor escape"

# ---- 5. ask and reply ----
say "5. ask the agent, the agent replies"
(cd "$REPO_A" && bun "$ROOT/test/e2e/fake-agent.ts" wait-reply > "$WORK/agent.out") &
AGENT=$!
wait_for "$TMUX_A" "agent waiting"
keys "$TMUX_A" n j '?'
wait_for "$TMUX_A" "ask agent"
type_text "$TMUX_A" "Why cache handler3?"
keys "$TMUX_A" Enter S
wait "$AGENT" || die "fake agent wait-reply failed"
grep -qF "ask: Why cache handler3?" "$WORK/agent.out" || die "plies wait did not return the ask"
wait_for "$TMUX_A" "Because handler3 is the hot path."
wait_for "$TMUX_A" "reply · agent"
ok "plies wait returned the ask, and the reply renders inline"

# ---- 6. reviewed marks ----
say "6. space three times"
keys "$TMUX_A" space space space
sleep 0.3
REVIEWED="$(cd "$REPO_A" && plies status --json | python3 -c 'import json,sys;print(sum(l["reviewed"] for l in json.load(sys.stdin)["layers"]))')"
[[ "$REVIEWED" == 3 ]] || die "plies status reports $REVIEWED reviewed, expected 3"
ok "plies status reports 3 reviewed"

# ---- 7. export ----
say "7. export markdown"
keys "$TMUX_A" E
wait_for "$TMUX_A" "exported to clipboard"
snapshot export.md "$REPO_A/.git/plies/export.md"

# ---- 8. plies pr + submit ----
say "8. plies pr with a stub gh, then submit as Comment"
tmux new-session -d -s "$TMUX_B" -x 160 -y 48 -c "$REPO_B" \
  "env PATH='$WORK/ghbin:$PATH' PLIES_HOME='$PLIES_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' PLIES_STUB_GH_LOG='$PLIES_STUB_GH_LOG' PLIES_STUB_GH_PR_JSON='$PLIES_STUB_GH_PR_JSON' COLORTERM=truecolor plies pr 7 2>'$WORK/plies-b.err'; sleep 600"
wait_live "$REPO_B"
wait_for "$TMUX_B" "PR #7"
keys "$TMUX_B" n n j c   # past the binary pseudo-hunk to the first line of cmd/main.go
wait_for "$TMUX_B" "review comment"
type_text "$TMUX_B" "Consider a cache key per handler."
keys "$TMUX_B" Enter
wait_for "$TMUX_B" "Consider a cache key per handler."
keys "$TMUX_B" P
wait_for "$TMUX_B" "Submit review"
keys "$TMUX_B" Enter
wait_for "$TMUX_B" "(y/n)"
keys "$TMUX_B" y
wait_for "$TMUX_B" "submitted: https://github.com/acme/widgets/pull/7"
python3 - "$PLIES_STUB_GH_LOG" "$WORK/payload.json" <<'PY'
import json, sys
calls = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
api = [c for c in calls if c["args"][0] == "api"]
assert len(api) == 1, f"expected one gh api call, got {len(api)}"
json.dump({"args": api[0]["args"], "payload": api[0]["stdin"]}, open(sys.argv[2], "w"), indent=2, sort_keys=True)
open(sys.argv[2], "a").write("\n")
PY
snapshot submit-payload.json "$WORK/payload.json"

# ---- 9. quit ----
say "9. quit"
STATE_A="$REPO_A/.git/plies/main..feature.json"
keys "$TMUX_A" q
keys "$TMUX_B" q
deadline=$((SECONDS + 10))
until [[ -z "$(ls -A "$PLIES_HOME/sessions" 2>/dev/null)" ]]; do
  ((SECONDS < deadline)) || die "registry files left behind: $(ls "$PLIES_HOME/sessions")"
  sleep 0.1
done
ok "registry files are gone"
python3 - "$STATE_A" <<'PY' || die "state file is missing comments or reviewed marks"
import json, sys
s = json.load(open(sys.argv[1]))
kinds = sorted(c["kind"] for c in s["comments"])
assert kinds == ["ask", "reply"], kinds
assert len(s["reviewed"]) == 3, s["reviewed"]
assert s["plan"]["title"] == "Cache lookups and polish the UI"
PY
ok "state file has the plan, comments and reviewed marks"

# ---- restore: restarting on the same range brings everything back ----
say "10. restart restores the plan, marks and comments"
tmux kill-session -t "$TMUX_A" 2>/dev/null || true
tmux new-session -d -s "$TMUX_A" -x 160 -y 48 -c "$REPO_A" \
  "env PATH='$PATH' PLIES_HOME='$PLIES_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' COLORTERM=truecolor plies diff main..feature 2>'$WORK/plies-a.err'; sleep 600"
wait_live "$REPO_A"
wait_for "$TMUX_A" "Cached API and active rows"
wait_for "$TMUX_A" "3/9 hunks"
keys "$TMUX_A" q
ok "plan, reviewed marks and comments restored"

# ---- 11. phone-sized terminal ----
say "11. phone-sized terminal (45x20)"
TMUX_P="plies-e2e-p-$$"
tmux kill-session -t "$TMUX_A" 2>/dev/null || true
tmux new-session -d -s "$TMUX_P" -x 45 -y 20 -c "$REPO_A" \
  "env PATH='$PATH' PLIES_HOME='$PLIES_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' COLORTERM=truecolor plies diff main..feature 2>'$WORK/plies-p.err'; sleep 600"
TMUX_A="$TMUX_P" # so failures dump this pane
wait_live "$REPO_A"
wait_for "$TMUX_P" "L1 Cached API"
capture "$TMUX_P" | grep -q "┌─ Layers" && die "the layers pane should not be docked at 45 columns"
capture "$TMUX_P" | head -1 | grep -qF "3/9 · idle" || die "compact header missing"
capture "$TMUX_P" | tail -1 | grep -qF "b layers" || die "compact footer missing"
keys "$TMUX_P" n n n j
wait_for "$TMUX_P" "33  export const Row32"
capture "$TMUX_P" | grep -qF "className=\"row\">{'item 32'}</div>;" || die "long lines should wrap whole words"
python3 - "$(capture "$TMUX_P")" <<'PY' || die "a row is wider than 45 columns"
import sys, unicodedata
for line in sys.argv[1].split("\n"):
    w = sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in line)
    assert w <= 45, (w, line)
PY
ok "compact layout: one number column, wrapped code, nothing wider than the screen"
keys "$TMUX_P" b
wait_for "$TMUX_P" "L2 Report formatting and gree"
keys "$TMUX_P" j Enter
wait_for "$TMUX_P" "L2 Report formatting and greeting"
ok "b opens the layers as a full-width overlay and Enter picks one"
tmux resize-window -t "$TMUX_P" -x 20 -y 6
wait_for "$TMUX_P" "Too small: 20×6."
tmux resize-window -t "$TMUX_P" -x 45 -y 20
wait_for "$TMUX_P" "L2 Report"
ok "too-small screens say so, and recover on resize"
keys "$TMUX_P" q
tmux kill-session -t "$TMUX_P" 2>/dev/null || true

# ---- 12. learning mode ----
say "12. learning mode explains lines and asks the agent on x"
TMUX_L="plies-e2e-l-$$"
tmux new-session -d -s "$TMUX_L" -x 120 -y 40 -c "$REPO_A" \
  "env PATH='$PATH' PLIES_HOME='$PLIES_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' COLORTERM=truecolor plies diff main..feature --learn 2>'$WORK/plies-l.err'; sleep 600"
TMUX_A="$TMUX_L"
wait_live "$REPO_A"
wait_for "$TMUX_L" "Learn · layer"
[[ "$(cd "$REPO_A" && plies status --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["learning"])')" == True ]] || die "plies status should report learning mode"
keys "$TMUX_L" g ']' n j
wait_for "$TMUX_L" "Learn · unchanged line"
keys "$TMUX_L" k k
wait_for "$TMUX_L" "Learn · file"
wait_for "$TMUX_L" "main.go is a Go file"
keys "$TMUX_L" j j
wait_for "$TMUX_L" "import — brings in other packages this file uses."
ok "the Learn panel explains files, lines and code words"
(cd "$REPO_A" && bun "$ROOT/test/e2e/fake-agent.ts" explain-reply > "$WORK/explain.out") &
AGENT=$!
wait_for "$TMUX_L" "agent waiting"
keys "$TMUX_L" x
wait "$AGENT" || die "fake agent explain-reply failed"
grep -qF "explain: Explain this line to me like I'm new to code" "$WORK/explain.out" || die "x did not reach the agent"
wait_for "$TMUX_L" "brings in tools from another file"
ok "x sends a beginner ask straight to the agent and the reply renders inline"
keys "$TMUX_L" L
sleep 0.3
capture "$TMUX_L" | grep -qF "Learn ·" && die "L should turn learning mode off"
ok "L turns learning mode off"
keys "$TMUX_L" q
tmux kill-session -t "$TMUX_L" 2>/dev/null || true

# ---- 13. multi-repo workspace ----
say "13. a folder of repos (be, fe, config) reviewed as one workspace"
WS="$WORK/ws/proj"
bun "$ROOT/test/fixtures/workspace.ts" "$WS" >/dev/null
TMUX_W="plies-e2e-w-$$"
tmux new-session -d -s "$TMUX_W" -x 140 -y 40 -c "$WS" \
  "env PATH='$PATH' PLIES_HOME='$PLIES_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' COLORTERM=truecolor plies diff 2>'$WORK/plies-w.err'; sleep 600"
TMUX_A="$TMUX_W"
wait_live "$WS"
wait_for "$TMUX_W" "workspace proj (3 repos)"
for t in "Repos" "be" "config" "fe" "be src/api.ts"; do
  capture "$TMUX_W" | grep -qF "$t" || die "workspace view is missing \"$t\""
done
ok "one unstacked layer per repo, with repo badges on file rows"
(cd "$WS/fe/src" && bun "$ROOT/test/e2e/fake-agent.ts" plan-workspace) || die "workspace plan failed"
wait_for "$TMUX_W" "Cache user lookups across the stack"
wait_for "$TMUX_W" "config cache.yaml"
keys "$TMUX_W" ']'
wait_for "$TMUX_W" "be src/api.ts"
ok "an agent inside one repo planned layers across all three"
keys "$TMUX_W" n space
sleep 0.3
[[ "$(cd "$WS" && plies status --json | python3 -c 'import json,sys;print(sum(l["reviewed"] for l in json.load(sys.stdin)["layers"]))')" == 1 ]] || die "workspace status should report 1 reviewed"
keys "$TMUX_W" q
deadline=$((SECONDS + 10))
until [[ "$(cd "$WS" && plies session list --json)" == "[]" ]]; do ((SECONDS < deadline)) || die "workspace session did not exit"; sleep 0.1; done
tmux kill-session -t "$TMUX_W" 2>/dev/null || true
tmux new-session -d -s "$TMUX_W" -x 140 -y 40 -c "$WS" \
  "env PATH='$PATH' PLIES_HOME='$PLIES_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' COLORTERM=truecolor plies diff 2>'$WORK/plies-w.err'; sleep 600"
wait_live "$WS"
wait_for "$TMUX_W" "Cache user lookups across the stack"
wait_for "$TMUX_W" "1/3 hunks"
ok "the workspace plan and reviewed marks are restored on restart"
keys "$TMUX_W" q
tmux kill-session -t "$TMUX_W" 2>/dev/null || true

# ---- 14. review findings ----
say "14. findings from a review skill show inline and can be accepted"
TMUX_R="plies-e2e-r-$$"
tmux new-session -d -s "$TMUX_R" -x 150 -y 44 -c "$REPO_A" \
  "env PATH='$PATH' PLIES_HOME='$PLIES_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' COLORTERM=truecolor plies diff main..feature 2>'$WORK/plies-r.err'; sleep 600"
TMUX_A="$TMUX_R"
wait_live "$REPO_A"
wait_for "$TMUX_R" "Cached API and active rows"
(cd "$REPO_A" && bun "$ROOT/test/e2e/fake-agent.ts" review-import) || die "findings import failed"
wait_for "$TMUX_R" "2 findings"
keys "$TMUX_R" F
wait_for "$TMUX_R" "finding · code-review · important"
wait_for "$TMUX_R" "cache.wrap() is called without a key"
ok "findings land on their lines, labelled by source and severity, with a count in the header"
keys "$TMUX_R" a
wait_for "$TMUX_R" "accepted finding · Cache key ignores id"
wait_for "$TMUX_R" "review · you · draft"
[[ "$(cd "$REPO_A" && plies status --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["findings"])')" == "{'open': 1, 'important': 0}" ]] || die "status should show 1 open finding after accepting one"
ok "a turns a finding into your own review comment"
keys "$TMUX_R" q
tmux kill-session -t "$TMUX_R" 2>/dev/null || true

printf '\n\033[32mall %d e2e checks passed\033[0m\n' "$PASS"

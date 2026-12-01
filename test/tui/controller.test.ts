import { beforeEach, describe, expect, test } from 'bun:test';
import { defaultConfig } from '../../src/core/config.ts';
import { resolveLocalSource } from '../../src/core/git.ts';
import { derivePalette, loadTheme } from '../../src/core/theme.ts';
import { Session } from '../../src/server/session.ts';
import { Controller } from '../../src/tui/controller.ts';
import type { RawKey } from '../../src/tui/keys.ts';
import { commitAll, initRepo, sh, write } from '../helpers.ts';

function key(s: string): RawKey {
  if (s === 'space') return { name: 'space', ctrl: false, meta: false, shift: false, sequence: ' ' };
  if (s === 'return') return { name: 'return', ctrl: false, meta: false, shift: false, sequence: '\r' };
  if (s === 'escape') return { name: 'escape', ctrl: false, meta: false, shift: false, sequence: '\x1b' };
  if (s === 'tab') return { name: 'tab', ctrl: false, meta: false, shift: false, sequence: '\t' };
  if (s.startsWith('ctrl+')) return { name: s.slice(5), ctrl: true, meta: false, shift: false, sequence: '' };
  return { name: s.toLowerCase(), ctrl: false, meta: false, shift: s !== s.toLowerCase(), sequence: s };
}

let session: Session;
let ctl: Controller;
let quit = 0;
let copied = '';

async function setup() {
  const dir = initRepo();
  for (let i = 0; i < 4; i++) write(dir, `f${i}.ts`, Array.from({ length: 30 }, (_, k) => `const v${k} = ${k};`).join('\n') + '\n');
  commitAll(dir, 'base');
  sh(['git', 'checkout', '-q', '-b', 'feat'], dir);
  for (let i = 0; i < 4; i++)
    write(dir, `f${i}.ts`, Array.from({ length: 30 }, (_, k) => (k === 3 || k === 20 ? `const v${k} = ${k * 10};` : `const v${k} = ${k};`)).join('\n') + '\n');
  commitAll(dir, 'change');
  const src = await resolveLocalSource(dir, { range: 'main..feat' });
  session = await Session.open(src, () => resolveLocalSource(dir, { range: 'main..feat' }), { debounceMs: 5 });
  const { theme } = await loadTheme('synthwave-84');
  quit = 0;
  ctl = new Controller({
    session,
    config: defaultConfig(),
    palette: derivePalette(theme, { truecolor: true }),
    copy: (t) => (copied = t),
    runEditor: async (t) => t + ' (edited)',
    prioritize: () => {},
    quit: () => quit++,
  });
  ctl.resize(160, 48);
}

const press = (...keys: string[]) => keys.forEach((k) => ctl.handleKey(key(k)));
const type = (s: string) => [...s].forEach((ch) => ctl.handleKey(key(ch === ' ' ? 'space' : ch)));

describe('controller', () => {
  beforeEach(setup);

  test('starts unstacked; n moves to the first hunk; space marks it reviewed and moves on', () => {
    expect(ctl.layer.id).toBe('Unstacked');
    const ids = session.hunks.map((h) => h.id);
    expect(ids).toHaveLength(8);
    press('n');
    expect(ctl.currentHunkId()).toBe(ids[0]);
    press('space');
    expect(session.state.reviewed[ids[0]!]).toBeDefined();
    expect(ctl.currentHunkId()).toBe(ids[1]);
    press('space', 'space');
    expect(session.status().layers[0]!.reviewed).toBe(3);
    // press again on a reviewed hunk to unmark
    press('p');
    press('space');
    expect(session.status().layers[0]!.reviewed).toBe(2);
  });

  test('plan from the agent switches to layer view; ] and [ move layers; N finds unreviewed', () => {
    const ids = session.hunks.map((h) => h.id);
    const r = session.setStack({
      version: 1,
      title: 'Plan',
      layers: [
        { id: 'L1', title: 'First', why: 'w', risk: 'low', hunks: ids.slice(0, 4) },
        { id: 'L2', title: 'Second', why: 'w', risk: 'high', hunks: ids.slice(4) },
      ],
    });
    expect(r.ok).toBe(true);
    expect(ctl.layer.id).toBe('L1');
    press(']');
    expect(ctl.layer.id).toBe('L2');
    press('[');
    expect(ctl.layer.id).toBe('L1');
    press('V');
    expect(ctl.layerProgress(ctl.layer)).toEqual({ done: 4, total: 4 });
    press('N');
    expect(ctl.layer.id).toBe('L2');
    expect(ctl.currentHunkId()).toBe(ids[4]);
  });

  test('? opens the editor; Enter saves a draft ask; S sends it; ctrl+e uses $EDITOR', async () => {
    press('n', 'j', 'j');
    const row = ctl.currentRow()!;
    expect(row.kind).toBe('line');
    press('?');
    expect(ctl.editor?.mode).toBe('ask');
    type('Why x10?');
    ctl.handleKey({ name: 'linefeed', ctrl: false, meta: false, shift: false, sequence: '\n' });
    type('ok');
    press('return');
    const asks = session.comments({ kind: 'ask' });
    expect(asks).toHaveLength(1);
    expect(asks[0]!.body).toBe('Why x10?\nok');
    expect(asks[0]!.status).toBe('draft');
    expect(asks[0]!.line).toBeDefined();
    press('S');
    expect(session.comments({ kind: 'ask' })[0]!.status).toBe('pending');
    press('c');
    type('draft');
    press('ctrl+e');
    await Bun.sleep(10);
    expect(ctl.editor!.text).toBe('draft (edited)');
    press('escape');
    expect(ctl.editor).toBeNull();
    expect(session.comments({ kind: 'review' })).toHaveLength(0);
  });

  test('e edits, d deletes drafts, r resolves', () => {
    press('n', 'j');
    press('c');
    type('nit');
    press('return');
    const c = session.comments({ kind: 'review' })[0]!;
    ctl.navigate({ comment: c.id });
    expect(ctl.commentHere()?.id).toBe(c.id);
    press('e');
    type('!');
    press('return');
    expect(session.comments({ kind: 'review' })[0]!.body).toBe('nit!');
    press('r');
    expect(session.comments({ kind: 'review' })[0]!.status).toBe('resolved');
    press('n', 'j', 'c');
    type('gone');
    press('return');
    const d = session.comments({ kind: 'review' }).find((x) => x.body === 'gone')!;
    ctl.navigate({ comment: d.id });
    press('d');
    expect(session.comments({ kind: 'review' }).some((x) => x.id === d.id)).toBe(false);
  });

  test('o toggles collapse; w toggles wrap; b toggles the layers pane; narrow hides it', () => {
    press('n');
    const id = ctl.currentHunkId()!;
    press('o');
    expect(ctl.rows.rows.some((r) => r.kind === 'collapsed' && r.hunkId === id)).toBe(true);
    press('o');
    expect(ctl.rows.rows.some((r) => r.kind === 'collapsed')).toBe(false);
    press('w');
    expect(ctl.wrap).toBe(true);
    expect(ctl.sidebarDocked).toBe(true);
    press('b');
    expect(ctl.sidebarDocked).toBe(false);
    press('b');
    ctl.resize(90, 30);
    expect(ctl.sidebarDocked).toBe(false);
    press('b');
    expect(ctl.sideOverlay).toBe(true);
    expect(ctl.focus).toBe('layers');
  });

  test('E exports to the clipboard and the git dir; P on a local range says so', () => {
    press('E');
    expect(copied).toContain('# Review:');
    press('P');
    expect(ctl.flash!.text).toContain("can't be submitted");
    expect(ctl.overlay).toBeNull();
  });

  test('q confirms with unsent asks', () => {
    press('n', 'j', '?');
    type('q?');
    press('return');
    press('q');
    expect(ctl.overlay?.type).toBe('confirm');
    press('n');
    expect(quit).toBe(0);
    press('q', 'y');
    expect(quit).toBe(1);
  });

  test('navigate from the agent moves the view', () => {
    const h = session.hunks[5]!;
    session.navigate({ hunk: h.id });
    expect(ctl.currentHunkId()).toBe(h.id);
  });

  test('half-page and top/bottom movement stay in range', () => {
    press('ctrl+d');
    expect(ctl.cursor).toBeGreaterThan(0);
    press('G');
    expect(ctl.cursor).toBe(ctl.rows.rows.length - 1);
    press('g');
    expect(ctl.cursor).toBe(0);
    expect(ctl.scroll).toBe(0);
  });
});

describe('phone-sized terminals', () => {
  beforeEach(setup);

  test('compact below 60 columns or 24 rows: no docked pane, wrap on, one number column', () => {
    ctl.resize(45, 20);
    expect(ctl.compact).toBe(true);
    expect(ctl.sidebarDocked).toBe(false);
    expect(ctl.wrap).toBe(true);
    expect(ctl.paneWidth).toBe(45);
    expect(ctl.paneHeight).toBe(17); // header, title row, footer
    press('w');
    expect(ctl.wrap).toBe(false);
    ctl.resize(110, 20); // landscape phone: wide but short
    expect(ctl.compact).toBe(true);
    expect(ctl.canDock).toBe(false);
    press('b');
    expect(ctl.sideOverlay).toBe(true);
    expect(ctl.sideWidth).toBe(50);
    ctl.resize(160, 48);
    expect(ctl.compact).toBe(false);
    expect(ctl.sideOverlay).toBe(false);
    expect(ctl.sidebarDocked).toBe(true);
  });

  test('too small below 24x8', () => {
    ctl.resize(20, 6);
    expect(ctl.tooSmall).toBe(true);
    ctl.resize(24, 8);
    expect(ctl.tooSmall).toBe(false);
  });

  test('help scrolls with j/k and closes on any other key', () => {
    ctl.resize(45, 12);
    press('H');
    expect(ctl.overlay).toEqual({ type: 'help', scroll: 0 });
    press('j', 'j');
    expect(ctl.overlay).toEqual({ type: 'help', scroll: 2 });
    press('k');
    expect(ctl.overlay).toEqual({ type: 'help', scroll: 1 });
    press('x');
    expect(ctl.overlay).toBeNull();
  });

  test('the editor grows with wrapped text, capped on small screens', () => {
    ctl.resize(45, 20);
    press('n', 'j', '?');
    expect(ctl.editorHeight).toBe(3);
    type('a fairly long question that will certainly wrap across a few lines on a phone screen');
    expect(ctl.editorHeight).toBe(4); // 2 wrapped lines + border
    type(' and keeps going and going and going and going and going and going and going');
    expect(ctl.editorHeight).toBe(6); // 4 lines + border
  });
});

describe('learning mode', () => {
  beforeEach(setup);

  test('L toggles it, the panel takes rows, and the session reports it', () => {
    expect(ctl.learning).toBe(false);
    const before = ctl.paneHeight;
    press('L');
    expect(ctl.learning).toBe(true);
    expect(session.status().learning).toBe(true);
    expect(session.review().learning).toBe(true);
    expect(ctl.paneHeight).toBe(before - ctl.learnHeight);
    ctl.resize(45, 20);
    expect(ctl.learnHeight).toBe(5);
    press('L');
    expect(ctl.learnHeight).toBe(0);
  });

  test('the panel explains whatever the cursor is on', () => {
    press('L');
    expect(ctl.explainCursor().title).toBe('getting started');
    press('n');
    expect(ctl.explainCursor().lines[0]).toContain('A "hunk" is one chunk of changes');
    press('k');
    expect(ctl.explainCursor().title).toBe('file');
    expect(ctl.explainCursor().lines[0]).toContain('TypeScript file');
    press('j', 'j');
    const ex = ctl.explainCursor();
    expect(ex.title).toMatch(/line$/);
    expect(ex.lines.some((l) => l.startsWith('const — '))).toBe(true);
  });

  test('x sends a beginner ask right away, marked learning, even with learning mode off', async () => {
    press('n', 'j', 'j', 'j');
    const waiting = session.wait(5);
    press('x');
    const r = await waiting;
    expect(r.event).toBe('asks');
    if (r.event === 'asks') {
      expect(r.asks).toHaveLength(1);
      expect(r.asks[0]!.learning).toBe(true);
      expect(r.asks[0]!.body).toStartWith("Explain this line to me like I'm new to code");
      expect(r.asks[0]!.line).toBeDefined();
      expect(r.learning).toBe(false);
    }
  });

  test('the layer card shows the plain-words explanation and the risk meaning', () => {
    const ids = session.hunks.map((h) => h.id);
    session.setStack({ version: 1, title: 'P', layers: [{ id: 'L1', title: 'All', why: 'w', risk: 'high', hunks: ids, explain: 'Numbers get bigger.' }] });
    const text = () => ctl.rows.rows.filter((r) => r.kind === 'text' && r.layerCard).map((r) => (r.kind === 'text' ? r.segs.map((s) => s.text).join('') : '')).join('\n');
    expect(text()).not.toContain('In plain words');
    press('L');
    expect(text()).toContain('In plain words: Numbers get bigger.');
    expect(text()).toContain('Risk (high):');
  });
});

describe('multi-repo workspace', () => {
  test('one unstacked layer per repo, repo badges on file rows, and workspace-specific messages', async () => {
    const { makeWorkspace } = await import('../fixtures/workspace.ts');
    const { findWorkspace, resolveWorkspaceSource } = await import('../../src/core/workspace.ts');
    const { tempDir } = await import('../helpers.ts');
    const { join } = await import('node:path');
    const root = makeWorkspace(join(tempDir('plies-ws-'), 'proj'));
    const found = (await findWorkspace(root))!;
    const resolver = () => resolveWorkspaceSource(found, {});
    const s = await Session.open(await resolver(), resolver, { debounceMs: 5, learning: true });
    const { theme } = await loadTheme('synthwave-84');
    const c = new Controller({
      session: s,
      config: defaultConfig(),
      palette: derivePalette(theme, { truecolor: true }),
      copy: () => {},
      runEditor: async () => null,
      prioritize: () => {},
      quit: () => {},
    });
    c.resize(120, 40);
    expect(c.layers.map((l) => l.title)).toEqual(['be', 'config', 'fe']);
    const file = c.rows.rows.find((r) => r.kind === 'text' && r.key.startsWith('f:'))!;
    expect(file.kind === 'text' && file.segs.slice(1, 4).map((x) => [x.text, x.role])).toEqual([
      ['be', 'repo'],
      [' ', undefined],
      ['src/api.ts', 'file'],
    ]);
    c.cursor = c.rows.rows.indexOf(file);
    expect(c.explainCursor().lines[0]).toContain('This file is in the be repository, one of 3 in this workspace');
    c.handleKey({ name: 'p', ctrl: false, meta: false, shift: true, sequence: 'P' });
    expect(c.flash!.text).toContain("workspace reviews can't be submitted");
    c.handleKey({ name: ']', ctrl: false, meta: false, shift: false, sequence: ']' });
    expect(c.layer.id).toBe('Unstacked:config');
    expect(s.exportMarkdown()).toContain('# Review: workspace proj (be, config, fe)');
    c.dispose();
  });
});

describe('review findings in the TUI', () => {
  beforeEach(setup);

  test('shown inline by severity; F jumps between them; a accepts; r dismisses', () => {
    const h0 = session.hunks[0]!;
    const h3 = session.hunks[3]!;
    const line = (h: typeof h0) => h.lines.find((l) => l.kind === 'add')!.newNo!;
    const r = session.importFindings(
      [
        { file: h0.path, line: line(h0), severity: 'important', short_summary: 'Off by ten', summary: 'v3 is 30 now.' },
        { file: h3.path, line: line(h3), severity: 'nit', summary: 'Name it better.' },
      ],
      { source: 'code-review' },
    );
    expect(r.imported).toBe(2);
    const top = ctl.rows.rows.find((x) => x.kind === 'text' && x.commentId === r.ids[0] && x.key.endsWith(':t'))!;
    expect(top.kind === 'text' && top.segs[1]!.text).toContain('finding · code-review · important');
    expect(top.kind === 'text' && top.segs[1]!.role).toBe('riskHigh');
    press('F');
    expect(ctl.commentHere()?.id).toBe(r.ids[0]);
    press('F');
    expect(ctl.commentHere()?.id).toBe(r.ids[1]);
    press('F');
    expect(ctl.commentHere()?.id).toBe(r.ids[0]); // wraps around
    press('a');
    const accepted = session.state.comments.find((c) => c.id === r.ids[0])!;
    expect(accepted.status).toBe('resolved');
    expect(session.comments({ kind: 'review' })).toHaveLength(1);
    expect(ctl.explainCursor().lines[0]).toBeDefined();
    ctl.navigate({ comment: r.ids[1] });
    press('r');
    expect(session.findingCounts()).toEqual({ open: 0, important: 0 });
    const rows = ctl.rows.rows.filter((x) => x.kind === 'text' && (x.commentId === r.ids[0] || x.commentId === r.ids[1]));
    const text = rows.map((x) => (x.kind === 'text' ? x.segs.map((s) => s.text).join('') : '')).join('\n');
    expect(text).toContain('✓ accepted finding · Off by ten');
    expect(text).toContain('✗ dismissed finding · Name it better.');
    press('F');
    expect(ctl.flash!.text).toBe('no open findings');
  });
});

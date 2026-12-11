import { TextAttributes } from '@opentui/core';
import { decodePasteBytes } from '@opentui/core';
import { useKeyboard, useOnResize, usePaste, useTerminalDimensions } from '@opentui/react';
import { useEffect, useReducer } from 'react';
import type { KeyAction } from '../core/config.ts';
import { UNSTACKED_ID, isUnstackedId } from '../core/types.ts';
import { Controller, SUBMIT_CHOICES } from './controller.ts';
import { fitCells, renderLine, roleColor, segCells, type Cell } from './render.ts';
import { riskRole, type Row } from './rows.ts';
import { fit, truncate, width, wrap } from './text.ts';

function Line({ cells, onMouseDown }: { cells: Cell[]; onMouseDown?: () => void }) {
  return (
    <text height={1} wrapMode="none" onMouseDown={onMouseDown}>
      {cells.map((c, i) => (
        <span key={i} fg={c.fg} bg={c.bg} attributes={c.bold ? TextAttributes.BOLD : 0}>
          {c.text}
        </span>
      ))}
    </text>
  );
}

function withCursor(cells: Cell[], on: boolean, focus: string): Cell[] {
  if (!on || !cells.length) return cells;
  const first = cells[0]!;
  const rest = [...first.text].slice(1).join('');
  return [{ text: '▌', fg: focus, bg: first.bg }, ...(rest ? [{ ...first, text: rest }] : []), ...cells.slice(1)];
}

function rowCells(ctl: Controller, row: Row, cursor: boolean): Cell[] {
  const p = ctl.palette;
  const w = ctl.paneWidth;
  if (row.kind === 'line') {
    const h = ctl.session.hunkMap.get(row.hunkId)!;
    return renderLine({
      line: h.lines[row.lineIndex]!,
      styled: ctl.styledFor(h, row.lineIndex),
      start: row.start,
      end: row.end,
      cont: row.cont,
      numWidth: ctl.rows.numWidth,
      paneWidth: w,
      wrap: ctl.wrap,
      cursor,
      palette: p,
      compact: ctl.compact,
    });
  }
  return withCursor(fitCells(segCells(row.segs, p, p.bg), w, p.bg), cursor, p.focus);
}

function Header({ ctl }: { ctl: Controller }) {
  const p = ctl.palette;
  const s = ctl.session;
  // Without a plan the pane title already says "Unstacked", so the header just names the range.
  const title = s.rec.hasPlan ? ` · ${s.view.title}` : '';
  const ws = s.src.workspace;
  const range = ws
    ? `workspace ${ws.name} (${ws.repos.length} repo${ws.repos.length === 1 ? '' : 's'}${s.src.headMode === 'worktree' ? ', worktree' : s.src.headMode === 'index' ? ', staged' : ''})`
    : `${s.src.baseLabel}..${s.src.headLabel}`;
  const pr = s.src.prNumber !== undefined ? ` · PR #${s.src.prNumber}` : '';
  const prog = ctl.progress;
  const compact = ctl.compact;
  const fc = s.findingCounts();
  const findings = fc.open ? (compact ? `${fc.open}⚑ · ` : `${fc.open} finding${fc.open === 1 ? '' : 's'} · `) : '';
  // Only worth a word when the agent is listening: then asks reach it straight away.
  const agent = s.agentWaiting ? (compact ? ' · listening ' : ' · agent listening ') : ' ';
  const count = compact ? `${prog.reviewed}/${prog.total}` : `${prog.reviewed}/${prog.total} hunks`;
  const right = findings + count + agent;
  const leftRoom = Math.max(4, ctl.width - width(right) - 1);
  const full = compact ? ` plies${title || ` · ${range}`}${pr}` : ` plies${title} · ${range}${pr}`;
  const left = truncate(full, leftRoom);
  const gap = Math.max(1, ctl.width - width(left) - width(right));
  return (
    <Line
      cells={fitCells(
        [
          { text: left.slice(0, 6), fg: p.focus, bg: p.bg, bold: true },
          { text: left.slice(6), fg: p.fg, bg: p.bg },
          { text: ' '.repeat(gap), bg: p.bg },
          { text: findings, fg: fc.important ? p.riskHigh : p.riskMed, bg: p.bg, bold: fc.important > 0 },
          { text: count, fg: p.muted, bg: p.bg },
          { text: agent, fg: s.agentWaiting ? p.askBorder : p.muted, bg: p.bg, bold: s.agentWaiting },
        ],
        ctl.width,
        p.bg,
      )}
    />
  );
}

function Banner({ ctl }: { ctl: Controller }) {
  const p = ctl.palette;
  const n = ctl.session.rec.newHunks.length;
  const text = ctl.compact
    ? ` ⚠ plan stale: ${n} new hunk${n === 1 ? '' : 's'} in Unplaced`
    : ` ⚠ plan is stale, ${n} new hunk${n === 1 ? '' : 's'} — they are in the Unplaced layer; ask the agent to re-plan`;
  return <Line cells={[{ text: fit(text, ctl.width), fg: p.riskMed, bg: p.bg, bold: true }]} />;
}

function Footer({ ctl }: { ctl: Controller }) {
  const p = ctl.palette;
  if (ctl.flash) {
    return <Line cells={[{ text: fit(' ' + ctl.flash.text, ctl.width), fg: roleColor(ctl.flash.role, p), bg: p.bg }]} />;
  }
  const k = ctl.deps.config.keys;
  const show = (a: KeyAction) => k[a];
  const spc = show('reviewed') === 'space' ? 'spc' : show('reviewed');
  const drafts = ctl.draftAskCount;
  // Sending is only something to do once there are drafts.
  const send = drafts ? (ctl.compact ? [`${show('send')} send ${drafts}`] : [`${show('send')} send ${drafts} ask${drafts === 1 ? '' : 's'}`]) : [];
  const parts = ctl.learning
    ? ctl.compact
      ? [`${show('explain')} explain`, `${spc} ✓`, ...send, `${show('learn')} off`, `${show('help')} help`]
      : [`${show('explain')} explain line`, `${show('reviewed')} reviewed`, `${show('ask')} ask`, ...send, `${show('nextLayer')}/${show('prevLayer')} layer`, `${show('learn')} learning off`, `${show('help')} help`]
    : ctl.compact
      ? [`${spc} ✓`, ...(drafts ? send : [`${show('comment')} comment`]), `${show('ask')} ask`, `${show('sidebar')} layers`, `${show('help')} help`]
      : [`${show('reviewed')} reviewed`, `${show('comment')} comment`, `${show('ask')} ask agent`, ...send, `${show('nextLayer')}/${show('prevLayer')} layer`, `${show('nextHunk')}/${show('prevHunk')} hunk`, `${show('help')} help`];
  return <Line cells={[{ text: fit(' ' + parts.join(' · '), ctl.width), fg: p.muted, bg: p.bg }]} />;
}

function Sidebar({ ctl, overlay }: { ctl: Controller; overlay: boolean }) {
  const p = ctl.palette;
  const w = ctl.sideWidth;
  const inner = w - 2;
  const focused = ctl.focus === 'layers';
  const lines: { cells: Cell[]; layer?: number }[] = [];
  let lastGroup: string | undefined = undefined;
  const bg = p.sidebarBg;
  // Low risk is the norm: name only med and high, and drop the column when every layer is low.
  const riskCol = ctl.layers.some((l) => !isUnstackedId(l.id) && l.risk !== 'low');
  ctl.layers.forEach((l, i) => {
    if (l.group !== lastGroup && l.group) lines.push({ cells: [{ text: fit(' ' + l.group, inner), fg: p.muted, bg, bold: true }] });
    lastGroup = l.group;
    const { done, total } = ctl.layerProgress(l);
    const current = i === ctl.layerIdx;
    const selected = focused && i === ctl.sideSel;
    const mark = done === total && total > 0 ? '✓' : current ? '▸' : ' ';
    const risk = riskCol ? ` ${(isUnstackedId(l.id) || l.risk === 'low' ? '' : l.risk).padEnd(4)}` : '';
    const count = `${done}/${total}`;
    const label = l.id === UNSTACKED_ID ? 'Unstacked' : isUnstackedId(l.id) ? l.title : `${l.id === 'Unplaced' ? '' : l.id + ' '}${l.title}`;
    const tail = `${risk} ${count}`;
    const head = `${l.group ? ' ' : ''}${mark} `;
    const room = Math.max(4, inner - width(head) - width(tail));
    const rowBg = selected ? p.focus : current ? (p.bg ?? bg) : bg;
    lines.push({
      layer: i,
      cells: fitCells(
        [
          { text: head, fg: done === total && total > 0 ? p.riskLow : p.focus, bg: rowBg },
          { text: fit(label, room), fg: p.fg, bg: rowBg, bold: current },
          { text: risk, fg: roleColor(riskRole(l.risk), p), bg: rowBg },
          { text: ` ${count}`, fg: p.muted, bg: rowBg },
        ],
        inner,
        rowBg,
      ),
    });
  });
  const h = overlay ? ctl.height - 3 : ctl.paneHeight;
  const start = Math.max(0, Math.min(lines.findIndex((x) => x.layer === ctl.sideSel) - h + 2, Math.max(0, lines.length - h)));
  const visible = lines.slice(start, start + h);
  return (
    <box
      width={w}
      height={overlay ? ctl.height - 1 : undefined}
      border
      borderColor={focused ? p.focus : p.muted}
      title=" Layers "
      titleColor={p.fg}
      backgroundColor={bg}
      flexDirection="column"
      {...(overlay ? { position: 'absolute' as const, left: 0, top: 1, zIndex: 10 } : {})}
      onMouseScroll={(e) => e.scroll && ctl.wheel('layers', e.scroll.direction === 'down' ? 'down' : 'up')}
    >
      {visible.map((ln, i) => (
        <Line
          key={i}
          cells={ln.cells}
          onMouseDown={
            ln.layer !== undefined
              ? () => {
                  ctl.openLayer(ln.layer!);
                  if (ctl.sideOverlay) ctl.sideOverlay = false;
                  ctl.notify();
                }
              : undefined
          }
        />
      ))}
    </box>
  );
}

function MainPane({ ctl }: { ctl: Controller }) {
  const p = ctl.palette;
  const l = ctl.layer;
  const rows = ctl.rows.rows;
  const h = ctl.paneHeight;
  const visible = rows.slice(ctl.scroll, ctl.scroll + h);
  const title =
    l.id === UNSTACKED_ID ? ' Unstacked ' : isUnstackedId(l.id) ? ` ${l.title} · unstacked ` : ` ${l.id === 'Unplaced' ? '' : l.id + ' '}${truncate(l.title, Math.max(10, ctl.paneWidth - 20))} · ${l.risk} risk `;
  const filler = Math.max(0, h - visible.length);
  if (ctl.compact) {
    const prog = ctl.layerProgress(l);
    const tail = isUnstackedId(l.id) ? ` ${prog.done}/${prog.total} ` : ` ${l.risk} ${prog.done}/${prog.total} `;
    const head = l.id === UNSTACKED_ID ? ' Unstacked' : isUnstackedId(l.id) ? ` ${l.title}` : ` ${l.id === 'Unplaced' ? '' : l.id + ' '}${l.title}`;
    const bar = p.sidebarBg ?? p.bg;
    return (
      <box flexGrow={1} backgroundColor={p.bg} flexDirection="column"
        onMouseScroll={(e) => e.scroll && ctl.wheel('main', e.scroll.direction === 'down' ? 'down' : 'up')}>
        <Line
          cells={fitCells(
            [
              { text: fit(head, Math.max(1, ctl.paneWidth - width(tail))), fg: ctl.focus === 'main' ? p.focus : p.fg, bg: bar, bold: true },
              { text: tail, fg: roleColor(riskRole(l.risk), p), bg: bar },
            ],
            ctl.paneWidth,
            bar,
          )}
        />
        {visible.map((r, i) => (
          <Line key={r.key} cells={rowCells(ctl, r, ctl.scroll + i === ctl.cursor && ctl.focus === 'main')} />
        ))}
        {Array.from({ length: filler }, (_, i) => (
          <Line key={`pad${i}`} cells={[{ text: ' '.repeat(ctl.paneWidth), bg: p.bg }]} />
        ))}
      </box>
    );
  }
  return (
    <box
      flexGrow={1}
      border
      borderColor={ctl.focus === 'main' ? p.focus : p.muted}
      title={title}
      titleColor={p.fg}
      backgroundColor={p.bg}
      flexDirection="column"
      onMouseScroll={(e) => e.scroll && ctl.wheel('main', e.scroll.direction === 'down' ? 'down' : 'up')}
    >
      {visible.map((r, i) => (
        <Line key={r.key} cells={rowCells(ctl, r, ctl.scroll + i === ctl.cursor && ctl.focus === 'main')} />
      ))}
      {Array.from({ length: filler }, (_, i) => (
        <Line key={`pad${i}`} cells={[{ text: ' '.repeat(ctl.paneWidth), bg: p.bg }]} />
      ))}
    </box>
  );
}

function EditorBox({ ctl }: { ctl: Controller }) {
  const p = ctl.palette;
  const ed = ctl.editor!;
  const kind = ed.mode === 'edit' ? 'edit comment' : ed.mode === 'ask' ? 'ask agent' : 'review comment';
  // Lines are numbered in the new file unless the line was deleted.
  const where = ed.line ? `${ed.line.side === 'old' ? 'old ' : ''}line ${ed.line.number}` : 'hunk';
  const title = ctl.compact
    ? ` ${ed.mode === 'ask' ? 'ask' : ed.mode === 'edit' ? 'edit' : 'comment'} · ${where} · ⏎ save · Esc `
    : ` ${kind} · ${where} · Enter save · Ctrl-j newline · Ctrl-e $EDITOR · Esc cancel `;
  const inner = ctl.width - 2;
  const before = ed.text.slice(0, ed.pos);
  const at = ed.text.slice(ed.pos, ed.pos + 1);
  const after = ed.text.slice(ed.pos + 1);
  // Render with a block cursor by splitting into lines.
  const marked = before + '\u0000' + (at && at !== '\n' ? at : ' ') + '\u0001' + (at === '\n' ? '\n' : '') + after;
  const lines = marked.split('\n').flatMap((l) => wrap(l, inner - 1));
  const maxLines = ctl.editorHeight - 2;
  const curLine = Math.max(0, lines.findIndex((l) => l.includes('\u0000')));
  const start = Math.max(0, Math.min(curLine - maxLines + 1, lines.length - maxLines));
  const shown = lines.slice(start, start + maxLines);
  const color = ed.mode === 'ask' ? p.askBorder : p.reviewBorder;
  return (
    <box height={ctl.editorHeight} border borderColor={color} title={title} titleColor={p.fg} backgroundColor={p.bg} flexDirection="column">
      {shown.map((l, i) => {
        const a = l.indexOf('\u0000');
        const b = l.indexOf('\u0001');
        const cells: Cell[] =
          a >= 0 && b > a
            ? [
                { text: ' ' + l.slice(0, a), fg: p.fg, bg: p.bg },
                { text: l.slice(a + 1, b), fg: p.bg ?? '#000000', bg: p.fg ?? '#ffffff' },
                { text: l.slice(b + 1), fg: p.fg, bg: p.bg },
              ]
            : [{ text: ' ' + l.replace(/[\u0000\u0001]/g, ''), fg: p.fg, bg: p.bg }];
        return <Line key={i} cells={fitCells(cells, inner, p.bg)} />;
      })}
    </box>
  );
}

function LearnPanel({ ctl }: { ctl: Controller }) {
  const p = ctl.palette;
  const ex = ctl.explainCursor();
  const h = ctl.learnHeight;
  const bg = p.sidebarBg ?? p.bg;
  const inner = ctl.compact ? ctl.width - 1 : ctl.width - 3;
  const body = ctl.compact ? h - 1 : h - 2;
  const lines: Cell[][] = [];
  // On small screens the title already says what kind of line this is; spend the rows on the words.
  const texts = ctl.compact && ex.title.endsWith(' line') && ex.lines.length > 1 ? ex.lines.slice(1) : ex.lines;
  for (const text of texts) {
    const dash = text.indexOf(' — ');
    const parts = wrap(text, inner);
    parts.forEach((part, i) => {
      if (i === 0 && dash > 0 && dash < part.length) {
        lines.push([
          { text: ' ' + part.slice(0, dash), fg: p.askBorder, bg, bold: true },
          { text: part.slice(dash), fg: p.fg, bg },
        ]);
      } else lines.push([{ text: ' ' + part, fg: p.fg, bg }]);
    });
  }
  const shown = lines.slice(0, body);
  if (lines.length > body && shown.length) {
    const last = shown[shown.length - 1]!;
    const tail = last[last.length - 1]!;
    shown[shown.length - 1] = [...last.slice(0, -1), { ...tail, text: [...tail.text.trimEnd()].slice(0, -1).join('') + '…' }];
  }
  while (shown.length < body) shown.push([{ text: '', bg }]);
  const title = ` Learn · ${ex.title} · ${ctl.deps.config.keys.explain} ask the agent · ${ctl.deps.config.keys.learn} off `;
  if (ctl.compact) {
    return (
      <box height={h} flexDirection="column" backgroundColor={bg}>
        <Line cells={[{ text: fit(` Learn · ${ex.title}`, ctl.width), fg: p.askBorder, bg, bold: true }]} />
        {shown.map((l, i) => (
          <Line key={i} cells={fitCells(l, ctl.width, bg)} />
        ))}
      </box>
    );
  }
  return (
    <box height={h} border borderColor={p.askBorder} title={truncate(title, ctl.width - 4)} titleColor={p.askBorder} backgroundColor={bg} flexDirection="column">
      {shown.map((l, i) => (
        <Line key={i} cells={fitCells(l, ctl.width - 2, bg)} />
      ))}
    </box>
  );
}

/** Help, grouped; keys that are a pair (down/up, next/previous) share a line. */
const HELP: { section: string; rows: [(KeyAction | string)[], string][] }[] = [
  {
    section: 'Move',
    rows: [
      [['down', 'up'], 'down / up (arrows work too)'],
      [['halfDown', 'halfUp'], 'half page down / up'],
      [['top', 'bottom'], 'top / bottom of the layer'],
      [['nextHunk', 'prevHunk'], 'next / previous hunk'],
      [['nextLayer', 'prevLayer'], 'next / previous layer'],
      [['nextUnreviewed'], 'next unreviewed hunk in any layer'],
      [['nextFinding'], 'next open review finding'],
      [['focus'], 'switch pane; Enter opens a layer'],
    ],
  },
  {
    section: 'Review',
    rows: [
      [['reviewed'], 'mark the hunk reviewed and move on (again to unmark)'],
      [['layerReviewed'], 'mark the whole layer reviewed'],
      [['expand'], 'fold or unfold the hunk'],
      [['comment'], 'comment on the cursor line'],
      [['edit', 'delete'], 'edit your comment / delete a draft'],
      [['resolve'], 'resolve a thread, or dismiss a finding'],
      [['accept'], 'keep a finding as your own comment'],
    ],
  },
  {
    section: 'Agent',
    rows: [
      [['ask'], 'ask about the cursor line'],
      [['send'], 'send your draft asks'],
      [['explain'], 'explain the cursor line for a beginner'],
      [['learn'], 'learning mode on / off'],
    ],
  },
  {
    section: 'Finish',
    rows: [
      [['export'], 'export markdown to the clipboard and a file'],
      [['submit'], 'submit the review to GitHub'],
      [['quit'], 'quit'],
    ],
  },
  {
    section: 'View',
    rows: [
      [['reload'], 'reload the diff'],
      [['wrap'], 'line wrap on / off'],
      [['sidebar'], 'layers pane on / off'],
      [['help'], 'this help'],
    ],
  },
];

function CenterBox({ ctl, title, lines, color, scroll = 0 }: { ctl: Controller; title: string; lines: Cell[][]; color: string; scroll?: number }) {
  const p = ctl.palette;
  const natural = Math.max(40, ...lines.map((l) => l.reduce((a, c) => a + width(c.text), 0) + 4));
  const w = ctl.compact ? ctl.width : Math.min(ctl.width - 4, natural);
  const h = Math.min(ctl.compact ? ctl.height : ctl.height - 2, lines.length + 2);
  const maxScroll = Math.max(0, lines.length - (h - 2));
  const from = Math.min(scroll, maxScroll);
  return (
    <box
      position="absolute"
      left={Math.max(0, Math.floor((ctl.width - w) / 2))}
      top={Math.max(0, Math.floor((ctl.height - h) / 2))}
      width={w}
      height={h}
      zIndex={20}
      border
      borderColor={color}
      title={title}
      titleColor={p.fg}
      backgroundColor={p.sidebarBg ?? p.bg}
      flexDirection="column"
    >
      {lines.slice(from, from + h - 2).map((l, i) => (
        <Line key={i} cells={fitCells(l, w - 2, p.sidebarBg ?? p.bg)} />
      ))}
    </box>
  );
}

function Overlay({ ctl }: { ctl: Controller }) {
  const p = ctl.palette;
  const o = ctl.overlay;
  if (!o) return null;
  const bg = p.sidebarBg ?? p.bg;
  if (o.type === 'help') {
    const keys = ctl.deps.config.keys as Record<string, string>;
    const keyText = (as: string[]) => as.map((a) => keys[a] ?? a).join(' / ');
    const keyW = Math.max(...HELP.flatMap((g) => g.rows.map(([as]) => width(keyText(as))))) + 3;
    const descW = Math.max(8, (ctl.compact ? ctl.width : Math.min(ctl.width - 4, 72)) - 2 - keyW);
    const lines: Cell[][] = [];
    for (const g of HELP) {
      lines.push([{ text: ' ' + g.section, fg: p.muted, bg, bold: true }]);
      for (const [as, d] of g.rows) {
        wrap(d, descW).forEach((part, i) =>
          lines.push([
            { text: i === 0 ? `  ${keyText(as).padEnd(keyW - 2)}` : ' '.repeat(keyW), fg: p.focus, bg, bold: true },
            { text: part, fg: p.fg, bg },
          ]),
        );
      }
    }
    for (const part of wrap('Mouse: the wheel scrolls, clicking a layer opens it. j/k scroll this help; any other key closes it.', descW + keyW - 1))
      lines.push([{ text: ' ' + part, fg: p.muted, bg }]);
    return <CenterBox ctl={ctl} title=" Help " lines={lines} color={p.focus} scroll={o.scroll} />;
  }
  if (o.type === 'picker') {
    const lines = SUBMIT_CHOICES.map((c, i) => [
      { text: i === o.sel ? ' ▸ ' : '   ', fg: p.focus, bg },
      { text: c.label, fg: p.fg, bg, bold: i === o.sel },
    ]);
    lines.push([{ text: ' j/k choose · Enter confirm · Esc cancel', fg: p.muted, bg }]);
    return <CenterBox ctl={ctl} title=" Submit review " lines={lines} color={p.focus} />;
  }
  const room = Math.max(10, (ctl.compact ? ctl.width : Math.min(ctl.width - 4, 80)) - 4);
  const lines = wrap(o.message, room).map((part) => [{ text: ' ' + part, fg: p.fg, bg }]);
  return <CenterBox ctl={ctl} title=" Confirm " lines={lines} color={p.riskMed} />;
}

export function App({ ctl }: { ctl: Controller }) {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const dims = useTerminalDimensions();
  ctl.resize(dims.width, dims.height);
  useEffect(() => ctl.subscribe(force), [ctl]);
  useOnResize((w, h) => ctl.resize(w, h));
  useKeyboard((k) => ctl.handleKey(k));
  usePaste((e) => ctl.editor && ctl.insertText(decodePasteBytes(e.bytes)));
  const p = ctl.palette;
  if (ctl.tooSmall) {
    const msg = wrap(`Too small: ${ctl.width}×${ctl.height}. plies needs at least 24×8. q quits.`, Math.max(1, ctl.width - 1));
    return (
      <box width={ctl.width} height={ctl.height} flexDirection="column" backgroundColor={p.bg}>
        {msg.slice(0, ctl.height).map((m, i) => (
          <Line key={i} cells={[{ text: fit(' ' + m, ctl.width), fg: p.riskMed, bg: p.bg }]} />
        ))}
      </box>
    );
  }
  return (
    <box width={ctl.width} height={ctl.height} flexDirection="column" backgroundColor={p.bg}>
      <Header ctl={ctl} />
      {ctl.bannerHeight > 0 && <Banner ctl={ctl} />}
      <box flexDirection="row" flexGrow={1}>
        {ctl.sidebarDocked && <Sidebar ctl={ctl} overlay={false} />}
        <MainPane ctl={ctl} />
      </box>
      {ctl.learnHeight > 0 && <LearnPanel ctl={ctl} />}
      {ctl.editor && <EditorBox ctl={ctl} />}
      <Footer ctl={ctl} />
      {ctl.sideOverlay && !ctl.sidebarDocked && <Sidebar ctl={ctl} overlay />}
      <Overlay ctl={ctl} />
    </box>
  );
}

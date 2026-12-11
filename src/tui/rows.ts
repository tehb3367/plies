import { hunkStats } from '../core/diff.ts';
import type { Comment, Hunk, Layer, Plan } from '../core/types.ts';
import { isUnstackedId } from '../core/types.ts';
import { RISK_BLURB } from '../core/glossary.ts';
import { TAB_WIDTH, flattenMarkdown, width, wrap } from './text.ts';

/** A styled run of text. Colours are semantic roles resolved against the palette at render time. */
export type Role =
  | 'fg' | 'muted' | 'gutter' | 'focus' | 'add' | 'del' | 'riskLow' | 'riskMed' | 'riskHigh'
  | 'ask' | 'note' | 'review' | 'file' | 'hunk' | 'repo';
export type Seg = { text: string; role?: Role; bold?: boolean };

export type Row =
  | { kind: 'text'; key: string; segs: Seg[]; hunkId?: string; commentId?: string; layerCard?: boolean }
  | { kind: 'hunk'; key: string; hunkId: string; segs: Seg[] }
  | { kind: 'collapsed'; key: string; hunkId: string; segs: Seg[] }
  | { kind: 'line'; key: string; hunkId: string; lineIndex: number; start: number; end: number; cont: boolean };

export type BuildInput = {
  layer: Layer;
  plan: Plan;
  hunks: Map<string, Hunk>;
  reviewed: Record<string, string>;
  comments: Comment[];
  /** Hunks whose collapsed state the user flipped with `o`. */
  toggled: Set<string>;
  width: number;
  wrap: boolean;
  /** Phone-sized layout: one line-number column, tighter indents, shortened paths. */
  compact?: boolean;
  /** Learning mode: show the layer's plain-language explanation and what its risk level means. */
  learning?: boolean;
};

export type BuiltRows = { rows: Row[]; numWidth: number; codeWidth: number };

export function riskRole(r: string): Role {
  return r === 'high' ? 'riskHigh' : r === 'med' ? 'riskMed' : 'riskLow';
}

export function expandTabs(s: string): string {
  if (!s.includes('\t')) return s;
  let out = '';
  for (const ch of s) {
    if (ch === '\t') out += ' '.repeat(TAB_WIDTH - (width(out) % TAB_WIDTH));
    else out += ch;
  }
  return out;
}

export function isCollapsed(hunkId: string, reviewed: Record<string, string>, toggled: Set<string>): boolean {
  return Boolean(reviewed[hunkId]) !== toggled.has(hunkId);
}

/**
 * Gutter: cursor column, old number, new number, marker and a space.
 * Compact: cursor column, one number (new side, or old for deleted lines), marker and a space.
 */
export function gutterWidth(numWidth: number, compact = false): number {
  return compact ? 1 + numWidth + 2 : 1 + numWidth + 1 + numWidth + 1 + 2;
}

/**
 * A hunk's path as segments: in a workspace the repo name comes first as a coloured badge, then the
 * path inside the repo (with the rename source, if any), shortened from the left to fit `max` cells.
 */
export function pathSegs(h: Hunk, max: number, bold: boolean): Seg[] {
  const strip = (p: string) => (h.repo && p.startsWith(h.repo + '/') ? p.slice(h.repo.length + 1) : p);
  const rest = h.oldPath ? `${strip(h.oldPath)} → ${strip(h.path)}` : strip(h.path);
  if (!h.repo) return [{ text: Number.isFinite(max) ? shortenPath(rest, max) : rest, role: 'file', bold }];
  const badge = h.repo;
  const room = Number.isFinite(max) ? Math.max(4, max - width(badge) - 1) : Infinity;
  return [
    { text: badge, role: 'repo', bold: true },
    { text: ' ' },
    { text: Number.isFinite(room) ? shortenPath(rest, room) : rest, role: 'file', bold },
  ];
}

/** Shorten a path from the left so it fits: "…/session/store.ts". */
export function shortenPath(path: string, max: number): string {
  if (width(path) <= max) return path;
  if (max <= 1) return '…';
  const parts = path.split('/');
  let out = parts[parts.length - 1]!;
  for (let i = parts.length - 2; i >= 0; i--) {
    const next = parts[i] + '/' + out;
    if (width(next) + 2 > max) break;
    out = next;
  }
  out = '…/' + out;
  if (width(out) <= max) return out;
  return '…' + [...out].slice(-(max - 1)).join('');
}

/** The function or section a hunk sits in: the text after the second @@ of its header. */
export function hunkContext(h: Hunk): string {
  return h.pseudo ? '' : h.header.replace(/^@@[^@]*@@\s*/, '').trim();
}

/** First line of a hunk, counted in the new file (or the old one when the hunk only deletes). */
export function hunkStart(h: Hunk): number {
  return h.newLines ? h.newStart : h.oldStart;
}

/** Pseudo-hunks stand for a whole file; say what happened to it without repeating the path. */
function pseudoLabel(h: Hunk): string {
  return h.header.startsWith('rename ') ? 'renamed' : h.header;
}

function lineAnchorMatches(c: Comment, h: Hunk, idx: number): boolean {
  if (!c.line) return false;
  const l = h.lines[idx]!;
  if (c.line.side === 'new') return l.kind !== 'del' && l.newNo === c.line.number;
  return l.kind !== 'add' && l.oldNo === c.line.number;
}

/** A box's label: what it is, plus a status only when there is something to act on. */
export function commentLabel(c: Comment): string {
  if (c.kind === 'finding') return findingLabel(c);
  if (c.kind === 'reply') return ' agent reply ';
  if (c.kind === 'note') return ' agent note ';
  if (c.kind === 'ask') return c.status === 'draft' ? ' ask · draft ' : c.status === 'pending' ? ' ask · sent ' : ' ask ';
  return c.postedAt ? ' comment · posted ' : ' comment ';
}

function kindRole(c: Comment): Role {
  if (c.kind === 'finding')
    return c.finding?.severity === 'important' ? 'riskHigh' : c.finding?.severity === 'pre_existing' ? 'riskMed' : 'muted';
  return c.kind === 'ask' || c.kind === 'reply' ? 'ask' : c.kind === 'note' ? 'note' : 'review';
}

/** "important", "pre-existing", "nit" — or the status when a finding has no severity. */
function findingLabel(c: Comment): string {
  const sev = c.finding?.severity?.replace('_', '-');
  return ` finding · ${c.finding?.source ?? 'review'}${sev ? ` · ${sev}` : ''} `;
}

/** Rows for one comment thread (root plus replies), drawn as boxes. */
export function threadRows(
  root: Comment,
  replies: Comment[],
  indent: number,
  paneWidth: number,
  keyPrefix: string,
  replyIndent = 2,
): Row[] {
  const rows: Row[] = [];
  if (root.status === 'resolved') {
    const first = flattenMarkdown(root.body).split('\n')[0] ?? '';
    rows.push({
      kind: 'text',
      key: `${keyPrefix}:${root.id}`,
      hunkId: root.hunkId,
      commentId: root.id,
      segs: [
        { text: ' '.repeat(indent) },
        {
          text:
            root.kind === 'finding'
              ? `${root.finding?.acceptedAs ? '✓ accepted' : '✗ dismissed'} finding · ${root.finding?.short ?? first}`
              : `✓ resolved · ${first}`,
          role: 'muted',
        },
      ],
    });
    return rows;
  }
  const box = (c: Comment, extra: number) => {
    const ind = indent + extra;
    const boxW = Math.max(Math.min(12, paneWidth - ind), Math.min(72, paneWidth - ind - 1));
    const inner = boxW - 4;
    const role = kindRole(c);
    const full = commentLabel(c);
    const label = width(full) <= boxW - 3 ? full : full.slice(0, Math.max(0, boxW - 3));
    const top = '┌' + label + '─'.repeat(Math.max(0, boxW - 2 - width(label))) + '┐';
    rows.push({ kind: 'text', key: `${keyPrefix}:${c.id}:t`, hunkId: c.hunkId, commentId: c.id, segs: [{ text: ' '.repeat(ind) }, { text: top, role }] });
    let text = flattenMarkdown(c.body) || ' ';
    if (c.kind === 'finding' && c.finding?.nearby && c.finding.givenLine)
      text = `(line ${c.finding.givenLine} is outside the diff)\n${text}`;
    const body = wrap(text, inner);
    body.forEach((line, i) => {
      rows.push({
        kind: 'text',
        key: `${keyPrefix}:${c.id}:b${i}`,
        hunkId: c.hunkId,
        commentId: c.id,
        segs: [
          { text: ' '.repeat(ind) },
          { text: '│ ', role },
          { text: line + ' '.repeat(Math.max(0, inner - width(line))) },
          { text: ' │', role },
        ],
      });
    });
    rows.push({
      kind: 'text',
      key: `${keyPrefix}:${c.id}:e`,
      hunkId: c.hunkId,
      commentId: c.id,
      segs: [{ text: ' '.repeat(ind) }, { text: '└' + '─'.repeat(boxW - 2) + '┘', role }],
    });
  };
  box(root, 0);
  for (const r of replies) box(r, replyIndent);
  return rows;
}

/** Flatten one layer into rows: the layer card, then its hunks in plan order with inline comment threads. */
export function buildRows(input: BuildInput): BuiltRows {
  const { layer, hunks, reviewed, comments, toggled } = input;
  const paneW = Math.max(20, input.width);
  const rows: Row[] = [];
  const layerHunks = layer.hunks.map((id) => hunks.get(id)).filter((h): h is Hunk => Boolean(h));

  let maxNo = 1;
  for (const h of layerHunks) maxNo = Math.max(maxNo, h.oldStart + h.oldLines, h.newStart + h.newLines);
  const compact = input.compact ?? false;
  const numWidth = Math.max(compact ? 2 : 3, String(maxNo).length);
  const gw = gutterWidth(numWidth, compact);
  const codeWidth = Math.max(10, paneW - gw);

  // ---- layer card ----
  const cardText = (key: string, segs: Seg[]) => rows.push({ kind: 'text', key, segs, layerCard: true });
  const isUnstacked = isUnstackedId(layer.id);
  if (isUnstacked) {
    // The pane title already says "Unstacked"; the card only says how to get a plan.
    const repo = layer.id.includes(':') ? layer.title : null;
    const text = repo
      ? `No plan yet: every change in ${repo}, in file order. Run /plies in your agent to plan across all the repos.`
      : 'No plan yet: every hunk in file order. Run /plies in your agent to plan this review.';
    for (const [i, l] of wrap(text, paneW - 2).entries()) cardText(`card:why${i}`, [{ text: ' ' + l, role: 'muted' }]);
  } else {
    // The pane title and the layers pane already name the layer and its group.
    const why = flattenMarkdown(layer.why);
    if (why && compact) {
      wrap(why, paneW - 2).forEach((l, i) => cardText(`card:why${i}`, [{ text: ' ' + l }]));
    } else if (why) {
      const lines = wrap(why, paneW - 7);
      lines.forEach((l, i) =>
        cardText(`card:why${i}`, i === 0 ? [{ text: ' Why: ', role: 'muted' }, { text: l }] : [{ text: '      ' + l }]),
      );
    }
    if (input.learning) {
      const blocks: { label: string; text: string }[] = [];
      if (layer.explain) blocks.push({ label: ' In plain words: ', text: flattenMarkdown(layer.explain) });
      blocks.push({ label: ` Risk (${layer.risk}): `, text: RISK_BLURB[layer.risk].replace(/^\w+ risk: /, '') });
      for (const [bi, b] of blocks.entries()) {
        const lines = compact ? wrap(b.text, paneW - 2) : wrap(b.text, paneW - b.label.length - 1);
        if (compact) {
          cardText(`card:learn${bi}h`, [{ text: b.label.trimEnd(), role: 'ask', bold: true }]);
          lines.forEach((l, i) => cardText(`card:learn${bi}:${i}`, [{ text: ' ' + l }]));
        } else {
          lines.forEach((l, i) =>
            cardText(`card:learn${bi}:${i}`, [
              { text: i === 0 ? b.label : ' '.repeat(b.label.length), role: 'ask', bold: i === 0 },
              { text: l },
            ]),
          );
        }
      }
    }
    if (layer.dependsOn?.length) {
      const deps = layer.dependsOn
        .map((d) => {
          const dl = input.plan.layers.find((x) => x.id === d);
          return dl ? `${d} ${dl.title}` : d;
        })
        .join(', ');
      const label = ' Depends on: ';
      wrap(deps, paneW - label.length - 1).forEach((l, i) =>
        cardText(`card:deps${i}`, [{ text: i === 0 ? label : ' '.repeat(label.length), role: 'muted' }, { text: l }]),
      );
    }
  }
  if (rows.length) rows.push({ kind: 'text', key: 'card:blank', segs: [{ text: '' }], layerCard: true });

  // ---- hunks ----
  const roots = comments.filter((c) => c.kind !== 'reply');
  const repliesOf = new Map<string, Comment[]>();
  for (const c of comments) {
    if (c.kind === 'reply' && c.parentId) {
      const list = repliesOf.get(c.parentId) ?? [];
      list.push(c);
      repliesOf.set(c.parentId, list);
    }
  }
  const fileTotals = new Map<string, { added: number; removed: number }>();
  for (const h of layerHunks) {
    const t = fileTotals.get(h.path) ?? { added: 0, removed: 0 };
    const s = hunkStats(h);
    t.added += s.added;
    t.removed += s.removed;
    fileTotals.set(h.path, t);
  }
  let prevPath: string | null = null;
  const commentIndent = compact ? 2 : gw;
  for (const h of layerHunks) {
    const done = Boolean(reviewed[h.id]);
    const hidden = roots.filter((c) => c.hunkId === h.id && c.status !== 'resolved');
    if (isCollapsed(h.id, reviewed, toggled) || h.pseudo) {
      // One row: path, where in the file (or what happened to it), and what folding hides.
      const n = h.lines.length;
      const findings = hidden.filter((c) => c.kind === 'finding').length;
      const threads = hidden.length - findings;
      const folded = !h.pseudo || hidden.length > 0;
      const extra = [
        !h.pseudo ? `${n} line${n === 1 ? '' : 's'}` : '',
        findings ? `${findings} finding${findings === 1 ? '' : 's'}` : '',
        threads ? `${threads} comment${threads === 1 ? '' : 's'}` : '',
      ].filter(Boolean);
      const ctx = hunkContext(h);
      const where = h.pseudo ? `  ${pseudoLabel(h)}` : `:${hunkStart(h)}`;
      const after = !h.pseudo && ctx && !compact ? `  ${ctx}` : '';
      const tail = !folded || !isCollapsed(h.id, reviewed, toggled)
        ? ''
        : compact
          ? `  ${h.pseudo ? '' : n}${findings ? ` ⚑${findings}` : ''}${threads ? ` ✎${threads}` : ''}`.trimEnd()
          : `  ${extra.join(' · ')}`;
      const room = paneW - 3 - width(where) - width(after) - width(tail);
      rows.push({
        kind: isCollapsed(h.id, reviewed, toggled) ? 'collapsed' : 'hunk',
        key: `h:${h.id}`,
        hunkId: h.id,
        segs: [
          { text: ' ' },
          // A pseudo-hunk has nothing to unfold, so no ▸ until it is reviewed.
          ...(done ? [{ text: '✓ ', role: 'riskLow' as Role }] : h.pseudo ? [] : [{ text: '▸ ', role: 'muted' as Role }]),
          ...pathSegs(h, compact ? Math.max(8, room) : Infinity, Boolean(h.pseudo)),
          { text: where, role: h.pseudo ? 'muted' : 'hunk' },
          ...(after ? [{ text: after, role: 'hunk' as Role }] : []),
          ...(tail ? [{ text: tail, role: 'muted' as Role }] : []),
        ],
      });
      prevPath = null; // show the file header again after a one-row hunk
      if (!isCollapsed(h.id, reviewed, toggled)) {
        // A pseudo-hunk has no lines, but its threads still belong under it.
        for (const c of roots.filter((x) => x.hunkId === h.id))
          rows.push(...threadRows(c, repliesOf.get(c.id) ?? [], commentIndent, paneW, `c:${h.id}`));
        rows.push({ kind: 'text', key: `gap:${h.id}`, hunkId: h.id, segs: [{ text: '' }] });
      }
      continue;
    }
    if (h.path !== prevPath) {
      const t = fileTotals.get(h.path)!;
      // "modified" is the usual case, so only an unusual status is worth a word.
      const status = h.fileStatus === 'modified' ? '' : `  ${h.fileStatus}`;
      const stats = `${status}  +${t.added} −${t.removed}`;
      rows.push({
        kind: 'text',
        key: `f:${h.id}`,
        hunkId: h.id,
        segs: [
          { text: ' ' },
          ...pathSegs(h, compact ? Math.max(8, paneW - 2 - width(stats)) : Infinity, true),
          ...(status ? [{ text: status, role: 'muted' as Role }] : []),
          { text: '  ' },
          { text: `+${t.added}`, role: 'add' },
          { text: ' ' },
          { text: `−${t.removed}`, role: 'del' },
        ],
      });
      prevPath = h.path;
    }
    // The gutter already numbers every line, so the divider only names the function or section.
    const ctx = hunkContext(h);
    rows.push({
      kind: 'hunk',
      key: `h:${h.id}`,
      hunkId: h.id,
      segs: [
        { text: ' ' },
        done ? { text: '✓', role: 'riskLow' } : { text: '⋯', role: 'muted' },
        ...(ctx ? [{ text: ' ' + ctx, role: 'hunk' as Role }] : []),
      ],
    });
    const hunkRoots = roots.filter((c) => c.hunkId === h.id);
    const placed = new Set<string>();
    h.lines.forEach((l, idx) => {
      const text = expandTabs(l.text);
      const w = width(text);
      if (!input.wrap || w <= codeWidth) {
        rows.push({ kind: 'line', key: `l:${h.id}:${idx}`, hunkId: h.id, lineIndex: idx, start: 0, end: text.length, cont: false });
      } else {
        let start = 0;
        let part = 0;
        while (start < text.length) {
          let end = start;
          let used = 0;
          while (end < text.length) {
            const cp = text.codePointAt(end)!;
            const ch = String.fromCodePoint(cp);
            const cw = Math.max(0, Bun.stringWidth(ch));
            if (used + cw > codeWidth) break;
            used += cw;
            end += ch.length;
          }
          if (end === start) end = start + 1;
          // Prefer breaking after a space or punctuation in the last half of the row, so words stay whole.
          if (end < text.length) {
            const min = start + Math.floor((end - start) / 2);
            for (let k = end; k > min; k--) {
              if (/[\s,;(){}\[\]<>=+\-*/|&:]/.test(text[k - 1]!)) {
                end = k;
                break;
              }
            }
          }
          rows.push({ kind: 'line', key: `l:${h.id}:${idx}:${part}`, hunkId: h.id, lineIndex: idx, start, end, cont: part > 0 });
          start = end;
          part++;
        }
      }
      for (const c of hunkRoots) {
        if (!placed.has(c.id) && lineAnchorMatches(c, h, idx)) {
          placed.add(c.id);
          rows.push(...threadRows(c, repliesOf.get(c.id) ?? [], commentIndent, paneW, `c:${h.id}`));
        }
      }
    });
    for (const c of hunkRoots) {
      if (!placed.has(c.id)) rows.push(...threadRows(c, repliesOf.get(c.id) ?? [], commentIndent, paneW, `c:${h.id}`));
    }
    rows.push({ kind: 'text', key: `gap:${h.id}`, hunkId: h.id, segs: [{ text: '' }] });
  }
  if (layerHunks.length === 0) rows.push({ kind: 'text', key: 'empty', segs: [{ text: ' (no hunks)', role: 'muted' }] });
  return { rows, numWidth, codeWidth };
}

/** Line anchor of a row, for comments typed on the cursor line. */
export function anchorOf(row: Row, hunks: Map<string, Hunk>): { side: 'old' | 'new'; number: number } | undefined {
  if (row.kind !== 'line') return undefined;
  const l = hunks.get(row.hunkId)?.lines[row.lineIndex];
  if (!l) return undefined;
  if (l.kind === 'del') return { side: 'old', number: l.oldNo! };
  return { side: 'new', number: l.newNo! };
}

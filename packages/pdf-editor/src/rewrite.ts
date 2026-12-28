// "Rewrite" find/replace: edits the page's own text operators, so the old text is really gone from the file.
//
// The replacement is set in the very font object, size and colour of the text it replaces. Embedded fonts are
// usually subsets, so a replacement may only use glyphs the document already draws in that font; a match whose
// replacement needs any other letter is left untouched and reported. See pdftext.ts for how page text is
// decoded (pdf.js) and edited (pdf-lib) in lockstep.
//
// Geometry: text that follows a match on the same line keeps its place relative to the new text. Each line
// carries a running shift S; every later operator on the line gets a leading TJ adjustment that puts its first
// glyph exactly at (original position + S). Positioning operators themselves are never changed.
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';
import { addSource, getPage, pageMatrix, sources } from './pdf';
import { apply } from './geom';
import { checkpoint, getState, setDoc, setUI } from './store';
import { analyzePage, pjShowsDeep, scanFonts, writeWidths } from './pdftext';
import type { FontInfo, GlyphInfo, GlyphItem, NumItem, Show, ShowItem, Unit } from './pdftext';
import { findMatches } from './replace';
import type { FindOptions, ReplaceResult } from './replace';
import type { Hit, PageRec, Rect } from './types';
import { moveAnnotKeys } from './annots';
import { dropUnreachable } from './redact';

// Same semantics as the cover-mode finder (replace.ts buildRegex).
function buildRegex(query: string, o: FindOptions) {
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(o.wholeWord ? `(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])` : esc, o.matchCase ? 'gu' : 'giu');
}

const SPACE_EM = 0.2;   // a TJ gap or inter-operator gap wider than this (in em) reads as a word space
const LINE_GAP = 1.2;   // operators further apart than this (em) along the baseline start a new line
const LINE_BACK = 0.5;  // ... or overlapping the previous one by more than this
const BASELINE = 0.5;   // max perpendicular distance (device units) between operators of one line
const RIDER_RISE = 0.5; // a rider's baseline is at most this many em (of the line's largest) off the line's
const RIDER_MARK = '\uFFFC'; // set around a rider's letters in the line's text: no match crosses it

/** Per-operator geometry in device (page user) space. `ok`: usable for line building; `t3`: a Type 3 font,
 *  which joins lines like any other text (so matches touching it are found and reported) but is never edited. */
interface Geo { scale: number; dx: number; dy: number; s0: number; p: number; em: number; pos: number[]; ok: boolean; t3: boolean; vend: number }
function geometry(s: Show): Geo {
  const [a, b, , , e, f] = s.M;
  const scale = Math.hypot(a, b);
  const dx = scale ? a / scale : 1, dy = scale ? b / scale : 0;
  const pos: number[] = [];
  let x = 0;
  for (const it of s.items) { pos.push(x); x += it.adv; }
  // Visual end: without the character / word spacing after the last glyph (groff, for one, sets the gap after
  // a full stop with Tc on the operator that shows ". B", and positions the rest of the word on its own).
  const last = s.items[s.items.length - 1];
  const trail = last?.g ? (s.Tc + (last.code.length === 1 && last.code[0] === 32 ? s.Tw : 0)) * s.Th : 0;
  const s0 = e * dx + f * dy;
  return {
    scale, dx, dy, s0, p: -e * dy + f * dx, em: Math.abs(s.size) * scale, pos, vend: s0 + (x - trail) * scale,
    ok: scale > 1e-9 && Math.abs(s.size * s.Th) > 1e-9, t3: s.meta.kind === 'type3',
  };
}

interface LChar { ch: string; op: number; it: number; first: boolean; last: boolean; syn: boolean }
interface Line { ops: number[]; text: string; chars: LChar[]; spaceTJ: number[]; gapSpaces: number[] }

const normU = (u: string) => (/[ﬀ-ﬆ]/.test(u) ? u.normalize('NFKC') : u);

/** Lines of operators on one baseline. A raised or lowered run (footnote mark, superscript, subscript) that is
 *  smaller than the line and starts where the line's text ends is a rider: it joins the line, so it and what follows
 *  it move with the line's text. Its letters stay in the text between two U+FFFC, so no match spans its edge. */
function buildLines(shows: Show[], geo: Geo[]): Line[] {
  const lines: Line[] = [];
  let cur: Line | null = null;
  let curEm = 0; // the current line's largest em
  for (let k = 0; k < shows.length; k++) {
    const g = geo[k];
    let join = false, rider = false;
    if (cur && g.ok) {
      const j = cur.ops[cur.ops.length - 1], h = geo[j], first = geo[cur.ops[0]];
      if (h.ok && g.dx * first.dx + g.dy * first.dy > 0.9999) {
        const p = -shows[k].M[4] * first.dy + shows[k].M[5] * first.dx;
        const s = shows[k].M[4] * first.dx + shows[k].M[5] * first.dy;
        const prevEnd = h.vend;
        const em = Math.max(g.em, h.em);
        const near = s - prevEnd >= -LINE_BACK * em && s - prevEnd <= LINE_GAP * em;
        const off = Math.abs(p - first.p);
        join = off <= BASELINE && near;
        if (!join && near && off <= RIDER_RISE * curEm && g.em < curEm) { join = true; rider = true; }
      }
    }
    if (!join || !cur) { cur = { ops: [], text: '', chars: [], spaceTJ: [], gapSpaces: [] }; lines.push(cur); curEm = 0; }
    curEm = Math.max(curEm, g.em);
    const line = cur;
    if (line.ops.length) {
      const j = line.ops[line.ops.length - 1];
      const gap = g.s0 - geo[j].vend;
      if (gap > SPACE_EM * Math.max(g.em, geo[j].em) && !/\s$/.test(line.text)) {
        line.chars.push({ ch: ' ', op: -1, it: -1, first: true, last: true, syn: true });
        line.text += ' ';
        line.gapSpaces.push(gap);
      }
    }
    line.ops.push(k);
    const mark = () => { line.chars.push({ ch: RIDER_MARK, op: -1, it: -1, first: true, last: true, syn: true }); line.text += RIDER_MARK; };
    if (rider) mark();
    shows[k].items.forEach((it, i) => {
      if (it.g) {
        const u = [...normU(it.u)];
        u.forEach((ch, n) => line.chars.push({ ch, op: k, it: i, first: n === 0, last: n === u.length - 1, syn: false }));
        line.text += u.join('');
      } else if ((-it.v / 1000) * shows[k].Th > SPACE_EM && !/\s$/.test(line.text)) {
        line.chars.push({ ch: ' ', op: k, it: i, first: true, last: true, syn: true });
        line.text += ' ';
        line.spaceTJ.push(it.v);
      }
    });
    if (rider) mark();
  }
  // A synthetic space right before a real one is redundant.
  for (const l of lines) {
    for (let c = l.chars.length - 2; c >= 0; c--) {
      if (l.chars[c].syn && l.chars[c].ch !== RIDER_MARK && /\s/.test(l.chars[c + 1].ch)) { l.chars.splice(c, 1); l.text = l.text.slice(0, c) + l.text.slice(c + 1); }
    }
  }
  return lines;
}

interface Edit { opA: number; ia: number; opB: number; ib: number; R: ShowItem[]; m0: number; delta: number }
type SkipKind = 'glyph' | 'page' | 'form' | 'formvar' | 'direct' | 'type3' | 'hidden' | 'ligature' | 'edge' | 'vertical' | 'lost';
const KINDS: SkipKind[] = ['glyph', 'page', 'form', 'formvar', 'direct', 'type3', 'hidden', 'ligature', 'edge', 'vertical', 'lost'];
/** What rewrite mode does with a match: rewrites it, or leaves it alone for one of the skip reasons. */
export type MatchKind = 'replace' | SkipKind;
const newTally = (): Tally => ({ replaced: 0, skip: Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<SkipKind, number>, missing: new Set() });
interface Tally { replaced: number; skip: Record<SkipKind, number>; missing: Set<string> }

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const fmt = (n: number) => { const r = Math.round(n * 1000) / 1000; return Object.is(r, -0) ? '0' : String(r); };
const hex = (codes: number[]) => '<' + codes.map((c) => c.toString(16).padStart(2, '0')).join('') + '>';

/** Highlight box of a match, across its baseline: this much of the text height above it and below it. The height
 *  is the font size on the operator's vertical axis, so text stretched or squeezed horizontally (a scan's text
 *  layer fitted to the words' widths) still gets a box as high as its letters. */
const BOX_UP = 1.0, BOX_DOWN = 0.25;

/** A match found in one content stream: its kind, the edit that rewrites it (kind 'replace' with a replacement),
 *  its line (index into the stream's lines) and the corners of its box in page user space. */
interface Located { kind: MatchKind; edit?: Edit; line: number; corners: [number, number][]; missing?: string[] }

/** Find every match in one validated content stream (page or form) and decide what rewrite mode does with it.
 *  Lines never continue across a stream boundary. With `replacement` null only what does not depend on it is
 *  worked out (the find panel's count and boxes): letters the font lacks are not checked and nothing is edited. */
function planStream(shows: Show[], fonts: Map<string, FontInfo> | null, re: RegExp, replacement: string | null) {
  const geo = shows.map(geometry);
  const lines = buildLines(shows, geo);
  const itemStart = (k: number, i: number) => geo[k].s0 + geo[k].pos[i] * geo[k].scale;
  const found: Located[] = [];

  lines.forEach((line, ln) => {
    for (const m of line.text.matchAll(re)) {
      if (!m[0].length) continue;
      const c0 = line.chars[m.index], c1 = line.chars[m.index + m[0].length - 1];
      const corners = boxCorners(shows, geo, line.chars.slice(m.index, m.index + m[0].length), itemStart);
      const skip = (kind: SkipKind) => found.push({ kind, line: ln, corners });
      if (c0.op < 0 || c1.op < 0 || !shows[c0.op].items[c0.it].g || !shows[c1.op].items[c1.it].g) { skip('edge'); continue; }
      if (!c0.first || !c1.last) { skip('ligature'); continue; }
      const opA = c0.op, ia = c0.it, opB = c1.op, ib = c1.it;
      if (line.ops.some((k) => k >= opA && k <= opB && (geo[k].t3 || !geo[k].ok))) { skip('type3'); continue; }
      // Text render modes 3 (invisible) and 7 (clipping only) paint nothing: such a match is not rewritten.
      if (line.ops.some((k) => k >= opA && k <= opB && (shows[k].mode === 3 || shows[k].mode === 7))) { skip('hidden'); continue; }
      if (replacement === null || !fonts) { found.push({ kind: 'replace', line: ln, corners }); continue; }
      const A = shows[opA], gA = geo[opA];
      const inv = fonts.get(A.css);
      const unit = (A.size * A.Th) / 1000; // text-space length of one TJ unit
      const spaceTJ = line.spaceTJ.length ? median(line.spaceTJ)
        : line.gapSpaces.length ? -median(line.gapSpaces) / (unit * gA.scale) : -300;
      // Letter spacing: the replacement should get the Tc most of the matched glyphs had. It sits in the first
      // operator, whose Tc may be a one-off (groff's ". B" operators), so cancel the difference glyph by glyph.
      const perOp = new Map<number, number>();
      for (let c = m.index; c < m.index + m[0].length; c++) if (line.chars[c].op >= 0 && line.chars[c].first) perOp.set(line.chars[c].op, (perOp.get(line.chars[c].op) ?? 0) + 1);
      let major = opA;
      for (const [k, n] of perOp) if (n > (perOp.get(major) ?? 0)) major = k;
      const extra = (A.Tc - shows[major].Tc) * 1000 / A.size;
      const R: ShowItem[] = [];
      const missing: string[] = [];
      const used: GlyphInfo[] = [];
      for (const ch of replacement) {
        const gi = inv?.glyphs.get(ch);
        if (gi) {
          used.push(gi);
          const sp = gi.code.length === 1 && gi.code[0] === 32;
          R.push({ g: true, code: gi.code, u: ch, w: gi.width, fontChar: gi.fontChar, adv: (gi.width / 1000 * A.size + A.Tc + (sp ? A.Tw : 0)) * A.Th });
          if (Math.abs(extra) > 0.01) R.push({ g: false, v: extra, adv: -extra * unit });
        } else if (/\s/.test(ch)) R.push({ g: false, v: spaceTJ, adv: -spaceTJ * unit });
        else missing.push(ch);
      }
      if (missing.length || !inv) { found.push({ kind: 'glyph', line: ln, corners, missing }); continue; }
      writeWidths(A.font, used); // letters the document never drew: /Widths must give them their width
      const m0 = itemStart(opA, ia);
      const m1 = itemStart(opB, ib) + shows[opB].items[ib].adv * geo[opB].scale;
      const advR = R.reduce((a, it) => a + it.adv, 0) * gA.scale;
      found.push({ kind: 'replace', line: ln, corners, edit: { opA, ia, opB, ib, R, m0, delta: advR - (m1 - m0) } });
    }
  });
  return { geo, lines, found };
}

/** Corners (page user space) of the box over a match's characters: from its first glyph's start to its last glyph's
 *  end along the baseline, and across it BOX_UP / BOX_DOWN of the first glyph's text height. */
function boxCorners(shows: Show[], geo: Geo[], chars: LChar[], itemStart: (k: number, i: number) => number): [number, number][] {
  const real = chars.filter((c) => c.op >= 0 && shows[c.op].items[c.it].g);
  const ends = real.length ? real : chars.filter((c) => c.op >= 0);
  if (!ends.length) return [];
  const a = ends[0], b = ends[ends.length - 1];
  const g = geo[a.op], M = shows[a.op].M;
  const s0 = itemStart(a.op, a.it), s1 = itemStart(b.op, b.it) + shows[b.op].items[b.it].adv * geo[b.op].scale;
  const h = Math.abs(shows[a.op].size) * Math.hypot(M[2], M[3]);
  // which way is up for the glyphs: the operator's vertical axis, against the baseline frame's normal
  const up = (M[2] * -g.dy + M[3] * g.dx) * shows[a.op].size < 0 ? -1 : 1;
  const out: [number, number][] = [];
  for (const s of [s0, s1]) for (const p of [g.p - up * BOX_DOWN * h, g.p + up * BOX_UP * h]) out.push([s * g.dx - p * g.dy, s * g.dy + p * g.dx]);
  return out;
}

/** Put the planned edits of one content stream into its bytes. Returns the new content, or null if nothing changed. */
function applyStream(shows: Show[], content: Uint8Array, geo: Geo[], lines: Line[], found: Located[]): Uint8Array | null {
  const itemStart = (k: number, i: number) => geo[k].s0 + geo[k].pos[i] * geo[k].scale;
  const editsByLine = new Map<Line, Edit[]>();
  for (const f of found) if (f.edit) editsByLine.set(lines[f.line], [...(editsByLine.get(lines[f.line]) ?? []), f.edit]);
  if (!editsByLine.size) return null;

  // Walk every operator in stream order, tracking how far each one's end moved (text-space units), because an
  // operator whose start is carried over from the previous one moves with it.
  const splices: { b0: number; b1: number; text: string }[] = [];
  let disp = 0; // displacement of the previous operator's end, in its text-space units
  for (const line of lines) {
    const edits = editsByLine.get(line);
    if (!edits) {
      for (const k of line.ops) disp = shows[k].carried ? disp : 0;
      continue;
    }
    const first = line.ops[0];
    let S = shows[first].carried ? disp * geo[first].scale : 0;
    const startAt = new Map(edits.map((e) => [`${e.opA}:${e.ia}`, e]));
    const deleted = (k: number, i: number) => edits.some((e) =>
      (k > e.opA || (k === e.opA && i >= e.ia)) && (k < e.opB || (k === e.opB && i <= e.ib)));
    for (const k of line.ops) {
      const s = shows[k], g = geo[k];
      const entries: { it: ShowItem; target?: number }[] = [];
      let changed = false;
      s.items.forEach((it, i) => {
        const e = startAt.get(`${k}:${i}`);
        if (e) {
          e.R.forEach((r, n) => entries.push({ it: r, target: n === 0 && r.g ? e.m0 + S : undefined }));
          S += e.delta;
          changed = true;
        }
        if (deleted(k, i)) { changed = true; return; }
        entries.push({ it, target: it.g ? itemStart(k, i) + S : undefined });
      });
      const origStart = g.s0, origEnd = g.s0 + s.total * g.scale;
      const actualStart = s.carried ? origStart + disp * g.scale : origStart;
      let offset = 0, L = 0;
      for (const en of entries) {
        if (en.target !== undefined) { L = en.target - (actualStart + offset * g.scale); break; }
        offset += en.it.adv;
      }
      const unit = (s.size * s.Th) / 1000;
      const tj = -L / (unit * g.scale);
      const lead = Math.abs(tj) >= 0.05;
      const newTotal = entries.reduce((a, en) => a + en.it.adv, 0) + (lead ? L / g.scale : 0);
      disp = (actualStart + newTotal * g.scale - origEnd) / g.scale;
      if (!changed && !lead) continue;
      const parts: string[] = [];
      if (lead) parts.push(fmt(tj));
      let run: number[] | null = null;
      for (const { it } of entries) {
        if (it.g) { (run ??= []).push(...(it as GlyphItem).code); continue; }
        if (run) { parts.push(hex(run)); run = null; }
        parts.push(fmt((it as NumItem).v));
      }
      if (run) parts.push(hex(run));
      const prefix = s.op === "'" ? 'T* ' : s.op === '"' ? `${fmt(s.aw)} Tw ${fmt(s.ac)} Tc T* ` : '';
      splices.push({ b0: s.b0, b1: s.b1, text: `${prefix}[${parts.join(' ')}] TJ` });
    }
  }

  splices.sort((a, b) => a.b0 - b.b0);
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let at = 0;
  for (const sp of splices) {
    chunks.push(content.subarray(at, sp.b0), enc.encode(sp.text));
    at = sp.b1;
  }
  chunks.push(content.subarray(at));
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** Matches in text we can see (via pdf.js) but do not edit: each operator's text on its own. */
function countLoose(list: { glyphs: unknown[] }[], re: RegExp) {
  let n = 0;
  for (const s of list) {
    let text = '';
    for (const g of s.glyphs) text += typeof g === 'number' ? (g < -200 ? ' ' : '') : normU((g as { unicode: string }).unicode ?? '');
    n += [...text.matchAll(re)].filter((m) => m[0].length).length;
  }
  return n;
}

/** The reason's wording for matches in hidden text, after "is" / "are". */
export const HIDDEN_TAIL = 'in hidden text (such as a scan\'s searchable text layer), which rewrite mode leaves unchanged; use Cover to change what the page shows, and the hidden text keeps the old words';

function reasonOf(t: Tally): string | undefined {
  const chars = [...t.missing].slice(0, 12).map((c) => `"${c}"`).join(' ');
  // [count, phrase for one match, phrase for several]
  const parts: [number, string, string][] = [
    [t.skip.glyph, 'needs', 'need'], [t.skip.page, 'is', 'are'], [t.skip.form, 'is', 'are'], [t.skip.formvar, 'is', 'are'],
    [t.skip.direct, 'is', 'are'], [t.skip.type3, 'is', 'are'], [t.skip.hidden, 'is', 'are'],
    [t.skip.ligature, 'starts or ends', 'start or end'], [t.skip.edge, 'starts or ends', 'start or end'],
    [t.skip.vertical, 'is', 'are'], [t.skip.lost, '', ''],
  ];
  const tails = [
    `letters this document's embedded font does not contain${chars ? ` (${chars})` : ''}`,
    'on pages whose text could not be matched up safely with the file',
    'inside reused graphics (form XObjects) whose text could not be matched up safely with the file',
    'inside reused graphics (form XObjects) that come out differently in the different places they are drawn',
    'inside graphics embedded in a way rewrite mode cannot copy (unreferenced form XObjects)',
    'drawn (at least partly) with a Type 3 font, whose letters are small drawings rewrite mode cannot change',
    HIDDEN_TAIL,
    'inside a ligature glyph',
    'at a gap between words rather than at a letter',
    'on pages (or in reused graphics) with vertical text, which rewrite mode does not edit',
    '',
  ];
  const phrase = (i: number, n: number) => i === parts.length - 1 ? 'could not be located in the page\'s text operators'
    : `${n === 1 ? parts[i][1] : parts[i][2]} ${tails[i]}`;
  const live = parts.map((p, i) => [p[0], i] as const).filter(([n]) => n > 0);
  const total = live.reduce((a, [n]) => a + n, 0);
  if (!total) return undefined;
  if (live.length === 1) return `${total} ${total === 1 ? 'match' : 'matches'} ${phrase(live[0][1], total)}.`;
  return `${total} matches were left unchanged: ${live.map(([n, i]) => `${n} ${phrase(i, n)}`).join('; ')}.`;
}

/** Which unit's resources a Do inside `u` resolves against: `u` itself if it is the page or has its own
 *  /Resources, otherwise (recursively) the unit that paints it. */
const ownerOf = (u: Unit): Unit => (u.parent === null || u.ownRes ? u : ownerOf(u.parent));

/** One match as rewrite mode sees it. */
export interface PlannedMatch {
  /** PageRec.id */ page: string;
  kind: MatchKind;
  /** display space (pageMatrix), over the match's glyphs; null when the match could not be located in the content */
  box: Rect | null;
  /** false: under the patch of an earlier edit (Edit text), so the user never sees it: it is rewritten with the rest
   *  but neither shown nor counted */
  counted: boolean;
  /** rewritten matches: the content line they are on (for the overflow estimate) and how much longer the line gets
   *  by this match (page units along the baseline) */
  line?: string; growth?: number;
  missing?: string[];
}
/** A line rewrite mode changes: where it is (a display point on its first changed match) and how much it grows. */
export interface ChangedLine { page: string; at: [number, number]; growth: number }

interface Instance { page: number; unit: Unit; found: PlannedMatch[]; bytes: Uint8Array | null }
const sameBytes = (a: Uint8Array | null, b: Uint8Array | null) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
/** One source's share of a rewrite: its pdf-lib document and the new content of its pages and forms. */
interface SrcWork { src: number; lib: PDFDocument; pageBytes: Map<number, Uint8Array>; edited: Map<string, Uint8Array>; toPoint: Instance[] }
/** Every match in scope and what rewrite mode does with it; with a replacement, also the edits ready to write. */
export interface RewritePlan {
  query: string; replacement: string | null; o: FindOptions;
  matches: PlannedMatch[];
  /** matches inside text objects the user added (replaced in place, counted, not boxed) */ inObjs: number;
  srcs: SrcWork[];
}

const centreIn = (b: Rect, r: Rect, pad = 0) => {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  return cx >= r.x - pad && cx <= r.x + r.w + pad && cy >= r.y - pad && cy <= r.y + r.h + pad;
};

/** The planning pass: what rewriteAll does up to writing the file. Page analysis, lines, every skip rule, the form
 *  instance rule, the floor of what the cover-mode finder sees, and the text objects. The find panel counts and
 *  highlights from it in rewrite mode (replacement null), and rewriteAll edits from it, so the two cannot differ. */
async function plan(query: string, o: FindOptions, replacement: string | null): Promise<RewritePlan> {
  const re = buildRegex(query, o);
  const doc = getState().doc;
  const scope = doc.pages.filter((p) => !o.page || p.id === o.page);
  const out: RewritePlan = { query, replacement, o, matches: [], inObjs: 0, srcs: [] };

  // What the cover-mode finder sees per page: a floor for honest skip counts, and where a page that cannot be
  // analysed has its matches.
  let cover: Hit[] | null = null;
  try { cover = (await findMatches(query, { ...o, mode: 'cover' })).hits; } catch { cover = null; }

  const bySrc = new Map<number, Map<number, PageRec>>(); // src -> page index -> first PageRec showing it
  for (const rec of scope) {
    const m = bySrc.get(rec.src) ?? new Map<number, PageRec>();
    if (!m.has(rec.index)) m.set(rec.index, rec);
    bySrc.set(rec.src, m);
  }

  for (const [src, pages] of bySrc) {
    const lib = await PDFDocument.load(sources[src].bytes, { updateMetadata: false });
    const fonts = replacement === null ? null : await scanFonts(src);
    const work: SrcWork = { src, lib, pageBytes: new Map(), edited: new Map(), toPoint: [] };
    out.srcs.push(work);
    const perPage = new Map<number, PlannedMatch[]>();
    const failed = new Set<number>();
    const instances = new Map<string, Instance[]>(); // form ref tag -> its paintings on pages in scope

    for (const index of [...pages.keys()].sort((a, b) => a - b)) {
      const rec = pages.get(index)!;
      const list: PlannedMatch[] = [];
      perPage.set(index, list);
      try {
        const M = pageMatrix(await getPage(rec), rec, 1);
        const patches = doc.objs.filter((ob) => ob.page === rec.id && ob.type === 'whiteout');
        const toDisplay = (c: [number, number][]): Rect | null => {
          if (!c.length) return null;
          const q = c.map(([x, y]) => apply(M, x, y)), xs = q.map((v) => v[0]), ys = q.map((v) => v[1]);
          const x = Math.min(...xs), y = Math.min(...ys);
          return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
        };
        const pt = await analyzePage(lib, src, index);
        let ownBytes: Uint8Array | null = null;
        const paintings: [string, Instance][] = [];
        pt.units.forEach((u, ui) => {
          if (!u.ok) {
            if (!u.inherited) {
              const n = countLoose(pjShowsDeep(u.pj), re);
              const kind: SkipKind = u.vertical ? 'vertical' : u.parent ? 'form' : 'page';
              for (let i = 0; i < n; i++) list.push({ page: rec.id, kind, box: null, counted: true });
              if (replacement !== null) console.warn(`[rewrite] ${u.parent ? `form /${u.names.join('/')}` : 'content'} of page ${index + 1} of ${sources[src].name} not edited: ${u.reason}`);
            }
            return;
          }
          const ps = planStream(u.shows, fonts, re, replacement);
          const found = ps.found.map((f): PlannedMatch => {
            const box = toDisplay(f.corners);
            const counted = !(box && patches.some((p) => centreIn(box, p)));
            return {
              page: rec.id, kind: f.kind, box, counted, missing: f.missing,
              ...(f.kind === 'replace' ? { line: `${src}:${index}:${ui}:${f.line}`, growth: f.edit?.delta ?? 0 } : null),
            };
          });
          const bytes = replacement === null ? null : applyStream(u.shows, u.content, ps.geo, ps.lines, ps.found);
          if (!u.parent) { list.push(...found); ownBytes = bytes; return; }
          let direct = false;
          for (let a: Unit | null = u; a && a.parent; a = a.parent) if (!a.form) direct = true;
          if (direct) { // a form stored inline in a dictionary: no ref to repoint
            for (const f of found) { f.kind = 'direct'; delete f.line; delete f.growth; }
            list.push(...found);
            return;
          }
          paintings.push([u.form!.tag, { page: index, unit: u, found, bytes }]);
        });
        // the page is taken in only once it was analysed without an error
        if (ownBytes) work.pageBytes.set(index, ownBytes);
        for (const [key, x] of paintings) instances.set(key, [...(instances.get(key) ?? []), x]);
      } catch (e) {
        // Fails closed: the page is left as it is and its matches (as the cover-mode finder sees them) are reported
        // as not located, never dropped.
        failed.add(index);
        list.length = 0;
        console.warn(`[rewrite] page ${index + 1} of ${sources[src].name} could not be analysed: ${e instanceof Error ? e.message : e}`);
      }
    }

    // A form must come out the same in every place it is painted (it is one stream); otherwise leave it alone.
    for (const [key, list] of instances) {
      const same = list.every((x) => sameBytes(x.bytes, list[0].bytes));
      for (const x of list) {
        if (!same) for (const f of x.found) { f.kind = 'formvar'; delete f.line; delete f.growth; }
        perPage.get(x.page)!.push(...x.found);
      }
      if (same && list[0].bytes) { work.edited.set(key, list[0].bytes); work.toPoint.push(...list); }
    }

    for (const [index, rec] of [...pages].sort((a, b) => a[0] - b[0])) {
      const list = perPage.get(index)!;
      const seen = cover?.filter((h) => h.page === rec.id) ?? [];
      if (failed.has(index)) {
        for (const h of seen) list.push({ page: rec.id, kind: 'lost', box: { x: h.x, y: h.y, w: h.w, h: h.h }, counted: true });
      } else {
        const counted = list.filter((m) => m.counted).length;
        for (let i = counted; i < seen.length; i++) list.push({ page: rec.id, kind: 'lost', box: null, counted: true });
        // Matches this pass counts but could not place (text it cannot edit, the floor above): the boxes the
        // cover-mode finder has on the page that no placed match already shows, in order.
        const placed = list.filter((m) => m.counted && m.box).map((m) => m.box!);
        const pool = seen.filter((h) => !placed.some((b) => centreIn(h, b, 1)));
        for (const m of list) if (m.counted && !m.box && pool.length) { const h = pool.shift()!; m.box = { x: h.x, y: h.y, w: h.w, h: h.h }; }
      }
      out.matches.push(...list);
    }
  }

  for (const ob of doc.objs) if (ob.type === 'text' && (!o.page || ob.page === o.page) && ob.text) out.inObjs += [...ob.text.matchAll(re)].length;
  return out;
}

/** Every match of `query` in scope as rewrite mode sees it, and the find panel's view of it: the count (matches in
 *  the page content that are shown, plus those in text objects) and the boxes to highlight, in page order. */
export async function planRewrite(query: string, o: FindOptions = {}): Promise<{ count: number; hits: Hit[]; matches: PlannedMatch[] }> {
  if (!query) return { count: 0, hits: [], matches: [] };
  const p = await plan(query, o, null);
  const shown = p.matches.filter((m) => m.counted);
  return { count: shown.length + p.inObjs, hits: shown.flatMap((m) => (m.box ? [{ page: m.page, ...m.box }] : [])), matches: p.matches };
}

/** The planning pass with the replacement: what rewriteAll will do, nothing written yet. */
export function prepareRewrite(query: string, replacement: string, o: FindOptions = {}): Promise<RewritePlan> {
  return plan(query, o, replacement);
}

/** The lines a prepared rewrite changes (shown text only), each with how much longer it gets. */
export function changedLines(p: RewritePlan): ChangedLine[] {
  const byLine = new Map<string, ChangedLine>();
  for (const m of p.matches) {
    if (m.kind !== 'replace' || !m.counted || !m.line || !m.box) continue;
    const l = byLine.get(m.line);
    if (l) l.growth += m.growth ?? 0;
    else byLine.set(m.line, { page: m.page, at: [m.box.x + m.box.w / 2, m.box.y + m.box.h / 2], growth: m.growth ?? 0 });
  }
  return [...byLine.values()];
}

/** Replace every match by editing page content. One undo step.
 *
 *  Form XObjects are edited copy-on-write: each edited form gets ONE new stream object, shared by every page
 *  in scope that paints it; those pages get private copies of their /Resources and /XObject dictionaries
 *  pointing at the copy (and enclosing forms are copied the same way). Pages outside the scope keep the
 *  original objects, so nothing changes outside the requested scope. Counts are per visible occurrence:
 *  a form painted on 40 pages in scope with one match counts 40 — the same way findMatches counts. Matches under
 *  the patch of an earlier edit are rewritten too (the old words leave the file) but not counted: the find panel
 *  never shows them. */
export async function rewriteAll(query: string, replacement: string, o: FindOptions = {}): Promise<ReplaceResult> {
  if (!query) return { replaced: 0, skipped: 0 };
  return applyRewrite(await prepareRewrite(query, replacement, o));
}

/** Write a prepared rewrite into the document (one undo step) and report it. */
export async function applyRewrite(p: RewritePlan): Promise<ReplaceResult> {
  const replacement = p.replacement ?? '';
  const re = buildRegex(p.query, p.o);
  const doc = getState().doc;
  const total = newTally();
  for (const m of p.matches) {
    if (!m.counted) continue;
    if (m.kind === 'replace') total.replaced++;
    else total.skip[m.kind]++;
    if (m.kind === 'glyph') m.missing?.forEach((c) => total.missing.add(c));
  }

  const newSrc = new Map<number, number>();
  for (const { src, lib, pageBytes, edited, toPoint } of p.srcs) {
    const ctx = lib.context;
    for (const [index, bytes] of pageBytes) lib.getPage(index).node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(bytes)));
    const copies = new Map<string, { ref: PDFRef; stream: PDFRawStream; xo?: PDFDict }>();
    const pageXO = new Map<number, PDFDict>();
    const cloneXO = (res: PDFDict | undefined): { res: PDFDict; xo: PDFDict } => {
      const r = res ? res.clone(ctx) : ctx.obj({});
      const x0 = r.lookup(PDFName.of('XObject'));
      const xo = x0 instanceof PDFDict ? x0.clone(ctx) : ctx.obj({});
      r.set(PDFName.of('XObject'), xo);
      return { res: r, xo };
    };
    const copyOf = (u: Unit) => {
      const key = u.form!.tag;
      let c = copies.get(key);
      if (c) return c;
      const orig = u.stream!;
      const bytes = edited.get(key);
      let stream: PDFRawStream;
      if (bytes) {
        stream = ctx.flateStream(bytes);
        for (const [k, v] of orig.dict.entries()) if (!['/Filter', '/DecodeParms', '/Length', '/DL'].includes(k.asString())) stream.dict.set(k, v);
      } else stream = PDFRawStream.of(orig.dict.clone(ctx), orig instanceof PDFRawStream ? orig.contents : orig.getContents());
      c = { ref: ctx.register(stream), stream };
      copies.set(key, c);
      return c;
    };
    /** Writable /XObject dictionary of `owner`'s resources, private to this page (and to the pages in scope). */
    const xobjectsOf = (owner: Unit, page: number): PDFDict => {
      if (!owner.parent) {
        let xo = pageXO.get(page);
        if (!xo) {
          const node = lib.getPage(page).node;
          const c = cloneXO(node.Resources());
          node.set(PDFName.of('Resources'), c.res);
          xo = c.xo;
          pageXO.set(page, xo);
        }
        return xo;
      }
      const c = copyOf(owner);
      if (!c.xo) {
        const r = c.stream.dict.lookup(PDFName.of('Resources'));
        const cl = cloneXO(r instanceof PDFDict ? r : undefined);
        c.stream.dict.set(PDFName.of('Resources'), cl.res);
        c.xo = cl.xo;
      }
      point(owner, page);
      return c.xo;
    };
    /** Make this painting of `u` on `page` use the copy of its form. */
    const point = (u: Unit, page: number) => {
      const c = copyOf(u);
      xobjectsOf(ownerOf(u.parent!), page).set(PDFName.of(u.names[u.names.length - 1]), c.ref);
    };
    for (const x of toPoint) point(x.unit, x.page);

    if (pageBytes.size || toPoint.length) {
      dropUnreachable(lib); // the replaced content streams must not stay in the file as leftovers
      const out = await lib.save({ updateFieldAppearances: false });
      newSrc.set(src, await addSource(out, sources[src].name, undefined, sources[src].encrypted));
    }
  }

  // Text objects the user added are plain strings: replace in place (as cover mode does).
  let objHits = 0;
  const nextObjs = doc.objs.map((ob) => {
    if (ob.type !== 'text' || (p.o.page && ob.page !== p.o.page) || !ob.text) return ob;
    const n = [...ob.text.matchAll(re)].length;
    if (!n) return ob;
    objHits += n;
    return { ...ob, text: ob.text.replace(re, () => replacement) };
  });
  total.replaced += objHits;

  if (newSrc.size || objHits) {
    checkpoint();
    setDoc((d) => {
      const forms = { ...d.forms };
      for (const [k, v] of Object.entries(d.forms)) {
        const i = k.indexOf(':');
        const to = newSrc.get(Number(k.slice(0, i)));
        if (to !== undefined) forms[`${to}:${k.slice(i + 1)}`] = v;
      }
      let annots = d.annots; // source annotation marks follow (object numbers survive the save)
      for (const [from, to] of newSrc) annots = moveAnnotKeys(annots, from, to);
      return {
        ...d, forms, annots, objs: objHits ? nextObjs : d.objs,
        pages: d.pages.map((p) => (newSrc.has(p.src) ? { ...p, src: newSrc.get(p.src)! } : p)),
      };
    });
    setUI({ hits: [], hit: 0, sel: null, editing: null });
  }
  const skipped = KINDS.reduce((a, k) => a + total.skip[k], 0);
  return { replaced: total.replaced, skipped, reason: reasonOf(total) };
}

// Byte-level font surgery for redaction (redact.ts `cleanFonts`): after text is removed, a subset font may still
// hold the outlines of letters only the removed text used. These helpers empty the outlines of chosen glyphs while
// keeping every glyph id, so nothing else in the document changes:
//  - TrueType (FontFile2, or any sfnt with glyf/loca): the glyf entries of the glyphs not kept become empty (loca
//    rewritten, long format); composite glyphs keep their components. With `dropNames`, the font's own cmap becomes
//    an empty one and the post table loses its glyph names (both name letters; a CID font does not use them).
//  - CFF (FontFile3 /CIDFontType0C, or the CFF table of an OpenType font): CID-keyed fonts only (a name-keyed CFF
//    has a charset of glyph names, which give the letters away anyway). Each charstring not kept is overwritten in
//    place, same length, by moves that draw nothing and endchar, so no offset in the font changes. Subroutines are
//    left as they are (they can hold parts of outlines).
//  - ToUnicode CMaps: rewritten without chosen codes.
// Every function returns null when the input is not what it expects; the caller then leaves the font alone.

const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const i16 = (b: Uint8Array, o: number) => { const v = u16(b, o); return v & 0x8000 ? v - 0x10000 : v; };
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const put16 = (b: Uint8Array, o: number, v: number) => { b[o] = (v >> 8) & 255; b[o + 1] = v & 255; };
const put32 = (b: Uint8Array, o: number, v: number) => { b[o] = (v >>> 24) & 255; b[o + 1] = (v >> 16) & 255; b[o + 2] = (v >> 8) & 255; b[o + 3] = v & 255; };

// ---- sfnt container -------------------------------------------------------------------------------------------
interface Sfnt { version: number; tables: Map<string, Uint8Array>; order: string[] }
export function readSfnt(b: Uint8Array): Sfnt | null {
  if (b.length < 12) return null;
  const version = u32(b, 0);
  if (version !== 0x00010000 && version !== 0x74727565 /* true */ && version !== 0x4f54544f /* OTTO */) return null;
  const n = u16(b, 4);
  if (12 + n * 16 > b.length) return null;
  const tables = new Map<string, Uint8Array>(), order: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = 12 + i * 16;
    const tag = String.fromCharCode(b[r], b[r + 1], b[r + 2], b[r + 3]);
    const off = u32(b, r + 8), len = u32(b, r + 12);
    if (off + len > b.length) return null;
    tables.set(tag, b.subarray(off, off + len));
    order.push(tag);
  }
  return { version, tables, order };
}
const checksum = (b: Uint8Array) => {
  let s = 0;
  for (let i = 0; i < b.length; i += 4) s = (s + (((b[i] << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0)) >>> 0;
  return s;
};
export function writeSfnt(f: Sfnt): Uint8Array {
  const tags = [...f.order].sort(); // table records must be sorted by tag
  const n = tags.length;
  let size = 12 + n * 16;
  const offs: number[] = [];
  for (const t of tags) { offs.push(size); size += (f.tables.get(t)!.length + 3) & ~3; }
  const out = new Uint8Array(size);
  put32(out, 0, f.version);
  put16(out, 4, n);
  let p2 = 1, e = 0;
  while (p2 * 2 <= n) { p2 *= 2; e++; }
  put16(out, 6, p2 * 16); put16(out, 8, e); put16(out, 10, n * 16 - p2 * 16);
  let headAt = -1;
  tags.forEach((t, i) => {
    let data = f.tables.get(t)!;
    if (t === 'head' && data.length >= 12) { data = data.slice(); put32(data, 8, 0); headAt = offs[i]; }
    const r = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[r + k] = t.charCodeAt(k);
    put32(out, r + 4, checksum(data)); put32(out, r + 8, offs[i]); put32(out, r + 12, data.length);
    out.set(data, offs[i]);
  });
  if (headAt >= 0) put32(out, headAt + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}

// ---- TrueType ---------------------------------------------------------------------------------------------------
interface Glyf { num: number; glyph: (g: number) => Uint8Array }
function readGlyf(f: Sfnt): Glyf | null {
  const head = f.tables.get('head'), maxp = f.tables.get('maxp'), loca = f.tables.get('loca'), glyf = f.tables.get('glyf');
  if (!head || !maxp || !loca || !glyf || head.length < 54 || maxp.length < 6) return null;
  const long = i16(head, 50) === 1, num = u16(maxp, 4);
  if (loca.length < (num + 1) * (long ? 4 : 2)) return null;
  const at = (g: number) => (long ? u32(loca, g * 4) : u16(loca, g * 2) * 2);
  for (let g = 0; g < num; g++) if (at(g) > at(g + 1) || at(g + 1) > glyf.length) return null;
  return { num, glyph: (g) => glyf.subarray(at(g), at(g + 1)) };
}
/** Component glyph ids of a composite glyph (null: malformed). */
function components(d: Uint8Array): number[] | null {
  if (d.length < 10 || i16(d, 0) >= 0) return [];
  const out: number[] = [];
  let p = 10;
  for (let guard = 0; guard < 1000; guard++) {
    if (p + 4 > d.length) return null;
    const flags = u16(d, p);
    out.push(u16(d, p + 2));
    p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
    if (!(flags & 0x20)) return out;
  }
  return null;
}
/** Glyph ids to keep: `keep`, glyph 0, and every component of those (transitively). Null: malformed. */
export function trueTypeClosure(bytes: Uint8Array, keep: Set<number>): { keep: Set<number>; num: number } | null {
  const f = readSfnt(bytes);
  const g = f && readGlyf(f);
  if (!g) return null;
  const out = new Set<number>([0]);
  const todo = [...keep, 0].filter((x) => x < g.num);
  while (todo.length) {
    const x = todo.pop()!;
    out.add(x);
    const c = components(g.glyph(x));
    if (!c) return null;
    for (const k of c) if (k < g.num && !out.has(k)) { out.add(k); todo.push(k); }
  }
  return { keep: out, num: g.num };
}
const EMPTY_CMAP = Uint8Array.from([0, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 12, // version, 1 subtable: (3,1) at 12
  0, 4, 0, 24, 0, 0, 0, 2, 0, 2, 0, 0, 0, 0, // format 4, length 24, language, segX2, searchRange, entrySelector, rangeShift
  0xff, 0xff, 0, 0, 0xff, 0xff, 0, 1, 0, 0]); // endCode, pad, startCode, idDelta, idRangeOffset
/** post table without glyph names (format 3), the other fields kept. */
const post3 = (p: Uint8Array) => { const o = new Uint8Array(32); o.set(p.subarray(0, Math.min(32, p.length))); put32(o, 0, 0x00030000); return o; };

/** A TrueType font with the outlines of every glyph not in `keep` emptied (ids, metrics and hinting programs kept). */
export function emptyTrueType(bytes: Uint8Array, keep: Set<number>, dropNames: boolean): Uint8Array | null {
  const f = readSfnt(bytes);
  const g = f && readGlyf(f);
  if (!f || !g) return null;
  const parts: Uint8Array[] = [];
  const loca = new Uint8Array((g.num + 1) * 4);
  let at = 0;
  for (let i = 0; i < g.num; i++) {
    put32(loca, i * 4, at);
    if (!keep.has(i)) continue;
    const d = g.glyph(i);
    parts.push(d);
    at += d.length;
    if (at % 4) { parts.push(new Uint8Array(4 - (at % 4))); at += 4 - (at % 4); }
  }
  put32(loca, g.num * 4, at);
  const glyf = new Uint8Array(at);
  let o = 0;
  for (const p of parts) { glyf.set(p, o); o += p.length; }
  const head = f.tables.get('head')!.slice();
  put16(head, 50, 1);
  f.tables.set('glyf', glyf); f.tables.set('loca', loca); f.tables.set('head', head);
  if (dropNames) {
    if (f.tables.has('cmap')) f.tables.set('cmap', EMPTY_CMAP);
    const post = f.tables.get('post');
    if (post && post.length >= 32) f.tables.set('post', post3(post));
  }
  return writeSfnt(f);
}

// ---- CFF ----------------------------------------------------------------------------------------------------------
interface Index { count: number; start: number; end: number; off: (i: number) => number }
function readIndex(b: Uint8Array, p: number): Index | null {
  if (p + 2 > b.length) return null;
  const count = u16(b, p);
  if (!count) return { count, start: p, end: p + 2, off: () => p + 2 };
  const os = b[p + 2];
  if (os < 1 || os > 4) return null;
  const base = p + 3 + (count + 1) * os - 1;
  const rd = (i: number) => { let v = 0; for (let k = 0; k < os; k++) v = v * 256 + b[p + 3 + i * os + k]; return v; };
  const end = base + rd(count);
  if (end > b.length || rd(0) !== 1) return null;
  for (let i = 0; i < count; i++) if (rd(i) > rd(i + 1)) return null;
  return { count, start: p, end, off: (i) => base + rd(i) };
}
/** Operators of a DICT (key: op, 12 x as 1200 + x) with their operands. */
function readDict(b: Uint8Array, s: number, e: number): Map<number, number[]> | null {
  const out = new Map<number, number[]>();
  let ops: number[] = [];
  let p = s;
  while (p < e) {
    const c = b[p];
    if (c <= 21) { const op = c === 12 ? 1200 + b[p + 1] : c; p += c === 12 ? 2 : 1; out.set(op, ops); ops = []; }
    else if (c === 28) { ops.push(i16(b, p + 1)); p += 3; }
    else if (c === 29) { ops.push(u32(b, p + 1) | 0); p += 5; }
    else if (c === 30) { p++; while (p < e && (b[p] & 0x0f) !== 0x0f && (b[p] >> 4) !== 0x0f) p++; p++; ops.push(0); } // reals: value unused
    else if (c >= 32 && c <= 246) { ops.push(c - 139); p++; }
    else if (c >= 247 && c <= 250) { ops.push((c - 247) * 256 + b[p + 1] + 108); p += 2; }
    else if (c >= 251 && c <= 254) { ops.push(-(c - 251) * 256 - b[p + 1] - 108); p += 2; }
    else return null;
  }
  return out;
}
interface Cff { cid: boolean; charStrings: Index; gidOfCid: Map<number, number> }
function readCff(b: Uint8Array): Cff | null {
  if (b.length < 4 || b[0] !== 1) return null;
  const names = readIndex(b, b[2]);
  const top = names && readIndex(b, names.end);
  if (!top || top.count !== 1) return null;
  const d = readDict(b, top.off(0), top.off(1));
  const cs = d?.get(17)?.[0];
  if (!d || cs === undefined) return null;
  const charStrings = readIndex(b, cs);
  if (!charStrings) return null;
  const cid = d.has(1230); // ROS
  const n = charStrings.count;
  const gidOfCid = new Map<number, number>([[0, 0]]);
  const at = d.get(15)?.[0] ?? 0;
  if (cid && at > 2) { // charset: glyph id -> CID
    const fmt = b[at];
    let p = at + 1, gid = 1;
    if (fmt === 0) { for (; gid < n; gid++, p += 2) gidOfCid.set(u16(b, p), gid); }
    else if (fmt === 1 || fmt === 2) {
      while (gid < n) {
        if (p + (fmt === 1 ? 3 : 4) > b.length) return null;
        const first = u16(b, p), left = fmt === 1 ? b[p + 2] : u16(b, p + 2);
        p += fmt === 1 ? 3 : 4;
        for (let k = 0; k <= left && gid < n; k++) gidOfCid.set(first + k, gid++);
      }
    } else return null;
  } else if (cid) return null; // a CID font has a charset
  return { cid, charStrings, gidOfCid };
}
/** Glyph id of every CID of a CID-keyed CFF font (null: not one). */
export function cffGlyphs(bytes: Uint8Array): { gidOfCid: Map<number, number>; num: number } | null {
  const c = readCff(bytes);
  return c && c.cid ? { gidOfCid: c.gidOfCid, num: c.charStrings.count } : null;
}
/** Type 2 charstring of exactly `len` bytes that draws nothing. */
function blankCharstring(len: number): number[] {
  if (len === 1) return [14];
  if (len === 2) return [139, 14];                        // (width) endchar
  const out = len % 2 ? [] : [139, 139, 22];               // (width) 0 hmoveto
  while (out.length < len - 1) out.push(139, 22);          // 0 hmoveto
  out.push(14);                                            // endchar
  return out;
}
/** A CID-keyed CFF font with the charstrings of the glyphs not in `keep` blanked in place. */
export function emptyCff(bytes: Uint8Array, keep: Set<number>): Uint8Array | null {
  const c = readCff(bytes);
  if (!c || !c.cid) return null;
  const out = bytes.slice();
  for (let g = 1; g < c.charStrings.count; g++) {
    if (keep.has(g)) continue;
    const s = c.charStrings.off(g), e = c.charStrings.off(g + 1);
    if (e > s) out.set(blankCharstring(e - s), s);
  }
  return out;
}
/** The same for the CFF table of an OpenType font (and optionally its cmap / post names, see emptyTrueType). */
export function emptyOpenTypeCff(bytes: Uint8Array, keep: Set<number>, dropNames: boolean): Uint8Array | null {
  const f = readSfnt(bytes);
  const cff = f?.tables.get('CFF ');
  const n = cff && emptyCff(cff, keep);
  if (!f || !n) return null;
  f.tables.set('CFF ', n);
  if (dropNames) {
    if (f.tables.has('cmap')) f.tables.set('cmap', EMPTY_CMAP);
    const post = f.tables.get('post');
    if (post && post.length >= 32) f.tables.set('post', post3(post));
  }
  return writeSfnt(f);
}
export const openTypeCff = (bytes: Uint8Array): Uint8Array | null => readSfnt(bytes)?.tables.get('CFF ') ?? null;
/** Charstring bytes of glyph `g` (tests and the check after blanking). */
export function cffCharstring(bytes: Uint8Array, g: number): Uint8Array | null {
  const c = readCff(bytes);
  return c && g < c.charStrings.count ? bytes.subarray(c.charStrings.off(g), c.charStrings.off(g + 1)) : null;
}

// ---- ToUnicode ------------------------------------------------------------------------------------------------------
const hexOf = (v: number, bytes: number) => v.toString(16).padStart(bytes * 2, '0');
const td = new TextDecoder('latin1');
/** A ToUnicode CMap without the codes `drop` says. Null: not understood (usecmap, huge ranges, ...). */
export function rewriteToUnicode(cmap: Uint8Array, drop: (code: number) => boolean): Uint8Array | null {
  const t = td.decode(cmap);
  if (/\busecmap\b/.test(t)) return null;
  const cs = t.match(/\d+\s+begincodespacerange[\s\S]*?endcodespacerange/);
  if (!cs) return null;
  const map = new Map<number, { len: number; dst: string }>();
  const hexes = (s: string) => [...s.matchAll(/<([0-9a-fA-F\s]*)>|\[|\]/g)].map((m) => (m[0] === '[' || m[0] === ']' ? m[0] : m[1].replace(/\s+/g, '')));
  for (const m of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    const h = hexes(m[1]);
    for (let i = 0; i + 1 < h.length; i += 2) map.set(parseInt(h[i] || '0', 16), { len: h[i].length / 2, dst: h[i + 1] });
  }
  for (const m of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const h = hexes(m[1]);
    for (let i = 0; i + 2 < h.length;) {
      const lo = parseInt(h[i], 16), hi = parseInt(h[i + 1], 16), len = h[i].length / 2;
      if (!(hi >= lo) || hi - lo > 0xffff) return null;
      if (h[i + 2] === '[') {
        let k = i + 3;
        for (let c = lo; c <= hi && h[k] !== ']'; c++, k++) map.set(c, { len, dst: h[k] });
        while (k < h.length && h[k] !== ']') k++;
        i = k + 1;
      } else {
        const d = h[i + 2];
        if (!d || d.length < 2) return null;
        const cut = d.length >= 4 ? d.length - 4 : 0, head = d.slice(0, cut), tail = parseInt(d.slice(cut), 16);
        for (let c = lo; c <= hi; c++) map.set(c, { len, dst: head + hexOf(tail + c - lo, (d.length - cut) / 2) });
        i += 3;
      }
    }
  }
  if (map.size > 70000) return null;
  const kept = [...map].filter(([c]) => !drop(c)).sort((a, b) => a[0] - b[0]);
  const chunks: string[] = [];
  for (let i = 0; i < kept.length; i += 100) {
    const part = kept.slice(i, i + 100);
    chunks.push(`${part.length} beginbfchar\n${part.map(([c, v]) => `<${hexOf(c, v.len)}> <${v.dst}>`).join('\n')}\nendbfchar`);
  }
  const text = ['/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def', '/CMapName /Adobe-Identity-UCS def', '/CMapType 2 def',
    cs[0], ...chunks, 'endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end', ''].join('\n');
  return new TextEncoder().encode(text);
}

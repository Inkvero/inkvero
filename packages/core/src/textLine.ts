// The visible line of a column that a text item of a page belongs to: what a triple-click on the page's text
// selects (TextLayer.tsx). Pure, tested in Node (scripts/test-textline.mjs).

/** A gap on a line of at least this times the font size separates columns (narrower: a word space, even a wide
 *  justified one). Shared with replace.ts, which joins a line's pieces by the same rule. */
export const COLUMN_GAP = 1.2;

/** A text item in its own frame: along the baseline from s0 to s1, the baseline at p across it (PDF units),
 *  its font size and direction; `blank`: only white space (never joins a line: a wide one is a column break). */
export interface SpanBox { s0: number; s1: number; p: number; size: number; angle: number; blank: boolean }

/** The frame of a pdf.js text item (as replace.ts's pageText reads it). */
export function spanBox(item: { str: string; transform: number[]; width: number; height: number }): SpanBox {
  const t = item.transform;
  const angle = Math.atan2(t[1], t[0]), cos = Math.cos(angle), sin = Math.sin(angle);
  const s0 = t[4] * cos + t[5] * sin;
  return { s0, s1: s0 + item.width, p: -t[4] * sin + t[5] * cos, size: item.height || Math.hypot(t[2], t[3]), angle, blank: !item.str.trim() };
}

/** Indices (first and last, in item order) of the items on the visible line of item `hit`: the items on its
 *  baseline (within half a size, same direction) chained to it along the baseline by gaps under COLUMN_GAP x size,
 *  so the next column on the same baseline is left out. White-space items in between fall inside the range. */
export function lineRange(boxes: readonly SpanBox[], hit: number): [number, number] {
  const h = boxes[hit];
  if (!h || h.blank) return [hit, hit];
  const on = boxes.map((b, i) => ({ b, i }))
    .filter(({ b }) => !b.blank && Math.abs(b.angle - h.angle) < 0.01 && Math.abs(b.p - h.p) < 0.5 * Math.max(b.size, h.size))
    .sort((x, y) => x.b.s0 - y.b.s0 || x.i - y.i);
  const at = on.findIndex((x) => x.i === hit);
  const gap = COLUMN_GAP * h.size;
  let a = at, b = at;
  // an item before it joins when it ends within a gap of where the chain starts (one that does not, but lies under a
  // longer item that does, falls inside the range anyway)
  let start = on[at].b.s0;
  for (let j = at - 1; j >= 0; j--) if (start - on[j].b.s1 < gap) { a = j; start = Math.min(start, on[j].b.s0); }
  // reach: how far the chain extends so far (a long item may cover shorter ones after it)
  let reach = -Infinity;
  for (let j = a; j <= at; j++) reach = Math.max(reach, on[j].b.s1);
  while (b + 1 < on.length && on[b + 1].b.s0 - reach < gap) { b++; reach = Math.max(reach, on[b].b.s1); }
  let lo = Infinity, hi = -Infinity;
  for (let j = a; j <= b; j++) { lo = Math.min(lo, on[j].i); hi = Math.max(hi, on[j].i); }
  return [lo, hi];
}

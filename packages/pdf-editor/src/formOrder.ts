// Reading order of form fields on a page: the order Tab moves through them, in the saved file (export.ts via
// formExport.ts orders the widgets in /Annots) and in the editor (formTab.ts). Pure: no pdf.js, no DOM.

/** A field widget in the page's visible display space (y down). `group`: widgets sharing a non-empty group (the
 *  buttons of one radio group) stay together, at the place of the first of them. */
export interface OrderItem { x: number; y: number; w: number; h: number; group?: string }

/** Indices of `items` in reading order: rows top to bottom, left to right within a row. Two widgets are in the
 *  same row when their vertical centres are within half the smaller height (compared with the first widget of the
 *  row, so a row does not drift down a slanted column). Ties keep the input order. */
export function readingOrder(items: readonly OrderItem[]): number[] {
  const cy = (i: number) => items[i].y + items[i].h / 2;
  const byY = items.map((_, i) => i).sort((a, b) => cy(a) - cy(b) || items[a].x - items[b].x || a - b);
  const rows: number[][] = [];
  for (const i of byY) {
    const row = rows[rows.length - 1];
    const head = row?.[0];
    if (row && Math.abs(cy(i) - cy(head!)) <= Math.min(items[i].h, items[head!].h) / 2) row.push(i);
    else rows.push([i]);
  }
  const flat = rows.flatMap((r) => r.sort((a, b) => items[a].x - items[b].x || a - b));
  // radio groups: all members where the first one is
  const out: number[] = [], done = new Set<string>();
  for (const i of flat) {
    const g = items[i].group;
    if (!g) { out.push(i); continue; }
    if (done.has(g)) continue;
    done.add(g);
    for (const j of flat) if (items[j].group === g) out.push(j);
  }
  return out;
}

// "Insert here": an insertion mark (ObjType 'caret') with a note text, saved as a PDF /Caret annotation.
// The shape is shared by the editor (ObjView) and the export (caretAnnot, called from export.ts drawObj).
import {
  PDFDocument, PDFHexString, PDFPage, appendBezierCurve, closePath, concatTransformationMatrix, fill, lineTo, moveTo,
  rgb, setFillingColor,
} from 'pdf-lib';
import { apply } from './geom';
import type { Mat } from './geom';
import type { Obj, Rect } from './types';

/** Size of a new caret mark, in points. */
export const CARET_W = 14, CARET_H = 12;

/** The box of a caret placed by a click at (x, y): its tip at the click. */
export const caretBox = (x: number, y: number): Rect => ({ x: x - CARET_W / 2, y, w: CARET_W, h: CARET_H });

/** The caret outline in a unit box (y down): tip at the top centre, sides curving in, flat base. Each segment is
 *  a quadratic curve [control, end]; start at the bottom left. */
const START: [number, number] = [0, 1];
const SEGS: [[number, number], [number, number]][] = [[[0.4, 0.6], [0.5, 0]], [[0.6, 0.6], [1, 1]]];

/** SVG path of the caret in a w x h box. */
export function caretPath(w: number, h: number): string {
  const p = ([x, y]: [number, number]) => `${+(x * w).toFixed(3)} ${+(y * h).toFixed(3)}`;
  return `M${p(START)} ${SEGS.map(([c, e]) => `Q${p(c)} ${p(e)}`).join(' ')} Z`;
}

const rgbOf = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] as const;
};

/** Add the /Caret annotation of `o` to `page`. `inv` maps the page's display space to PDF user space (as for every
 *  object in export.ts), so the appearance is drawn in display terms and shows upright on a rotated page. */
export function caretAnnot(out: PDFDocument, page: PDFPage, o: Obj, inv: Mat) {
  const c = out.context;
  const xs: number[] = [], ys: number[] = [];
  for (const [x, y] of [[o.x, o.y], [o.x + o.w, o.y], [o.x, o.y + o.h], [o.x + o.w, o.y + o.h]]) {
    const [u, v] = apply(inv, x, y); xs.push(u); ys.push(v);
  }
  const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const [r, g, b] = rgbOf(o.color);
  const at = ([x, y]: [number, number]): [number, number] => [o.x + x * o.w, o.y + y * o.h];
  const ops = [concatTransformationMatrix(...inv), setFillingColor(rgb(r, g, b)), moveTo(...at(START))];
  let cur = START;
  for (const [ctl, end] of SEGS) { // quadratic -> cubic
    const c1: [number, number] = [cur[0] + (2 / 3) * (ctl[0] - cur[0]), cur[1] + (2 / 3) * (ctl[1] - cur[1])];
    const c2: [number, number] = [end[0] + (2 / 3) * (ctl[0] - end[0]), end[1] + (2 / 3) * (ctl[1] - end[1])];
    ops.push(appendBezierCurve(...at(c1), ...at(c2), ...at(end)));
    cur = end;
  }
  ops.push(lineTo(...at(START)), closePath(), fill());
  const ap = c.formXObject(ops, { BBox: c.obj(rect), Resources: c.obj({}) });
  const annot = c.obj({
    Type: 'Annot', Subtype: 'Caret', Rect: rect, RD: [0, 0, 0, 0], Sy: 'None',
    Contents: PDFHexString.fromText(o.text ?? ''), T: PDFHexString.fromText('Note'), Subj: PDFHexString.fromText('Insert text'),
    C: [r, g, b], F: 4, AP: { N: c.register(ap) },
  } as never);
  page.node.addAnnot(c.register(annot));
}

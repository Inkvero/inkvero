// 2D affine matrices in the PDF convention, shared by the viewer and the editor.
/** [a b c d e f]: x' = a*x + c*y + e, y' = b*x + d*y + f. */
export type Mat = [number, number, number, number, number, number];
/** m x n: apply m first, then n. */
export const mul = (m: ArrayLike<number>, n: ArrayLike<number>): Mat => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
export function invert([a, b, c, d, e, f]: Mat): Mat {
  const det = a * d - b * c || 1;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
export const apply = (m: ArrayLike<number>, x: number, y: number): [number, number] =>
  [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** Rotation by `deg` about (cx,cy), clockwise in a y-down space (display space). */
export function rotAbout(deg: number, cx: number, cy: number): Mat {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
}

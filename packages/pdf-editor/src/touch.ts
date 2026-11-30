// Touch-screen helpers that do not need the DOM: pinch maths, the tap / double-tap / long-press classifier, hit
// sizes by pointer type, the "keep a field above the on-screen keyboard" scroll, the signature pad's pen-over-palm
// rule, and a tiny store for the touch-only switches (Select several, Whole paragraph, the sidebar drawer).
// Tested in Node: scripts/test-touch.mjs. The DOM side is src/touchUI.ts.

export interface Pt { x: number; y: number }

// ---- timings and distances (CSS px, ms) -----------------------------------------------------------------------
/** A finger may wander this far and still tap (fingers are less steady than a mouse's 3 px). */
export const TAP_SLOP = 10;
/** Two taps this close in time (up of the first to down of the second) and place make a double tap. */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_SLOP = 24;
/** A press held still this long is a long press. */
export const LONG_PRESS_MS = 500;
/** Smallest hit area, in screen px, for a handle under a finger (Apple: 44 pt, Material: 48 dp; 40 keeps eight
 *  handles of a small object apart). */
export const TOUCH_HIT = 40;

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// ---- pinch -----------------------------------------------------------------------------------------------------
export interface PinchStart { a: Pt; b: Pt; zoom: number }
export interface PinchNow {
  /** the zoom the gesture asks for (clamped to [min, max]) */ zoom: number;
  /** zoom / start zoom: the CSS scale to show while the fingers move */ scale: number;
  /** pinch centre at the start and now (client px): the content under `from` follows the fingers to `to` */ from: Pt; to: Pt;
}

/** Where a two-finger pinch is: the zoom grows with the distance between the fingers; the centre pans. Fingers that
 *  started (almost) on one spot do not zoom (no division by ~0). */
export function pinchAt(start: PinchStart, a: Pt, b: Pt, min: number, max: number): PinchNow {
  const d0 = dist(start.a, start.b), d1 = dist(a, b);
  const raw = d0 < 8 ? start.zoom : start.zoom * (d1 / d0);
  const zoom = Math.min(max, Math.max(min, raw));
  return { zoom, scale: zoom / start.zoom, from: mid(start.a, start.b), to: mid(a, b) };
}

/** CSS `translate(x, y) scale(s)` (transform-origin 0 0) for an element whose untransformed top-left is at `origin`
 *  (client px) so that the point under `from` lands on `to` after scaling by `s`. */
export function pinchTransform(origin: Pt, from: Pt, to: Pt, s: number): Pt {
  return { x: to.x - origin.x - s * (from.x - origin.x), y: to.y - origin.y - s * (from.y - origin.y) };
}

// ---- taps --------------------------------------------------------------------------------------------------------
export interface Press { t: number; x: number; y: number }
export type PressKind = 'tap' | 'double' | 'long' | 'drag';
/** A tap remembered to make the next one a double tap (null: none). */
export interface Tap { t: number; x: number; y: number; target: string | null }

/** What a press was, from its down and up and the furthest it strayed from the down (`moved`, px). A double tap is
 *  a tap on the same target (or both on nothing) within DOUBLE_TAP_MS / DOUBLE_TAP_SLOP of the previous tap; it
 *  consumes that tap, so a third tap starts again (a triple tap is a double tap and a tap). Returns the tap to keep. */
export function classifyPress(prev: Tap | null, down: Press, up: Press, moved: number, target: string | null = null):
  { kind: PressKind; tap: Tap | null } {
  if (moved > TAP_SLOP) return { kind: 'drag', tap: null };
  if (up.t - down.t >= LONG_PRESS_MS) return { kind: 'long', tap: null };
  const tap: Tap = { t: up.t, x: down.x, y: down.y, target };
  if (prev && down.t - prev.t <= DOUBLE_TAP_MS && dist(prev, down) <= DOUBLE_TAP_SLOP && prev.target === target) {
    return { kind: 'double', tap: null };
  }
  return { kind: 'tap', tap };
}

// ---- hit sizes ---------------------------------------------------------------------------------------------------
/** Screen px a pointer needs around a thin target: a finger covers ~7-10 mm, a pen tip or a mouse a pixel or two. */
export function hitPx(pointerType: string | null | undefined): number {
  return pointerType === 'touch' ? TOUCH_HIT : pointerType === 'pen' ? 20 : 12;
}

/** Width (page points, the layer is scaled by `zoom`) of the invisible stroke that picks a line, arrow or freehand
 *  drawing: at least 12 pt or the stroke plus 4 pt either side (as before), and on a coarse pointer at least
 *  TOUCH_HIT screen px whatever the zoom. */
export function strokeHit(stroke: number, zoom: number, coarse: boolean): number {
  const base = Math.max(12, stroke + 8);
  return coarse ? Math.max(base, TOUCH_HIT / Math.max(zoom, 1e-3)) : base;
}

// ---- on-screen keyboard ------------------------------------------------------------------------------------------
/** How far to scroll (positive: down) so the box [top, bottom] sits inside the visible band [viewTop, viewBottom]
 *  with `margin` around it; a box taller than the band shows its top. 0 when it already fits. */
export function revealDelta(top: number, bottom: number, viewTop: number, viewBottom: number, margin = 16): number {
  const lo = viewTop + margin, hi = viewBottom - margin;
  if (hi <= lo) return 0;
  if (top < lo) return top - lo;
  if (bottom > hi) return Math.min(bottom - hi, top - lo);
  return 0;
}

// ---- signature pad -----------------------------------------------------------------------------------------------
/** Pen over palm on a drawing pad: what to do with a new pointer given the stroke in progress (its pointer type, or
 *  null) and whether a pen has been used on this pad. A pen always wins: it replaces a finger stroke in progress
 *  (most likely the palm landing first) and, once a pen was seen, fingers no longer draw. Otherwise one stroke at
 *  a time: further touches while one is active are ignored. */
export function padPointer(active: string | null, incoming: string, penSeen: boolean): 'start' | 'replace' | 'ignore' {
  if (incoming === 'pen') return active === null ? 'start' : active === 'pen' ? 'ignore' : 'replace';
  if (incoming === 'touch' && penSeen) return 'ignore';
  return active === null ? 'start' : 'ignore';
}

// ---- touch switches (a tiny external store, read by PageView / PropsBar / App) -------------------------------------
export interface TouchPrefs {
  /** "Select several": a tap adds an object to the selection or takes it out (Shift-click), a drag on empty page
   *  draws a selection rectangle instead of scrolling. */
  several: boolean;
  /** Edit text tool: a tap takes the whole paragraph (Alt-click). */
  paragraph: boolean;
  /** The left side (palette and thumbnails) on a narrow window: null = the default for the width. */
  side: boolean | null;
}
let prefs: TouchPrefs = { several: false, paragraph: false, side: null };
const subs = new Set<() => void>();
export const touchPrefs = () => prefs;
export function setTouchPrefs(patch: Partial<TouchPrefs>) {
  prefs = { ...prefs, ...patch };
  for (const f of subs) f();
}
export const subscribeTouchPrefs = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

// ---- pinch notices (touchUI.ts -> PageView: a pinch started, drop any drag in progress) -----------------------------
const pinchSubs = new Set<() => void>();
export const onPinchStart = (f: () => void) => { pinchSubs.add(f); return () => { pinchSubs.delete(f); }; };
export function pinchStarted() { for (const f of pinchSubs) f(); }

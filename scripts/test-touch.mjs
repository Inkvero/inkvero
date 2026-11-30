// Touch-screen helpers (packages/pdf-editor/src/touch.ts): pinch maths, tap / double-tap / long-press, hit sizes, keyboard reveal,
// the signature pad's pen-over-palm rule, the touch switches store. In Node:
//   node scripts/test-touch.mjs
const T = await import('../packages/pdf-editor/src/touch.ts');
const {
  pinchAt, pinchTransform, mid, classifyPress, hitPx, strokeHit, revealDelta, padPointer,
  TAP_SLOP, DOUBLE_TAP_MS, DOUBLE_TAP_SLOP, LONG_PRESS_MS, TOUCH_HIT,
  touchPrefs, setTouchPrefs, subscribeTouchPrefs, onPinchStart, pinchStarted,
} = T;

let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL', msg, extra); } };
const near = (a, b, msg, eps = 1e-9) => ok(Math.abs(a - b) <= eps, msg, `${a} != ${b}`);
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const P = (x, y) => ({ x, y });

// ---- pinch: zoom from the finger distance, clamped; centre from the midpoints
{
  const start = { a: P(100, 100), b: P(200, 100), zoom: 1 };
  let p = pinchAt(start, P(100, 100), P(200, 100), 0.25, 4);
  near(p.zoom, 1, 'fingers still: zoom unchanged'); near(p.scale, 1, 'fingers still: scale 1');
  eq(p.from, P(150, 100), 'start centre'); eq(p.to, P(150, 100), 'centre unchanged');
  p = pinchAt(start, P(50, 100), P(250, 100), 0.25, 4);
  near(p.zoom, 2, 'fingers twice as far apart: zoom x2'); near(p.scale, 2, 'scale 2');
  p = pinchAt({ ...start, zoom: 1.5 }, P(125, 100), P(175, 100), 0.25, 4);
  near(p.zoom, 0.75, 'half the distance from 1.5: 0.75'); near(p.scale, 0.5, 'scale 0.5');
  p = pinchAt(start, P(0, 100), P(1000, 100), 0.25, 4);
  near(p.zoom, 4, 'clamped to the maximum'); near(p.scale, 4, 'scale follows the clamp');
  p = pinchAt(start, P(149, 100), P(151, 100), 0.25, 4);
  near(p.zoom, 0.25, 'clamped to the minimum');
  p = pinchAt({ a: P(100, 100), b: P(103, 100), zoom: 1 }, P(0, 0), P(500, 500), 0.25, 4);
  near(p.zoom, 1, 'fingers that started on one spot do not zoom');
  // rotation alone does not zoom; a vertical pinch works the same
  p = pinchAt(start, P(150, 50), P(150, 150), 0.25, 4);
  near(p.zoom, 1, 'turning the fingers 90 degrees keeps the zoom');
  p = pinchAt({ a: P(0, 0), b: P(0, 100), zoom: 1 }, P(0, -50), P(0, 150), 0.25, 4);
  near(p.zoom, 2, 'vertical pinch');
  // two-finger pan: zoom 1, the centre moves
  p = pinchAt(start, P(130, 160), P(230, 160), 0.25, 4);
  near(p.zoom, 1, 'pan: no zoom'); eq(p.to, P(180, 160), 'pan: centre follows');
  eq(mid(P(0, 0), P(10, 20)), P(5, 10), 'mid');
}

// ---- pinch transform: the content point under `from` lands on `to`
{
  const check = (origin, from, to, s, msg) => {
    const t = pinchTransform(origin, from, to, s);
    // element-local point under `from`, then translate(t) scale(s) about the element's top-left
    const lx = from.x - origin.x, ly = from.y - origin.y;
    near(origin.x + t.x + s * lx, to.x, msg + ' (x)', 1e-9);
    near(origin.y + t.y + s * ly, to.y, msg + ' (y)', 1e-9);
  };
  check(P(0, 0), P(100, 100), P(100, 100), 2, 'zoom in about a point');
  check(P(240, 90), P(500, 400), P(500, 400), 0.5, 'zoom out with an offset origin');
  check(P(240, 90), P(500, 400), P(560, 380), 1.7, 'zoom and pan');
  check(P(-300, -1200), P(10, 20), P(40, 80), 1, 'pan only, scrolled content');
  eq(pinchTransform(P(10, 10), P(50, 50), P(50, 50), 1), P(0, 0), 'no change: no transform');
  // committing: setZoom(z, from) keeps the content under `from`, then scrollBy(from - to) moves it under `to`
  const p = pinchAt({ a: P(100, 300), b: P(300, 300), zoom: 1 }, P(80, 320), P(380, 320), 0.25, 4);
  eq([p.from.x - p.to.x, p.from.y - p.to.y], [-30, -20], 'commit scroll = from - to');
}

// ---- taps
{
  const D = (t, x = 100, y = 100) => ({ t, x, y });
  let r = classifyPress(null, D(0), D(80), 0);
  eq(r.kind, 'tap', 'quick still press: tap'); ok(r.tap !== null, 'a tap is remembered');
  r = classifyPress(null, D(0), D(80), TAP_SLOP + 1);
  eq(r.kind, 'drag', 'moved past the slop: drag'); eq(r.tap, null, 'a drag forgets');
  r = classifyPress(null, D(0), D(80), TAP_SLOP);
  eq(r.kind, 'tap', 'exactly the slop: still a tap');
  r = classifyPress(null, D(0), D(LONG_PRESS_MS), 2);
  eq(r.kind, 'long', 'held still: long press');
  r = classifyPress(null, D(0), D(LONG_PRESS_MS - 1), 2);
  eq(r.kind, 'tap', 'just under the long press: tap');
  // double tap
  const first = classifyPress(null, D(0), D(60), 1, 'obj1').tap;
  r = classifyPress(first, D(60 + DOUBLE_TAP_MS), D(60 + DOUBLE_TAP_MS + 50), 1, 'obj1');
  eq(r.kind, 'double', 'second tap within the time: double'); eq(r.tap, null, 'the double consumes the tap');
  r = classifyPress(first, D(61 + DOUBLE_TAP_MS), D(120 + DOUBLE_TAP_MS), 1, 'obj1');
  eq(r.kind, 'tap', 'second tap too late: a new tap');
  r = classifyPress(first, D(200, 100 + DOUBLE_TAP_SLOP + 1, 100), D(260, 100 + DOUBLE_TAP_SLOP + 1, 100), 1, 'obj1');
  eq(r.kind, 'tap', 'second tap too far: a new tap');
  r = classifyPress(first, D(200, 110, 110), D(260, 110, 110), 1, 'obj1');
  eq(r.kind, 'double', 'second tap a little off: double');
  r = classifyPress(first, D(200), D(260), 1, 'obj2');
  eq(r.kind, 'tap', 'second tap on another object: a new tap');
  r = classifyPress(classifyPress(null, D(0), D(50), 0).tap, D(150), D(200), 0);
  eq(r.kind, 'double', 'two taps on nothing: double (the caller finds nothing to edit)');
  r = classifyPress(first, D(200), D(260), TAP_SLOP + 5, 'obj1');
  eq(r.kind, 'drag', 'a quick second press that drags is a drag');
  // triple tap = double + a fresh tap
  let prev = null; const kinds = [];
  for (let i = 0; i < 3; i++) { const q = classifyPress(prev, D(i * 150), D(i * 150 + 60), 0, 'o'); kinds.push(q.kind); prev = q.tap; }
  eq(kinds, ['tap', 'double', 'tap'], 'triple tap: tap, double, tap');
}

// ---- hit sizes
{
  eq(hitPx('touch'), TOUCH_HIT, 'finger: TOUCH_HIT'); ok(TOUCH_HIT >= 36 && TOUCH_HIT <= 48, 'TOUCH_HIT in 36..48');
  eq(hitPx('pen'), 20, 'pen'); eq(hitPx('mouse'), 12, 'mouse'); eq(hitPx(undefined), 12, 'unknown: as a mouse');
  eq(strokeHit(1, 1, false), 12, 'fine pointer: at least 12 pt (as before)');
  eq(strokeHit(10, 1, false), 18, 'fine pointer: stroke + 8 (as before)');
  eq(strokeHit(1, 1, true), 40, 'finger at 100%: 40');
  eq(strokeHit(1, 2, true), 20, 'finger at 200%: 20 pt = 40 screen px');
  eq(strokeHit(1, 0.5, true), 80, 'finger at 50%: 80 pt = 40 screen px');
  eq(strokeHit(50, 2, true), 58, 'a thick stroke keeps its own width');
  ok(strokeHit(1, 4, true) * 4 >= TOUCH_HIT, 'any zoom: at least TOUCH_HIT on screen');
  ok(Number.isFinite(strokeHit(1, 0, true)), 'zoom 0 does not divide by zero');
}

// ---- keeping a field above the keyboard
{
  eq(revealDelta(100, 130, 0, 500), 0, 'visible: no scroll');
  eq(revealDelta(470, 500, 0, 500), 16, 'under the bottom margin: scroll down');
  eq(revealDelta(600, 630, 0, 400, 24), 254, 'under the keyboard: scroll it up into view');
  eq(revealDelta(-40, -10, 0, 500), -56, 'above: scroll up');
  eq(revealDelta(50, 900, 0, 500), 34, 'taller than the band: its top shows');
  eq(revealDelta(10, 20, 100, 110), 0, 'no band left: leave it');
}

// ---- signature pad: one stroke at a time, pen over palm
{
  eq(padPointer(null, 'touch', false), 'start', 'finger on an idle pad draws');
  eq(padPointer('touch', 'touch', false), 'ignore', 'a second finger is ignored');
  eq(padPointer(null, 'mouse', false), 'start', 'mouse draws');
  eq(padPointer('mouse', 'touch', false), 'ignore', 'a finger during a mouse stroke is ignored');
  eq(padPointer(null, 'pen', false), 'start', 'pen draws');
  eq(padPointer('touch', 'pen', false), 'replace', 'pen replaces a palm stroke');
  eq(padPointer('pen', 'pen', true), 'ignore', 'a second pen contact is ignored');
  eq(padPointer('pen', 'touch', true), 'ignore', 'palm during a pen stroke is ignored');
  eq(padPointer(null, 'touch', true), 'ignore', 'once a pen drew, fingers do not');
  eq(padPointer(null, 'mouse', true), 'start', 'the mouse still draws after a pen');
}

// ---- touch switches store and pinch notices
{
  eq(touchPrefs(), { several: false, paragraph: false, side: null }, 'defaults');
  let n = 0; const off = subscribeTouchPrefs(() => n++);
  setTouchPrefs({ several: true });
  eq(touchPrefs().several, true, 'set'); eq(touchPrefs().paragraph, false, 'others kept'); eq(n, 1, 'notified');
  const before = touchPrefs(); setTouchPrefs({ side: false });
  ok(before !== touchPrefs(), 'a new snapshot per change (useSyncExternalStore)');
  off(); setTouchPrefs({ several: false }); eq(n, 2, 'unsubscribed');
  let m = 0; const off2 = onPinchStart(() => m++);
  pinchStarted(); off2(); pinchStarted(); eq(m, 1, 'pinch notice once, then unsubscribed');
}

console.log(fail ? `${fail} failed, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

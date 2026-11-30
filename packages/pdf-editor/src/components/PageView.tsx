import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { RenderTask } from 'pdfjs-dist';
import { getPage, makeViewport, pageMatrix, pdfjs, skewOf, skewTransform, sources, viewSize, widgetRect } from '../pdf';
import { apply, groupBox, handleBox, hasPts, isLine, keepsAspect, movePoint, moveObj, resizeBox, scaleObjs, setBox, skewObj, withPts } from '../geom';
import type { Mat } from '../geom';
import { clampObjsMove, cropPage, makeObj, skewChange } from '../ops';
import { addObj, checkpoint, getState, replaceObj, selection, setDoc, setSelection, setUI, useStore } from '../store';
import type { Hit, Obj, ObjType, PageRec, Rect, State, Tool } from '../types';
import { NOTE_SIZE, TEXT_ASC, TEXT_LINE, TEXT_PAD } from '../types';
import type { FormValue } from '../types';
import { editState, ObjView } from './ObjView';
import { TextLayer } from './TextLayer';
import { DecorLayer } from './DecorLayer';
import { annotSig, prepareRender, renderWith, selectAnnotAt } from '../annots';
import { AnnotFrame } from './AnnotUI';
import { fieldTabKey, warmStops } from '../formTab';
import { caretBox } from '../caret';
import { formatValue, rangeHint } from '../calc';
import { useFieldRules, useSourceCalc } from '../calcLive';
import { classifyPress, onPinchStart, touchPrefs, type Tap } from '../touch';

// ---- small helpers -----------------------------------------------------------
const MIN = 4;            // min object size (points)
const DRAG_PX = 3;        // screen px before a press becomes a drag
const MAX_PIXELS = 16e6;  // canvas pixel budget per page
const RECT_TOOLS = new Set<Tool>(['rect', 'ellipse', 'whiteout', 'redact', 'highlight', 'underline', 'strike', 'link', 'field', 'crop']);
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;

const sameRect = (a: Rect | null, b: Rect | null) =>
  a === b || (!!a && !!b && Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.w - b.w) < 0.01 && Math.abs(a.h - b.h) < 0.01);
const cssMat = (m: Mat) => `matrix(${m.map((v) => +v.toFixed(6)).join(',')})`;
/** Move a rect's centre through `m`, keeping its size (form widgets stay upright on a skewed page). */
function shiftRect<T extends Rect>(r: T, m: Mat | null): T {
  if (!m) return r;
  const [cx, cy] = apply(m, r.x + r.w / 2, r.y + r.h / 2);
  return { ...r, x: cx - r.w / 2, y: cy - r.h / 2 };
}

/** Drop a text selection that lives in a page's text layer (a press elsewhere on a page ends it, so a later
 *  Ctrl/Cmd+C copies the selected object again rather than stale page text). Other selections are left alone. */
function clearTextSelection() {
  const s = window.getSelection();
  const n = s?.rangeCount ? s.anchorNode : null;
  const el = n instanceof Element ? n : n?.parentElement;
  if (el?.closest('.textLayer')) s!.removeAllRanges();
}

const norm = (x0: number, y0: number, x1: number, y1: number): Rect =>
  ({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) });

/** Stable per-page slice of an array in the store (same reference while its members are unchanged). */
function useSlice<T extends { page: string }>(pick: (s: State) => T[], page: string): T[] {
  const cache = useRef<T[]>([]);
  return useStore((s) => {
    const all = pick(s), prev = cache.current;
    let n = 0, same = true;
    for (const v of all) if (v.page === page) { if (prev[n] !== v) same = false; n++; }
    if (same && n === prev.length) return prev;
    return (cache.current = all.filter((v) => v.page === page));
  });
}
const pickObjs = (s: State) => s.doc.objs;
const pickHits = (s: State) => s.ui.hits;

type Drag =
  /** `group`: every object that moves (just `orig` unless several are selected); `collapse`: a plain click on a
   *  member of a group selection (no drag) selects that member alone. */
  | { kind: 'move' | 'resize' | 'pt'; orig: Obj; group: Obj[]; collapse: boolean; handle: string; sx: number; sy: number; moved: boolean }
  /** a handle of the group box (selection on this page only): every member scales from `from` (geom scaleObjs) */
  | { kind: 'gresize'; group: Obj[]; from: Rect; handle: string; sx: number; sy: number; moved: boolean }
  /** rubber-band selection on empty page (select tool): `base` = selection kept when Shift/Cmd/Ctrl was held */
  | { kind: 'marquee'; sx: number; sy: number; base: string[]; shown: boolean }
  | { kind: 'rect' | 'line' | 'free'; sx: number; sy: number };

/** Box touches box (edges included, so a flat line's bbox counts). */
const touches = (a: Rect, b: Rect) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/** The edit-text engine (replace.ts) is loaded on first use: it is not needed to show a page. */
type Lift = (pageId: string, x: number, y: number, whole?: 'line' | 'paragraph') => Promise<{ id: string | null; reason?: string }>;
/** The object was just made by a gesture that took the undo step (see ObjView editState). */
const markFresh = (id: string) => { editState.fresh = id; };
/** A short message for the hint line of the properties bar (PropsBar useHintMessage listens for `inkvero:hint`).
 *  PageView must not import actions.ts, so this is not the app's error toast. */
const hintMessage = (text: string) => window.dispatchEvent(new CustomEvent('inkvero:hint', { detail: text }));

// ---- existing form fields ------------------------------------------------------
interface Widget { a: any; key: string; x: number; y: number; w: number; h: number }

function setForm(key: string, v: FormValue) {
  checkpoint('form:' + key);
  setDoc((d) => ({ ...d, forms: { ...d.forms, [key]: v } }));
}

const FormWidget = memo(function FormWidget({ wd, value: raw, rot, group }: {
  wd: Widget; value: FormValue | undefined; rot: number; group: string;
}) {
  // string[] only belongs to multi-select list boxes; anywhere else read its first entry
  const value = Array.isArray(raw) ? raw[0] : raw;
  const { a, key } = wd;
  const calc = useSourceCalc(key);
  // the source's recognised format / keystroke / validate scripts (calc.ts): shown formatted unless focused
  const rules = useFieldRules(key);
  const [focused, setFocused] = useState(false);
  // read-only text keeps its own appearance (drawn on the canvas), unless it is calculated: then the live value
  if (a.fieldType === 'Tx' && a.readOnly && !calc) return null;
  const lw = rot % 180 ? wd.h : wd.w, lh = rot % 180 ? wd.w : wd.h;
  // A multiline size that lets one line fill most of the box is what pdf-lib bakes in for "automatic":
  // treat it as automatic, as the export does (export.ts pinAutoSize).
  const da0 = a.defaultAppearanceData?.fontSize || 0;
  const da = a.multiLine && da0 > 0.6 * lh ? 0 : da0;
  const box: CSSProperties = {
    left: (wd.w - lw) / 2, top: (wd.h - lh) / 2, width: lw, height: lh,
    transform: rot ? `rotate(${rot}deg)` : undefined,
  };
  const dis = !!a.readOnly;
  const first = Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue;
  let el, hint: string | null = null;
  if (a.fieldType === 'Btn' && (a.checkBox || a.radioButton)) {
    const on = a.checkBox
      ? (typeof value === 'boolean' ? value : a.fieldValue === a.exportValue && a.fieldValue !== 'Off')
      : (value ?? a.fieldValue) === a.buttonValue;
    el = (
      <input type={a.checkBox ? 'checkbox' : 'radio'} name={a.radioButton ? group : undefined} checked={on} disabled={dis}
        style={box} className="fw-check"
        onChange={(e) => setForm(key, a.checkBox ? e.target.checked : a.buttonValue)} />
    );
  } else if (a.fieldType === 'Ch' && !a.combo && a.multiSelect) {
    // list box allowing several selections: pdf.js gives fieldValue as the array of selected export values
    const opts: { exportValue: string; displayValue: string }[] = a.options ?? [];
    const vs: string[] = Array.isArray(raw) ? raw : raw !== undefined ? [String(raw)]
      : (Array.isArray(a.fieldValue) ? a.fieldValue : a.fieldValue ? [a.fieldValue] : []).map(String);
    const fs = da || Math.max(6, Math.min(13, 16 * 0.65));
    el = (
      <select multiple value={vs} disabled={dis} size={Math.max(2, Math.floor(lh / (fs * 1.25)))}
        style={{ ...box, fontSize: fs }} onChange={(e) => setForm(key, Array.from(e.target.selectedOptions, (o) => o.value))}>
        {vs.filter((v) => !opts.some((o) => o.exportValue === v)).map((v) => <option key={'x' + v} value={v}>{v}</option>)}
        {opts.map((o, i) => <option key={i} value={o.exportValue}>{o.displayValue}</option>)}
      </select>
    );
  } else if (a.fieldType === 'Ch') {
    const opts: { exportValue: string; displayValue: string }[] = a.options ?? [];
    const v = String(value ?? first ?? '');
    const fs = da || Math.max(6, Math.min(13, (a.combo ? lh : 16) * 0.65));
    el = (
      <select value={v} disabled={dis} size={a.combo ? undefined : Math.max(2, Math.floor(lh / (fs * 1.25)))}
        style={{ ...box, fontSize: fs }} onChange={(e) => setForm(key, e.target.value)}>
        {!opts.some((o) => o.exportValue === v) && <option value={v}>{v}</option>}
        {opts.map((o, i) => <option key={i} value={o.exportValue}>{o.displayValue}</option>)}
      </select>
    );
  } else {
    // a recognised calculation of the source (calcLive.ts) shows its live result and cannot be typed into
    // a recognised format shows the value formatted while the field is not focused (as typed when it cannot be read)
    const typed = String(value ?? first ?? '');
    const v = calc ? calc.display : !focused && rules?.format && !a.password ? formatValue(typed, rules.format) ?? typed : typed;
    // AFRange_Validate: a hint, never a block (Acrobat only warns)
    hint = rules?.range ? rangeHint(calc ? calc.value : typed, rules.range) : null;
    const fs = da ? (a.multiLine ? da : Math.min(da, lh * 0.8)) : a.multiLine ? Math.min(12, lh * 0.8) : Math.max(5, Math.min(14, lh * 0.65));
    const style: CSSProperties = {
      ...box, fontSize: fs, textAlign: (['left', 'center', 'right'] as const)[a.textAlignment ?? 0],
      ...(hint ? { borderColor: '#d32f2f', boxShadow: '0 0 0 1px #d32f2f' } : null),
      // over the field's own (stale) appearance on the canvas
      ...(dis && calc ? { background: 'linear-gradient(rgba(0, 0, 0, .04), rgba(0, 0, 0, .04)), #fff' } : null),
    };
    const focus = { onFocus: () => setFocused(true), onBlur: () => setFocused(false) };
    el = a.multiLine
      ? <textarea value={v} disabled={dis} readOnly={!!calc} style={style} {...focus} onChange={(e) => setForm(key, e.target.value)} />
      : <input type={a.password ? 'password' : 'text'} value={v} disabled={dis} readOnly={!!calc} style={style} {...focus}
          inputMode={rules?.numeric ? 'decimal' : undefined}
          maxLength={a.maxLen > 0 && !calc ? a.maxLen : undefined} onChange={(e) => setForm(key, e.target.value)} />;
  }
  return (
    <div className="fw" data-ui="" data-fw={a.id} title={[calc ? `Calculated: ${calc.text}` : a.alternativeText || a.fieldName, hint].filter(Boolean).join('\n')}
      style={{ left: wd.x, top: wd.y, width: wd.w, height: wd.h }}
      onFocus={(e) => { const pg = e.currentTarget.closest('.page')?.id.replace(/^page-/, ''); if (pg) warmStops(pg); }}
      onKeyDown={(e) => { e.stopPropagation(); fieldTabKey(e); }}>
      {el}
    </div>
  );
});

/** Draw an annotation's private canvas (from annotationCanvasMap) back onto the page canvas at its rect.
 *  `t` maps PDF user space to canvas pixels: pageMatrix for annotations that turn with a deskewed page, and
 *  `uprightMatrix` for form widgets, which stay upright there (as the export keeps them). */
function drawBack(ctx: CanvasRenderingContext2D, c: HTMLCanvasElement, rect: number[], t: number[]) {
  const x0 = Math.min(rect[0], rect[2]), x1 = Math.max(rect[0], rect[2]);
  const y0 = Math.min(rect[1], rect[3]), y1 = Math.max(rect[1], rect[3]);
  if (!c.width || !c.height || x1 <= x0 || y1 <= y0) return;
  const sx = c.width / (x1 - x0), sy = c.height / (y1 - y0);
  const [a, b, cc, d, e, f] = t;
  ctx.save();
  // canvas pixel (u,v) -> PDF (x0 + u/sx, y1 - v/sy) -> device via viewport.transform
  ctx.setTransform(a / sx, b / sx, -cc / sy, -d / sy, a * x0 + cc * y1 + e, b * x0 + d * y1 + f);
  ctx.drawImage(c, 0, 0);
  ctx.restore();
}

/** For a widget on a deskewed page: the unskewed viewport transform `v`, shifted so the centre of `rect` lands
 *  where the skew `k` puts it (size and orientation kept, like FormWidget and the export). */
function uprightMatrix(v: Mat, k: Mat | null, rect: number[]): Mat {
  const [cx, cy] = apply(v, (rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2);
  if (!k) return v;
  const [x, y] = apply(k, cx, cy);
  return [v[0], v[1], v[2], v[3], v[4] + x - cx, v[5] + y - cy];
}

// ---- the page ----------------------------------------------------------------------
export const PageView = memo(function PageView({ rec, num }: { rec: PageRec; num: number }) {
  const zoom = useStore((s) => s.ui.zoom);
  // only this page's preview angle: other pages do not re-render while the deskew slider moves
  const pv = useStore((s) => (s.ui.skewPreview?.page === rec.id ? s.ui.skewPreview : null));
  const tool = useStore((s) => s.ui.tool);
  const sel = useStore((s) => s.ui.sel);
  const editing = useStore((s) => s.ui.editing);
  const sels = useStore((s) => s.ui.sels);
  const hitIdx = useStore((s) => s.ui.hit);
  const allHits = useStore((s) => s.ui.hits);
  const forms = useStore((s) => s.doc.forms);
  const annotsSig = useStore((s) => annotSig(s.doc.annots, rec.id)); // deleted source annotations (annots.ts)
  const objs = useSlice(pickObjs, rec.id);
  const hits = useSlice<Hit>(pickHits, rec.id);

  const rootRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [widgets, setWidgets] = useState<Widget[]>([]);
  const [draft, setDraftState] = useState<Obj | null>(null);
  const [cropBox, setCropState] = useState<Rect | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  /** edit-text tool: a click is being turned into a text object (liftTextAt is running) */
  const [lifting, setLifting] = useState(false);
  const liftingRef = useRef(false);
  // refs mirror the drafts so pointerup never sees a stale render's value
  const draftRef = useRef<Obj | null>(null), cropRef = useRef<Rect | null>(null);
  const setDraft = (o: Obj | null) => { draftRef.current = o; setDraftState(o); };
  const setCropBox = (r: Rect | null) => { cropRef.current = r; setCropState(r); };
  const drag = useRef<Drag | null>(null);
  /** The page state whose raster is on the canvas (a fresh object per paint), and the raster waiting to be copied. */
  const [painted, setPainted] = useState<{ rec: PageRec } | null>(null);
  const offRef = useRef<HTMLCanvasElement | null>(null);
  const press = useRef({ x: 0, y: 0, wasEditing: false, obj: '' as string | null });

  const { w: W, h: H } = viewSize(rec);
  const mode: Tool = tool === 'image' ? 'select' : tool;
  // never unmount the editor of an object being edited, even if its page scrolls away
  const show = visible || (!!editing && objs.some((o) => o.id === editing));

  // ---- visibility
  useEffect(() => {
    const el = rootRef.current!;
    const io = new IntersectionObserver((es) => setVisible(es[es.length - 1].isIntersecting), {
      root: el.closest('#viewer'), rootMargin: '800px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // ---- canvas rendering
  useEffect(() => {
    if (!show) return;
    let dead = false, task: RenderTask | null = null;
    (async () => {
      const page = await getPage(rec);
      await prepareRender(rec); // the page's annotations: replies to deleted ones go too (annots.ts)
      if (dead) return;
      const v = viewSize(rec);
      let scale = zoom * Math.min(2, window.devicePixelRatio || 1);
      if (v.w * v.h * scale * scale > MAX_PIXELS) scale = Math.sqrt(MAX_PIXELS / (v.w * v.h));
      const viewport = makeViewport(page, rec, scale);
      // `scale` is the full CSS-point -> canvas-pixel scale (zoom x DPR, capped), so the skew pivot lands right
      const skewT = skewTransform(rec, scale);
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(v.w * scale));
      off.height = Math.max(1, Math.round(v.h * scale));
      // Annotations with their own canvas (checkbox/radio appearances, push buttons, read-only text) land in
      // this map instead of on the page. Without it, BOTH on/off states of every checkbox get painted.
      const own = new Map<string, unknown>();
      task = renderWith(rec, page, () => page.render({ // without the deleted source annotations of this page (annots.ts)
        canvas: off, viewport, annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
        annotationCanvasMap: own as Map<string, HTMLCanvasElement>,
        transform: skewT ?? undefined, // pdf.js applies it after viewport.transform, after filling the canvas white
      }));
      await task.promise;
      if (dead) return;
      if (own.size) {
        const anns = await page.getAnnotations();
        if (dead) return;
        const ctx = off.getContext('2d')!;
        const t = pageMatrix(page, rec, scale), v = viewport.transform as unknown as Mat;
        for (const [id, c] of own) {
          if (!(c instanceof HTMLCanvasElement)) continue; // arrays = checkbox/radio states: we draw real controls
          const a = anns.find((x) => x.id === id);
          // widgets (read-only text, push buttons) stay upright; signatures turn, as pdf.js paints the others
          const upright = a?.subtype === 'Widget' && a.fieldType !== 'Sig';
          if (a) drawBack(ctx, c, a.rect, upright ? uprightMatrix(v, skewT, a.rect) : t);
        }
      }
      // copied in a layout effect, so the new pixels and the CSS transform matching them land in the same frame
      offRef.current = off;
      setPainted({ rec });
    })().catch((e) => {
      if (!dead && e?.name !== 'RenderingCancelledException') console.error('page render failed', e);
    });
    return () => { dead = true; task?.cancel(); };
    // rec is fully described by these fields
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, zoom, rec.src, rec.index, rec.rot, rec.crop, skewOf(rec), !!rec.grow, annotsSig]);

  useLayoutEffect(() => {
    const off = offRef.current, vis = canvasRef.current;
    if (!off || !vis) return;
    offRef.current = null;
    vis.width = off.width; vis.height = off.height;
    vis.getContext('2d')!.drawImage(off, 0, 0);
  }, [painted]);

  // ---- existing form widgets
  useEffect(() => {
    if (!show) return;
    let dead = false;
    (async () => {
      const page = await getPage(rec);
      const anns = await page.getAnnotations();
      if (dead) return;
      const vp = makeViewport(page, rec, 1);
      const k = skewTransform(rec, 1);
      const list: Widget[] = [];
      for (const a of anns) {
        if (a.subtype !== 'Widget' || a.hidden || !a.fieldName) continue;
        const btn = a.fieldType === 'Btn' && (a.checkBox || a.radioButton);
        // read-only text keeps its own appearance (drawn back onto the canvas) unless calculated (FormWidget)
        if (!(btn || a.fieldType === 'Ch' || a.fieldType === 'Tx')) continue;
        list.push({ a, key: `${rec.src}:${a.fieldName}`, ...widgetRect(vp, k, a.rect) });
      }
      setWidgets(list);
    })().catch((e) => console.error('reading form fields failed', e));
    return () => { dead = true; };
    // rec is fully described by these fields
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, rec.src, rec.index, rec.rot, rec.crop, skewOf(rec), !!rec.grow]);

  // ---- deskew preview: what skewPages would produce, without touching the document or re-rendering
  const preview = useMemo(() => (pv ? skewChange(rec, pv.angle, !!pv.grow) : null), [rec, pv]);
  /** CSS matrix taking the raster on the canvas to the page as it should look now (the preview, or a just
   *  applied/undone skew whose re-render is still running). null = the canvas already shows it. */
  const rasterM = useMemo(() => {
    const p = painted?.rec;
    if (!p || p.src !== rec.src || p.index !== rec.index || p.rot !== rec.rot) return null;
    const want = preview ?? { skew: skewOf(rec), crop: rec.crop, grow: !!rec.grow };
    if (skewOf(p) === want.skew && !!p.grow === want.grow) return null;
    const ch = skewChange(p, want.skew, want.grow);
    return sameRect(ch.crop, want.crop) ? ch.m : null;
  }, [painted, rec, preview]);
  // the page box as shown: a preview that grows the page (PageRec.grow) is larger; the raster keeps its painted size
  const box = preview ? viewSize({ ...rec, skew: preview.skew, grow: preview.grow, crop: preview.crop }) : { w: W, h: H };
  const raster = rasterM && painted ? viewSize(painted.rec) : { w: W, h: H };

  const pageRot = ((sources[rec.src]?.pages[rec.index]?.rotate ?? 0) + rec.rot) % 360;
  const pageHits = useMemo(() => hits.map((h) => ({ h, on: allHits.indexOf(h) === hitIdx })), [hits, allHits, hitIdx]);
  // this page's members of a group selection (which may span pages); `whole`: all of it is on this page
  const group = useMemo(() => { const set = new Set(sels); return sels.length > 1 ? objs.filter((o) => set.has(o.id)) : []; }, [objs, sels]);
  const whole = group.length > 1 && group.length === sels.length; // (sels never keeps ids of deleted objects for long)
  const selObj = sel && !sels.length ? objs.find((o) => o.id === sel) : undefined;

  // ---- pointer logic
  const pos = (e: { clientX: number; clientY: number }) => {
    const r = layerRef.current!.getBoundingClientRect(), z = getState().ui.zoom;
    return { x: (e.clientX - r.left) / z, y: (e.clientY - r.top) / z };
  };
  const findObj = (id: string | null | undefined) => (id ? getState().doc.objs.find((o) => o.id === id) : undefined);
  const isUI = (t: EventTarget) => t instanceof Element && !!t.closest('[data-ui]');

  // ---- touch (touch.ts): a second finger is a pinch (touchUI.ts zooms), which drops a drag the first one began,
  // putting moved objects back; two quick taps act as a double-click
  const touchDown = useRef({ t: 0, x: 0, y: 0 }), lastTap = useRef<Tap | null>(null);
  useEffect(() => onPinchStart(() => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if ((d.kind === 'move' || d.kind === 'resize' || d.kind === 'pt' || d.kind === 'gresize') && d.moved) {
      const by = new Map((d.kind === 'gresize' ? d.group : [d.orig, ...d.group]).map((o) => [o.id, o]));
      setDoc((doc) => ({ ...doc, objs: doc.objs.map((v) => by.get(v.id) ?? v) }));
    }
    draftRef.current = null; setDraftState(null); cropRef.current = null; setCropState(null); setMarquee(null);
  }), []);
  const onTouchUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch' || !e.isPrimary || isUI(e.target)) return;
    const down = touchDown.current, up = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    const r = classifyPress(lastTap.current, down, up, Math.hypot(up.x - down.x, up.y - down.y), press.current.obj);
    lastTap.current = r.tap;
    if (r.kind === 'double') editPressed();
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isUI(e.target)) return;
    if (e.pointerType === 'touch') { if (!e.isPrimary) return; touchDown.current = { t: e.timeStamp, x: e.clientX, y: e.clientY }; }
    const { ui } = getState();
    const p = pos(e), t = e.target as Element;
    // remember what was pressed: with pointer capture, click/dblclick get retargeted to the layer
    press.current = { x: e.clientX, y: e.clientY, wasEditing: !!ui.editing, obj: t.closest('[data-obj]')?.getAttribute('data-obj') ?? null };
    if (ui.cur !== rec.id) setUI({ cur: rec.id });
    // A press on the page's own text (only possible with the select tool: elsewhere the text layer is inert) is
    // the browser's: a native text selection, so no object gesture and no pointer capture. It deselects like a
    // press on empty page. Any other press ends a text selection.
    if (t.closest('.textLayer')) { if (ui.sel || ui.editing) setUI({ sel: null, editing: null }); return; }
    clearTextSelection();
    const m: Tool = ui.tool === 'image' ? 'select' : ui.tool;
    let d: Drag | null = null;
    if (m === 'deskew') return; // like crop, a page mode: pressing a page only makes it current

    if (m === 'select') {
      // Arbitration, first match wins: a group-box handle (several selected, all on this page) > a handle of the
      // one selected object > a press on an object (toggle with a modifier / group drag / select it) > empty page
      // (marquee). Handles are drawn above the objects, so a handle over a member's corner is the handle.
      const gEl = t.closest('[data-ghandle]');
      if (gEl) {
        const members = selection().map(findObj).filter((o) => !!o);
        if (members.length > 1 && members.every((o) => o.page === rec.id)) {
          if (ui.editing) setUI({ editing: null });
          drag.current = { kind: 'gresize', group: members, from: groupBox(members), handle: gEl.getAttribute('data-ghandle')!, sx: p.x, sy: p.y, moved: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        return;
      }
      const hEl = t.closest('[data-handle]'), oEl = t.closest('[data-obj]');
      const hit = hEl ? findObj(ui.sel) : findObj(oEl?.getAttribute('data-obj'));
      // Shift / Cmd / Ctrl add to (or take from) the selection, which may span pages
      const toggle = e.shiftKey || e.metaKey || e.ctrlKey || touchPrefs().several; // touch: the Select several switch
      const here = selection();
      const handle = hEl?.getAttribute('data-handle') ?? '';
      if (hit && !handle && toggle) {
        const next = here.includes(hit.id) ? here.filter((id) => id !== hit.id) : [...here, hit.id];
        setSelection(next, hit.id);
        // a press that added an object can go on to drag the whole selection
        if (next.includes(hit.id)) d = { kind: 'move', orig: hit, group: next.map(findObj).filter((o) => !!o), collapse: false, handle, sx: p.x, sy: p.y, moved: false };
      } else if (hit) {
        const group = !handle && here.length > 1 && here.includes(hit.id);
        d = {
          kind: handle ? (handle[0] === 'p' ? 'pt' : 'resize') : 'move', orig: hit, handle, sx: p.x, sy: p.y, moved: false,
          group: group ? here.map(findObj).filter((o) => !!o) : [hit], collapse: group,
        };
        if (group) { if (ui.sel !== hit.id || ui.editing) setUI({ sel: hit.id, sels: here, editing: null }); }
        else if (ui.sel !== hit.id || ui.sels.length || (ui.editing && ui.editing !== hit.id)) setUI({ sel: hit.id, editing: null });
      } else {
        if (!toggle && (ui.sel || ui.editing)) setUI({ sel: null, editing: null });
        else if (ui.editing) setUI({ editing: null });
        // empty page (not the page's text, see above): a drag draws a selection rectangle; touch pans instead
        if (e.pointerType !== 'touch' || touchPrefs().several) d = { kind: 'marquee', sx: p.x, sy: p.y, base: toggle ? here : [], shown: false };
      }
    } else if (RECT_TOOLS.has(m)) {
      d = { kind: 'rect', sx: p.x, sy: p.y };
      if (m === 'crop') setCropBox({ x: p.x, y: p.y, w: 0, h: 0 });
      else setDraft(makeObj(m as ObjType, rec.id, { x: p.x, y: p.y, w: 0, h: 0 }));
    } else if (m === 'line' || m === 'arrow') {
      d = { kind: 'line', sx: p.x, sy: p.y };
      setDraft(withPts(makeObj(m, rec.id, { x: p.x, y: p.y, w: 0, h: 0 }), [p.x, p.y, p.x, p.y]));
    } else if (m === 'freehand') {
      d = { kind: 'free', sx: p.x, sy: p.y };
      setDraft(withPts(makeObj('freehand', rec.id, { x: p.x, y: p.y, w: 0, h: 0 }), [p.x, p.y]));
    } else if (m === 'check') {
      const o = makeObj('check', rec.id, { x: p.x - 9, y: p.y - 9, w: 18, h: 18 });
      checkpoint(); addObj(o); setUI({ sel: o.id, editing: null });
    }
    // text / note: handled on click (see onClick)

    if (d) {
      drag.current = d;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const p = pos(e), z = getState().ui.zoom;
    if (d.kind === 'gresize') {
      const dx = p.x - d.sx, dy = p.y - d.sy;
      if (!d.moved) {
        if (Math.hypot(dx, dy) * z <= DRAG_PX) return;
        d.moved = true;
        checkpoint();
      }
      const by = new Map(scaleObjs(d.group, d.from, handleBox(d.from, d.handle, dx, dy, MIN, viewSize(rec)), MIN).map((o) => [o.id, o]));
      setDoc((doc) => ({ ...doc, objs: doc.objs.map((v) => by.get(v.id) ?? v) }));
    } else if (d.kind === 'move' || d.kind === 'resize' || d.kind === 'pt') {
      const dx = p.x - d.sx, dy = p.y - d.sy;
      if (!d.moved) {
        if (Math.hypot(dx, dy) * z <= DRAG_PX) return;
        d.moved = true;
        checkpoint();
      }
      const o = d.orig;
      if (d.kind === 'move') {
        // every member moves by the same delta in its own page's space; on each page the members stay (partly)
        // on that page as one box, the tightest page limiting the move
        const [cx, cy] = clampObjsMove(d.group, dx, dy);
        const by = new Map(d.group.map((g) => [g.id, moveObj(g, cx, cy)]));
        setDoc((doc) => ({ ...doc, objs: doc.objs.map((v) => by.get(v.id) ?? v) }));
      } else if (d.kind === 'pt') {
        const pts = [...o.pts!], i = d.handle === 'p1' ? 0 : 2;
        [pts[i], pts[i + 1]] = movePoint(pts[i], pts[i + 1], dx, dy, viewSize(rec));
        replaceObj(withPts(o, pts));
      } else {
        // images and check marks keep their aspect ratio on a corner handle
        replaceObj(setBox(o, resizeBox(o, d.handle, dx, dy, MIN, viewSize(rec), o.type === 'image' || keepsAspect(o.type))));
      }
    } else if (d.kind === 'marquee') {
      if (!d.shown && Math.hypot(p.x - d.sx, p.y - d.sy) * z <= DRAG_PX) return;
      d.shown = true;
      const b = norm(d.sx, d.sy, p.x, p.y);
      setMarquee(b);
      const inside = getState().doc.objs.filter((o) => o.page === rec.id && touches(b, o)).map((o) => o.id);
      const next = [...new Set([...d.base, ...inside])];
      const cur = selection();
      if (next.length !== cur.length || next.some((id) => !cur.includes(id))) setSelection(next, getState().ui.sel ?? undefined);
    } else if (d.kind === 'rect') {
      const b = norm(d.sx, d.sy, p.x, p.y);
      if (getState().ui.tool === 'crop') setCropBox(b);
      else if (draftRef.current) setDraft({ ...draftRef.current, ...b });
    } else if (d.kind === 'line') {
      let x = p.x, y = p.y;
      if (e.shiftKey) { // snap to 45 degrees
        const a = Math.round(Math.atan2(y - d.sy, x - d.sx) / (Math.PI / 4)) * (Math.PI / 4), l = Math.hypot(x - d.sx, y - d.sy);
        x = d.sx + Math.cos(a) * l; y = d.sy + Math.sin(a) * l;
      }
      if (draftRef.current) setDraft(withPts(draftRef.current, [d.sx, d.sy, x, y]));
    } else {
      const o = draftRef.current;
      if (!o?.pts) return;
      const n = o.pts.length;
      if (Math.hypot(p.x - o.pts[n - 2], p.y - o.pts[n - 1]) < 1.5 / z) return;
      setDraft(withPts(o, [...o.pts, p.x, p.y]));
    }
  };

  const commit = (o: Obj) => {
    checkpoint();
    addObj(o);
    const keep = o.type !== 'link' && o.type !== 'field';
    setUI({ sel: o.id, editing: null, ...(keep ? {} : { tool: 'select' }) });
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>, cancel: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.kind === 'gresize') return;
    if (d.kind === 'move' || d.kind === 'resize' || d.kind === 'pt') {
      // a click (no drag) on a member of a group selection selects just that member
      if (d.kind === 'move' && d.collapse && !d.moved && !cancel) setSelection([d.orig.id]);
      return;
    }
    if (d.kind === 'marquee') { setMarquee(null); return; }
    const o = draftRef.current, cb = cropRef.current;
    setDraft(null); setCropBox(null);
    if (cancel) return;
    if (d.kind === 'rect') {
      if (getState().ui.tool === 'crop') {
        if (cb && cb.w >= MIN && cb.h >= MIN) { cropPage(rec.id, cb); setUI({ tool: 'select', sel: null, editing: null }); }
        return;
      }
      if (!o) return;
      if (o.type === 'field' && (o.w < MIN || o.h < MIN)) {
        const small = o.kind === 'checkbox' || o.kind === 'radio';
        return commit({ ...o, x: d.sx, y: d.sy, w: small ? 18 : 150, h: small ? 18 : 22 });
      }
      if ((o.type === 'underline' || o.type === 'strike') && o.w >= MIN && o.h < MIN) {
        // a flat swipe: give it a minimal box, keeping the line where the pointer was
        const y = o.type === 'underline' ? o.y + o.h - MIN : o.y + o.h / 2 - MIN / 2;
        return commit({ ...o, y, h: MIN });
      }
      if (o.w < MIN || o.h < MIN) return;
      commit(o);
    } else if (o?.pts) {
      if (d.kind === 'line') {
        if (Math.hypot(o.pts[2] - o.pts[0], o.pts[3] - o.pts[1]) < MIN) return;
        commit(o);
      } else {
        commit(o.pts.length === 2 ? withPts(o, [...o.pts, ...o.pts]) : o);
      }
    }
  };

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isUI(e.target) || e.button !== 0) return;
    const { ui } = getState();
    const pr = press.current;
    if (Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > DRAG_PX) return;
    // select tool, a click not on an object: the document's own annotation there, if any (annots.ts)
    if ((ui.tool === 'select' || ui.tool === 'image') && !pr.obj && !pr.wasEditing && !ui.sel && !e.shiftKey && !e.metaKey && !e.ctrlKey) { const p = pos(e); void selectAnnotAt(rec, p.x, p.y); return; }
    if (ui.tool !== 'text' && ui.tool !== 'note' && ui.tool !== 'caret' && ui.tool !== 'edittext') return;
    const p = pos(e);
    if (ui.tool === 'edittext') {
      const hit = findObj((e.target as Element).closest('[data-obj]')?.getAttribute('data-obj'));
      if (hit?.type === 'text') { setUI({ sel: hit.id, editing: hit.id }); return; }
      if (pr.wasEditing) { if (getState().ui.editing) setUI({ editing: null }); return; } // first click outside an editor just ends editing
      if (liftingRef.current) return;
      void liftAt(p.x, p.y, e.altKey || touchPrefs().paragraph);
    } else if (ui.tool === 'text') {
      const hitId = (e.target as Element).closest('[data-obj]')?.getAttribute('data-obj');
      const hit = findObj(hitId);
      if (hit?.type === 'text') { setUI({ sel: hit.id, editing: hit.id }); return; }
      if (pr.wasEditing) { if (getState().ui.editing) setUI({ editing: null }); return; } // first click outside an editor just ends editing
      const base = makeObj('text', rec.id, { x: 0, y: 0, w: 0, h: 0 });
      const o: Obj = {
        ...base,
        x: p.x - TEXT_PAD.x, y: p.y - TEXT_PAD.y - TEXT_ASC[base.font] * base.size,
        w: 2 * TEXT_PAD.x, h: base.size * TEXT_LINE + 2 * TEXT_PAD.y, text: '',
      };
      checkpoint(); addObj(o);
      markFresh(o.id);
      setUI({ sel: o.id, editing: o.id });
    } else {
      if (pr.wasEditing) return;
      const o = ui.tool === 'caret' ? makeObj('caret', rec.id, caretBox(p.x, p.y))
        : makeObj('note', rec.id, { x: p.x - NOTE_SIZE / 2, y: p.y - NOTE_SIZE / 2, w: NOTE_SIZE, h: NOTE_SIZE });
      checkpoint(); addObj(o);
      markFresh(o.id);
      setUI({ sel: o.id, editing: o.id });
    }
  };

  /** Edit-text tool: turn the document's own line (Alt: paragraph) under (x,y) into a text object and edit it. */
  const liftAt = async (x: number, y: number, paragraph: boolean) => {
    liftingRef.current = true; setLifting(true);
    if (getState().ui.sel) setUI({ sel: null, editing: null }); // the hint line (and any message) shows again
    try {
      const { liftTextAt }: { liftTextAt?: Lift } = await import('../replace'); // checked against the contract
      if (!liftTextAt) throw new Error('Editing the document’s text is not available yet.');
      const r = await liftTextAt(rec.id, x, y, paragraph ? 'paragraph' : 'line');
      const ui = getState().ui;
      if (r.id && findObj(r.id)) {
        if (ui.tool === 'edittext' && !ui.editing) {
          markFresh(r.id); // liftTextAt took the undo step: the first keystroke belongs to it
          setUI({ sel: r.id, editing: r.id, cur: rec.id });
        }
      } else hintMessage(r.reason || 'There is no editable text there.');
    } catch (err) {
      console.error('edit text failed', err);
      hintMessage(err instanceof Error ? err.message : String(err));
    } finally {
      liftingRef.current = false; setLifting(false);
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => { if (!isUI(e.target)) editPressed(); };
  /** A double-click / double tap: edit the text, note or caret pressed (select tool). */
  const editPressed = () => {
    const { ui } = getState();
    if ((ui.tool === 'image' ? 'select' : ui.tool) !== 'select') return;
    const hit = findObj(press.current.obj);
    if (hit && (hit.type === 'text' || hit.type === 'note' || hit.type === 'caret')) setUI({ sel: hit.id, editing: hit.id });
  };

  // ---- render
  const rootStyle: CSSProperties = { width: box.w * zoom, height: box.h * zoom };
  if (!show) return <div ref={rootRef} id={'page-' + rec.id} className="page" data-num={num} aria-label={`Page ${num}`} style={rootStyle} />;

  const hs = 8 / zoom;
  return (
    <div ref={rootRef} id={'page-' + rec.id} className={'page' + (rec.crop ? ' cropped' : '') + (lifting ? ' lifting' : '')} aria-busy={lifting || undefined} data-num={num} aria-label={`Page ${num}`} style={rootStyle}>
      <div
        ref={layerRef}
        className={'layer m-' + mode}
        style={{ width: box.w, height: box.h, transform: `scale(${zoom})`, ['--hs' as string]: hs + 'px', ['--z' as string]: zoom }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => { endDrag(e, false); onTouchUp(e); }}
        onPointerCancel={(e) => endDrag(e, true)}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        {/* canvas lives inside the layer so highlight's multiply blend sees the page (the scaled layer is an isolated group) */}
        {/* the clip (page box, white behind) only matters while the raster is CSS-rotated; it is not an isolated group */}
        <div className="page-raster" style={{ width: box.w, height: box.h }}>
          <canvas ref={canvasRef} className="page-canvas"
            style={{ width: raster.w, height: raster.h, transform: rasterM ? cssMat(rasterM) : undefined }} />
        </div>
        <TextLayer rec={rec} live={mode === 'select' && !editing} hidden={!!preview} />
        <DecorLayer page={rec.id} w={box.w} h={box.h} />
        {!preview && pageHits.map(({ h, on }, i) => (
          <div key={i} className={'search-hit' + (on ? ' on' : '')} style={{ left: h.x, top: h.y, width: h.w, height: h.h }} />
        ))}
        {objs.map((o) => (preview ? <PreviewObj key={o.id} o={o} m={preview.m} /> : (
          <ObjView key={o.id} o={o} editing={editing === o.id}
            live={mode === 'select' || ((mode === 'text' || mode === 'edittext') && o.type === 'text')} />
        )))}
        {widgets.map((wd, i) => (
          <FormWidget key={i} wd={preview ? shiftRect(wd, preview.m) : wd} value={forms[wd.key]} rot={pageRot} group={rec.id + ':' + wd.key} />
        ))}
        {preview && <div className="skew-grid" />}
        {draft && <ObjView o={draft} live={false} editing={false} />}
        {cropBox && (
          <div className="crop-clip">
            <div className="crop-box" style={{ left: cropBox.x, top: cropBox.y, width: cropBox.w, height: cropBox.h }} />
          </div>
        )}
        {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        {selObj && !preview && <Chrome o={selObj} editing={editing === selObj.id} />}
        {!preview && <AnnotFrame rec={rec} />}
        {group.length > 0 && !preview && <GroupChrome objs={group} handles={whole && mode === 'select'} />}
      </div>
    </div>
  );
});

/** An object at the place a pending deskew would move it to. Text is shifted with CSS rather than re-laid out
 *  from a moved copy: TextObj writes its measured box back to the document, which must not see preview coords. */
function PreviewObj({ o, m }: { o: Obj; m: Mat }) {
  const q = skewObj(o, m);
  if (o.type !== 'text') return <ObjView o={q} live={false} editing={false} />;
  return (
    <div className="pv-shift" style={{ transform: `translate(${q.x - o.x}px, ${q.y - o.y}px)` }}>
      <ObjView o={o} live={false} editing={false} />
    </div>
  );
}

/** Several selected objects, this page's share of them: a thin outline per object and, when this page holds two or
 *  more, one dashed outline round them. `handles` (the whole selection is on this page): eight handles on that
 *  outline scale the group (a selection spanning pages has none: resizing is geometric within one page). */
function GroupChrome({ objs, handles }: { objs: Obj[]; handles: boolean }) {
  const g = groupBox(objs);
  return (
    <>
      {objs.map((o) => <div key={o.id} className="sel-member" style={{ left: o.x, top: o.y, width: o.w, height: o.h }} />)}
      {objs.length > 1 && (
        <div className="sel-group" style={{ left: g.x, top: g.y, width: g.w, height: g.h }}>
          {handles && <div className="sel-ghandles">{HANDLES.map((h) => <div key={h} className={'sel-handle h-' + h} data-ghandle={h} />)}</div>}
        </div>
      )}
    </>
  );
}

/** Selection outline + handles. */
function Chrome({ o, editing }: { o: Obj; editing: boolean }) {
  if (isLine(o.type) && o.pts) {
    const [x1, y1, x2, y2] = o.pts;
    return (
      <>
        <div className="sel-handle" data-handle="p1" style={{ left: x1, top: y1 }} />
        <div className="sel-handle" data-handle="p2" style={{ left: x2, top: y2 }} />
      </>
    );
  }
  const box = o.type !== 'text' && o.type !== 'note';
  return (
    <div className={'sel-box' + (editing ? ' editing' : '') + (hasPts(o.type) ? ' thin' : '')}
      style={{ left: o.x, top: o.y, width: o.w, height: o.h }}>
      {box && HANDLES.map((h) => <div key={h} className={'sel-handle h-' + h} data-handle={h} />)}
    </div>
  );
}

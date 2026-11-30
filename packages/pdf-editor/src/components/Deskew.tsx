import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { closeDeskew, deskewAll, deskewAngleAll, deskewApply, deskewDetect, straightenAngle } from '../actions';
import { drawnTilt, SKEW_MAX } from '../ops';
import { formatPageRanges } from '../ranges';
import { skewOf } from '../pdf';
import { getState, setUI, useStore } from '../store';
import { Icon } from '@inkvero/core/Icon';

const SLIDER_MAX = 15;
const round1 = (v: number) => Math.round(v * 10) / 10;
const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
const fmt = (v: number) => (Math.round(v * 10) / 10).toFixed(1);
const deg = (v: number) => `${Math.abs(round1(v)).toFixed(1)}°`;

/** Read an angle typed with a decimal point or comma and any of the usual minus signs. */
const parse = (t: string) => parseFloat(t.trim().replace(',', '.').replace(/^[\u2212\u2013]/, '-'));

/** Preview an angle. The preview carries the page-box choice (PageRec.grow) so the page shows the box Apply would
 *  give; without `grow` the choice of the preview on show is kept. */
const preview = (page: string, angle: number, grow?: boolean) => {
  const g = grow ?? (getState().ui.skewPreview?.page === page && !!getState().ui.skewPreview?.grow);
  setUI({ skewPreview: { page, angle, ...(g && { grow: true }) } });
};
/** Shortest line (CSS pixels on screen) the draw gesture accepts: a short line gives a coarse angle. */
const DRAW_MIN = 40;

/** The page the panel works on: the current page, else the first. */
function useTarget() {
  const pages = useStore((s) => s.doc.pages);
  const cur = useStore((s) => s.ui.cur);
  return pages.find((p) => p.id === cur) ?? pages[0];
}

/** Panel shown while the deskew tool is active. Mounting starts detection; unmounting drops the preview. */
export function Deskew() {
  const rec = useTarget();
  const id = rec?.id;
  const stored = rec ? skewOf(rec) : 0;
  const pv = useStore((s) => s.ui.skewPreview);
  const busy = useStore((s) => s.ui.busy !== '');
  /** Outcome of the last detection (or bulk run) and the page it belongs to. Until there is one for the
   *  page on show, the panel is "looking". */
  const [result, setResult] = useState<{ page: string; message: string; found: { tilt: number; target: number } | null; bulk?: boolean } | null>(null);
  const [again, setAgain] = useState(false); // "Detect again" is running
  const run = useRef(0);

  const angle = pv && pv.page === id ? pv.angle : stored;
  /** What the user is typing in the number box; null shows the current angle. */
  const [text, setText] = useState<string | null>(null);
  /** Keep the page size and clip the corners (false), or grow the page box to keep them (true). */
  const [grow, setGrow] = useState(false);
  /** The draw-a-line gesture is armed on the current page. */
  const [drawing, setDrawing] = useState(false);
  // On a new page: its own box choice (a grown page stays grown unless changed here), and no gesture armed.
  const [synced, setSynced] = useState<string | undefined>(undefined);
  if (id && synced !== id) { setSynced(id); setGrow(!!rec.grow); setDrawing(false); }

  const detect = async (page: string, stale: () => boolean) => {
    const before = getState().doc.pages.find((p) => p.id === page);
    if (before) preview(page, skewOf(before), grow);
    const est = await deskewDetect(page);
    if (stale()) return; // retargeted, closed, or overtaken by a manual choice
    const now = getState().doc.pages.find((p) => p.id === page);
    if (!now) return;
    const done = (message: string, found: { tilt: number; target: number } | null = null) => {
      preview(page, found ? found.target : skewOf(now));
      setResult({ page, message, found }); setAgain(false);
    };
    if (!est) return done('Could not check this page. Set the angle by hand.');
    if (!est.ok) {
      const why = est.reason === 'blank' ? 'This page looks blank.'
        : est.reason === 'dense' ? 'This page is too full or busy to measure.'
          : est.reason === 'edge' ? 'The tilt on this page is too large or too uncertain to trust.'
            : 'No clear tilt found on this page.';
      return done(`${why} Set the angle by hand.`);
    }
    if (Math.abs(est.angle) < 0.1) return done('This page already looks straight.');
    done('', { tilt: est.angle, target: straightenAngle(now, est) });
  };

  // Retarget whenever the page changes (and on open); drop the old preview on the way out.
  useEffect(() => {
    if (!id) return;
    let gone = false;
    const my = ++run.current;
    void detect(id, () => gone || my !== run.current);
    return () => {
      gone = true;
      if (getState().ui.skewPreview) setUI({ skewPreview: null });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // The document may have been closed or replaced.
  if (!rec || !id) return null;

  const mine = result && result.page === id ? result : null;
  const detecting = again || !mine;
  const set = (v: number) => {
    if (!Number.isFinite(v)) return;
    run.current++; setAgain(false); // a manual choice wins over a detection still running
    if (!mine) setResult({ page: id, message: '', found: null });
    preview(id, clamp(round1(v), SKEW_MAX), grow);
  };
  const redetect = () => {
    const my = ++run.current;
    setAgain(true);
    void detect(id, () => my !== run.current);
  };
  const apply = () => { deskewApply(id, angle, grow); setUI({ tool: 'select' }); };
  const pickGrow = (v: boolean) => { setGrow(v); preview(id, angle, v); };
  const list = (n: number[]) => `${n.length === 1 ? 'page' : 'pages'} ${formatPageRanges(n).replace(/,/g, ', ')}`;
  const allAngle = () => {
    run.current++; setAgain(false);
    const others = getState().doc.pages.filter((p) => p.id !== id && skewOf(p) !== 0).length;
    const r = deskewAngleAll(id, angle, grow);
    const now = getState().doc.pages.find((p) => p.id === id);
    if (now) preview(id, skewOf(now), grow);
    const by = `${r.delta < 0 ? '−' : ''}${deg(r.delta)}`;
    setResult({
      page: id, found: null, bulk: true,
      message: !r.changed ? 'Nothing to change.'
        : `Turned ${r.changed} of ${r.total} ${r.total === 1 ? 'page' : 'pages'} by ${by}`
          + (others ? ', on top of the straightening they already had.' : '.')
          + (r.capped.length ? ` ${list(r.capped)[0].toUpperCase()}${list(r.capped).slice(1)} stopped at the ${SKEW_MAX}° limit.` : '')
          + (grow ? ' Pages grown to keep their corners.' : ''),
    });
  };
  const drawn = (dx: number, dy: number) => {
    if (Math.hypot(dx, dy) < DRAW_MIN) {
      setResult({ page: id, found: null, message: `That line is too short to measure: draw at least ${DRAW_MIN} pixels along the text.` });
      return false;
    }
    const t = drawnTilt(dx, dy), next = clamp(round1(angle - t.tilt), SKEW_MAX);
    set(next);
    setResult({
      page: id, found: null,
      message: Math.abs(t.tilt) < 0.05 ? `The line you drew is already ${t.vertical ? 'upright' : 'level'}.`
        : `The line you drew is ${deg(t.tilt)} off ${t.vertical ? 'upright' : 'level'}${round1(angle - t.tilt) !== next ? ` (limited to ${SKEW_MAX}°)` : ''}.`,
    });
    setDrawing(false);
    return true;
  };
  const all = async () => {
    run.current++; setAgain(false); setDrawing(false);
    const r = await deskewAll();
    if (getState().ui.tool !== 'deskew') return;
    const now = getState().doc.pages.find((p) => p.id === id);
    if (now) preview(id, skewOf(now), grow);
    setResult({
      page: id, found: null, bulk: true,
      message: `Straightened ${r.done} of ${r.total} ${r.total === 1 ? 'page' : 'pages'}.`
        + (r.straight.length ? ` Already straight: ${list(r.straight)}.` : '')
        + (r.unclear.length ? ` Could not be measured: ${list(r.unclear)}.` : ''),
    });
  };
  const disabled = busy || detecting;
  // The status line follows the angle on show, so it stays true after the slider is moved.
  const hit = mine?.found, message = mine?.message ?? '';
  const status = drawing ? 'Press and drag along a line of text that should be level (or along an upright edge). Esc cancels.'
    : detecting ? 'Looking for a tilt…'
    : hit ? (round1(angle) === round1(hit.target)
      ? `Detected a ${deg(hit.tilt)} tilt. Previewing the straightened page.`
      : `Detected a ${deg(hit.tilt)} tilt, which ${fmt(hit.target)}° would straighten. Previewing ${fmt(angle)}° instead.`)
      : message && !mine?.bulk && round1(angle) !== round1(stored) ? `${message} Previewing ${fmt(angle)}°.` : message;
  const growChanged = angle !== 0 && grow !== !!rec.grow;

  return (
    <div
      className="ui-deskew" role="dialog" aria-label="Deskew"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDeskew(); } }}
    >
      <header>
        <span>Deskew</span>
        <button className="ui-btn icon small" title="Close (Esc)" aria-label="Close" onClick={closeDeskew}><Icon name="close" size={14} /></button>
      </header>
      <p role="status">{status}</p>
      <div className="ui-deskew-row">
        <input
          type="range" aria-label="Angle in degrees" min={-SLIDER_MAX} max={SLIDER_MAX} step={0.1}
          value={clamp(angle, SLIDER_MAX)} disabled={busy} onChange={(e) => set(parseFloat(e.target.value))}
        />
        <button className="ui-btn icon small" title="Nudge back 0.1°" aria-label="Decrease angle by 0.1 degrees" disabled={busy || angle <= -SKEW_MAX} onClick={() => set(angle - 0.1)}>−</button>
        <button className="ui-btn icon small" title="Nudge forward 0.1°" aria-label="Increase angle by 0.1 degrees" disabled={busy || angle >= SKEW_MAX} onClick={() => set(angle + 0.1)}>+</button>
      </div>
      <label className="ui-deskew-row">
        <span className="ui-muted" style={{ flex: 1 }}>Angle (degrees, clockwise)</span>
        <input
          className="ui-input" type="text" inputMode="decimal" autoComplete="off" spellCheck={false} disabled={busy}
          // A text box, not type="number": that one shows a decimal comma in some locales while the rest of
          // the panel uses a point. Either is accepted when typed.
          value={text ?? fmt(angle)} onChange={(e) => { setText(e.target.value); set(parse(e.target.value)); }}
          onFocus={(e) => e.target.select()} onBlur={() => setText(null)}
          onKeyDown={(e) => {
            const d = e.key === 'ArrowUp' ? 0.1 : e.key === 'ArrowDown' ? -0.1 : 0;
            if (d) { e.preventDefault(); setText(null); set(angle + d); } else if (e.key === 'Enter') setText(null);
          }}
        />
      </label>
      <button
        className={'ui-btn outline' + (drawing ? ' active' : '')} aria-pressed={drawing} disabled={busy}
        title="Drag along a line of text on the page; the angle that makes it level goes into the box"
        onClick={() => { run.current++; setAgain(false); if (!mine) setResult({ page: id, message: '', found: null }); setDrawing(!drawing); }}
      >{drawing ? 'Drawing… (Esc cancels)' : 'Draw along a line of text'}</button>
      <div className="ui-deskew-choice" role="radiogroup" aria-label="Page size">
        <label><input type="radio" name="deskew-grow" checked={!grow} disabled={busy} onChange={() => pickGrow(false)} /> Keep page size (clip corners)</label>
        <label><input type="radio" name="deskew-grow" checked={grow} disabled={busy} onChange={() => pickGrow(true)} /> Grow the page to keep everything</label>
      </div>
      <div className="ui-deskew-actions">
        <button className="ui-btn primary" disabled={disabled || (angle === stored && !growChanged)} onClick={apply}>Apply</button>
        <button className="ui-btn outline" onClick={closeDeskew}>Cancel</button>
        <button className="ui-btn outline" disabled={disabled} onClick={redetect}>Detect again</button>
        <button className="ui-btn outline" disabled={disabled || stored === 0} onClick={() => set(0)} title="Set the angle to 0; Apply to remove the straightening">Reset to 0</button>
      </div>
      <hr />
      <div className="ui-deskew-actions">
        <button className="ui-btn outline" disabled={disabled} onClick={() => void all()}>Straighten all pages</button>
        <button
          className="ui-btn outline" disabled={disabled || (round1(angle - stored) === 0 && grow === !!rec.grow)} onClick={allAngle}
          title={`Turn every page by ${fmt(angle - stored)}° (the change shown on this page), on top of any straightening it has`}
        >Apply this angle to all pages</button>
      </div>
      {drawing && <DrawLine page={id} angle={angle} onDone={drawn} onCancel={() => setDrawing(false)} />}
    </div>
  );
}

/** The draw-a-line gesture: a layer over the page (in its element, so the viewer still scrolls) that takes one
 *  press-drag-release in screen pixels. Screen space is display space times the zoom, so the angle is the one
 *  shown, preview included; `onDone` returns false to stay armed (too short). Esc cancels. */
function DrawLine({ page, angle, onDone, onCancel }: {
  page: string; angle: number; onDone: (dx: number, dy: number) => boolean; onCancel: () => void;
}) {
  const [line, setLine] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const host = document.getElementById('page-' + page);
  const cancel = useRef(onCancel);
  useEffect(() => { cancel.current = onCancel; });
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); e.stopImmediatePropagation();
      cancel.current();
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, []);
  if (!host) return null;
  const at = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const dx = line ? line.x1 - line.x0 : 0, dy = line ? line.y1 - line.y0 : 0;
  const long = Math.hypot(dx, dy) >= DRAW_MIN;
  const t = drawnTilt(dx, dy), next = clamp(round1(angle - t.tilt), SKEW_MAX);
  return createPortal(
    <div
      className="deskew-draw" data-ui
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = at(e);
        setLine({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      }}
      onPointerMove={(e) => { if (line) { const p = at(e); setLine({ ...line, x1: p.x, y1: p.y }); } }}
      onPointerUp={(e) => {
        if (!line) return;
        const p = at(e);
        setLine(null);
        onDone(p.x - line.x0, p.y - line.y0);
      }}
      onPointerCancel={() => setLine(null)}
    >
      {line && (
        <svg aria-hidden="true">
          <line x1={line.x0} y1={line.y0} x2={line.x1} y2={line.y1} className={long ? '' : 'short'} />
          <text x={line.x1 + 10} y={line.y1 - 10}>
            {long ? `${t.vertical ? 'Upright' : 'Level'}: ${fmt(next)}°` : 'Keep drawing…'}
          </text>
        </svg>
      )}
    </div>,
    host,
  );
}

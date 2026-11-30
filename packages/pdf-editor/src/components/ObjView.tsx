import { displayText, knownFont, scanFonts } from '../pdftext';
import type { FontInfo } from '../pdftext';
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { arrowHead, GLYPH_STROKE, GLYPHS, hasPts, localSize } from '../geom';
import { abandonObj, checkpoint, getState, setDoc, setUI, updateObj, useStore } from '../store';
import { strokeHit } from '../touch';
import type { FontName, Obj } from '../types';
import { CSS_FONT, lineStep, NOTE_SIZE, TEXT_LINE, TEXT_PAD } from '../types';
import { docCan, editFamily, fontsLoaded, knownFace, runFamily, runKerning, textRuns } from '../fonts';
import { caretPath } from '../caret';
import { CalcValue } from './CalcValue';

/** A pending redaction mark: the content stays visible through a red hatch with a red outline. */
const REDACT_MARK = {
  background: 'repeating-linear-gradient(-45deg, rgba(217,45,32,.28) 0 3px, rgba(0,0,0,.12) 3px 8px)',
  outline: '2px solid #d92d20', outlineOffset: '-1px',
} as const;

/** Edit bookkeeping shared with PageView. An object id in `fresh` was just created by a gesture that
 *  already took the undo checkpoint, so its first edit must not take another one. */
// eslint-disable-next-line react/only-export-components
export const editState = { fresh: '' };

/** Take one undo checkpoint per edit (from opening an editor to closing it), lazily on the first actual change. */
function useEditSnap(id: string, editing: boolean) {
  const taken = useRef(false);
  useLayoutEffect(() => { if (editing) taken.current = editState.fresh === id; }, [editing, id]);
  return () => {
    if (taken.current) return;
    taken.current = true;
    checkpoint();
  };
}

const stopKeys = (e: React.KeyboardEvent<HTMLElement>) => {
  e.stopPropagation(); // keep shell shortcuts (Delete, arrows, Ctrl+Z) away from the editor
  if (e.key === 'Escape') e.currentTarget.blur();
};

/** Content box of size localSize(o), centred on the bbox and rotated by o.rot. */
function Local({ o, children, style }: { o: Obj; children: ReactNode; style?: CSSProperties }) {
  const { lw, lh } = localSize(o);
  return (
    <div className="obj-local" style={{
      left: (o.w - lw) / 2, top: (o.h - lh) / 2, width: lw, height: lh,
      transform: o.rot ? `rotate(${o.rot}deg)` : undefined, ...style,
    }}>{children}</div>
  );
}

/** A piece of the displayed text: `face` absent = a plain text node in the object's own font, else a span in
 *  that fallback face. */
interface Piece { text: string; face?: FontName }
/** The text as the export sets it (fonts.ts textRuns), line by line: runs in the object's own font (the document
 *  font, shown in its own terms since pdf.js may keep its glyphs at private code points) as text, the others as
 *  spans. `pending`: the document font's glyphs are not known yet, show the text as typed. */
function pieces(o: Obj, doc: FontInfo | null, pending: boolean): Piece[] {
  const text = (o.text ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' '); // as export.ts textLines
  if (pending) return text ? [{ text }] : [];
  const out: Piece[] = [];
  const add = (t: string, face?: FontName) => {
    const last = out[out.length - 1];
    if (last && last.face === face) last.text += t; else out.push(face ? { text: t, face } : { text: t });
  };
  const own = doc ? null : knownFace(o.font);
  text.split('\n').forEach((line, i) => {
    if (i) add('\n');
    for (const r of textRuns(o.font, line, doc ? (ch) => docCan(doc, ch) : undefined)) {
      if (r.face === own) add(r.face === null && doc ? displayText(doc, r.text) ?? r.text : r.text);
      else add(r.text, r.face!);
    }
  });
  return out;
}

function TextObj({ o, editing }: { o: Obj; editing: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const snap = useEditSnap(o.id, editing);
  const wasEditing = useRef(false);
  const shownKey = useRef<string | null>(null); // what the DOM shows while not editing
  // A web font that finishes loading changes the text's size: render again, so the effect below measures again.
  useSyncExternalStore(fontsLoaded.subscribe, fontsLoaded.get, fontsLoaded.get);
  // Which letters a document font has comes from a scan of its source (already done when replace.ts made the
  // object; not after a restore): start one if needed and show the result when it is in.
  const pfSrc = o.pf?.src, pfKey = o.pf?.key;
  const fi = pfSrc !== undefined && pfKey !== undefined ? knownFont(pfSrc, pfKey) ?? null : null;
  const [scanned, setScanned] = useState('');
  const scanKey = pfSrc !== undefined ? `${pfSrc}:${pfKey}` : '';
  useEffect(() => {
    if (pfSrc === undefined || fi) return;
    let live = true;
    const done = () => { if (live) setScanned(`${pfSrc}:${pfKey}`); };
    scanFonts(pfSrc).then(done, done);
    return () => { live = false; };
  }, [pfSrc, pfKey, fi]);
  // Not known yet: as typed, in the document font. Known to be missing: as the export does, in `font` alone.
  const pending = !!o.pf && !fi && scanned !== scanKey;
  const inDoc = !!o.pf && (!!fi || pending);

  useLayoutEffect(() => {
    const el = ref.current!;
    if (!editing) {
      // Every run in its face, as the export sets it. Fallback runs are spans with line-height 0, so a face with
      // other vertical metrics cannot make the line taller or move the baseline: the line box is the object's own.
      const ps = pieces(o, fi, pending);
      const key = JSON.stringify([ps, inDoc && runFamily(o, null), o.font]);
      if (shownKey.current !== key) {
        el.replaceChildren(...ps.map((p) => {
          if (!p.face) return document.createTextNode(p.text);
          const s = document.createElement('span');
          s.textContent = p.text;
          s.style.fontFamily = runFamily(o, p.face);
          s.style.fontKerning = runKerning(o, p.face);
          s.style.lineHeight = '0';
          return s;
        }));
        shownKey.current = key;
      }
    } else if (!wasEditing.current) {
      // entering edit mode: hand the DOM the current text (plain: while typing the browser picks each letter's face
      // from the one family list, editFamily), focus, caret at the end
      shownKey.current = null;
      el.textContent = o.text ?? '';
      el.focus({ preventScroll: true });
      const r = document.createRange();
      r.selectNodeContents(el); r.collapse(false);
      const s = window.getSelection();
      s?.removeAllRanges(); s?.addRange(r);
    }
    if (wasEditing.current && !editing && !(o.text ?? '').trim()) {
      // edit ended without a blur (focus was in the properties bar): drop a text box left empty
      wasEditing.current = false;
      abandonObj(o.id);
      if (getState().ui.sel === o.id) setUI({ sel: null });
      return;
    }
    wasEditing.current = editing;
    // measure (offset* ignore the zoom transform and our own rotation)
    const lw = el.offsetWidth, lh = el.offsetHeight;
    const rot = ((o.rot % 360) + 360) % 360;
    const W = rot % 180 ? lh : lw, H = rot % 180 ? lw : lh;
    if (Math.abs(W - o.w) > 0.5 || Math.abs(H - o.h) > 0.5) {
      // keep the corner where the text starts fixed (top-left of the local box, after rotation)
      const x = rot === 90 || rot === 180 ? o.x + o.w - W : o.x;
      const y = rot === 180 || rot === 270 ? o.y + o.h - H : o.y;
      setDoc((d) => ({ ...d, objs: d.objs.map((v) => (v.id === o.id ? { ...v, x, y, w: W, h: H } : v)) }), false);
    }
  });

  // The object's own font sets the line box and the baseline (types.ts baselineAt); fallback runs are spans.
  const style: CSSProperties = {
    left: o.w / 2, top: o.h / 2,
    transform: `translate(-50%, -50%)${o.rot ? ` rotate(${o.rot}deg)` : ''}`,
    // A document font is a single face: never let the browser fake a bold or slanted version of it.
    fontFamily: editing ? editFamily(o, inDoc) : inDoc ? runFamily(o, null) : CSS_FONT[knownFace(o.font)], fontSynthesis: o.pf ? 'none' : undefined,
    // The export places an embedded face's glyphs by their advance widths alone.
    fontKerning: runKerning(o, null) === 'auto' ? undefined : 'none',
    // lineGap: line-height in px; the box top stays, the half-leading (and so the first baseline) follows it
    fontSize: o.size, lineHeight: o.lineGap === undefined ? TEXT_LINE : `${o.lineGap}px`,
    fontWeight: o.bold ? 700 : 400, fontStyle: o.italic ? 'italic' : 'normal',
    padding: `${TEXT_PAD.y}px ${TEXT_PAD.x}px`, color: o.color,
    minHeight: lineStep(o) + 2 * TEXT_PAD.y,
  };
  return (
    <div
      ref={ref}
      className={'obj-text' + (editing ? ' editing' : '')}
      style={style}
      data-ui={editing ? '' : undefined}
      contentEditable={editing ? 'plaintext-only' : undefined}
      suppressContentEditableWarning
      spellCheck={false}
      onInput={(e) => {
        snap();
        const text = e.currentTarget.textContent ?? '';
        setDoc((d) => ({ ...d, objs: d.objs.map((v) => (v.id === o.id ? { ...v, text } : v)) }));
      }}
      onKeyDown={editing ? stopKeys : undefined}
      onBlur={editing ? (e) => {
        // Focus moving to the properties bar (font, size, colour) is still part of this edit.
        if ((e.relatedTarget as HTMLElement | null)?.closest?.('.ui-props')) return;
        if (editState.fresh === o.id) editState.fresh = '';
        if (getState().ui.editing === o.id) setUI({ editing: null });
        const cur = getState().doc.objs.find((v) => v.id === o.id);
        if (cur && !(cur.text ?? '').trim()) {
          abandonObj(o.id);
          if (getState().ui.sel === o.id) setUI({ sel: null });
        }
      } : undefined}
    />
  );
}

function NoteObj({ o, editing }: { o: Obj; editing: boolean }) {
  const snap = useEditSnap(o.id, editing);
  const s = NOTE_SIZE;
  return (
    <>
      {o.type === 'caret' ? <svg className="obj-svg" width={o.w} height={o.h}><path d={caretPath(o.w, o.h)} fill={o.color} /></svg> : (
      <svg className="obj-svg" width={o.w} height={o.h} viewBox={`0 0 ${s} ${s}`} preserveAspectRatio="none">
        <path d={`M2 2 H${s - 2} V${s - 8} L${s - 8} ${s - 2} H2 Z`} fill={o.color} stroke="rgba(0,0,0,.45)" strokeWidth="1" />
        <path d={`M${s - 2} ${s - 8} H${s - 8} V${s - 2}`} fill="rgba(0,0,0,.18)" stroke="rgba(0,0,0,.45)" strokeWidth="1" />
        <path d={`M6 7 H${s - 6} M6 11 H${s - 6} M6 15 H${s - 11}`} stroke="rgba(0,0,0,.55)" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
      )}
      {editing && (
        <textarea
          className="note-pop"
          data-ui=""
          autoFocus
          placeholder="Add a comment…"
          style={{ left: o.w + 6, top: 0 }}
          value={o.text ?? ''}
          onChange={(e) => { snap(); updateObj(o.id, { text: e.target.value }); }}
          onKeyDown={stopKeys}
          onBlur={() => {
            if (editState.fresh === o.id) editState.fresh = '';
            if (getState().ui.editing === o.id) setUI({ editing: null });
          }}
        />
      )}
    </>
  );
}

/** Some pointer of the device is a finger (read once: it does not change while the page is open). */
const COARSE = typeof window !== 'undefined' && !!window.matchMedia?.('(any-pointer: coarse)').matches;

function PtsObj({ o }: { o: Obj }) {
  const pts = o.pts ?? [];
  const s = o.stroke;
  // the invisible stroke that picks it: wider under a finger, whatever the zoom (touch.ts strokeHit)
  const zoom = useStore((st) => (COARSE ? st.ui.zoom : 1));
  const hitW = strokeHit(s, zoom, COARSE);
  let body: ReactNode, hit: ReactNode;
  if (o.type === 'freehand') {
    const p = (pts.length === 2 ? [...pts, ...pts] : pts).join(' ');
    body = <polyline points={p} fill="none" stroke={o.color} strokeWidth={s} strokeLinecap="round" strokeLinejoin="round" />;
    hit = <polyline className="hit" points={p} fill="none" stroke="transparent" strokeWidth={hitW} strokeLinecap="round" strokeLinejoin="round" />;
  } else {
    const [x1, y1, x2, y2] = pts;
    hit = <line className="hit" x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={hitW} strokeLinecap="round" />;
    if (o.type === 'arrow') {
      const h = arrowHead(pts, s);
      body = (
        <>
          <line x1={x1} y1={y1} x2={h.base[0]} y2={h.base[1]} stroke={o.color} strokeWidth={s} strokeLinecap="round" />
          <polygon points={[h.tip, h.left, h.right].map((q) => q.join(',')).join(' ')} fill={o.color} />
        </>
      );
    } else {
      body = <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={o.color} strokeWidth={s} strokeLinecap="round" />;
    }
  }
  return (
    <svg className="obj-svg" width={Math.max(o.w, 1)} height={Math.max(o.h, 1)}>
      <g transform={`translate(${-o.x} ${-o.y})`}>{body}{hit}</g>
    </svg>
  );
}

function Check({ o }: { o: Obj }) {
  const { lw, lh } = localSize(o);
  const g = GLYPHS[o.glyph ?? 'check'];
  const m = Math.min(lw, lh);
  return (
    <Local o={o}>
      <svg className="obj-svg" width={lw} height={lh}>
        {g.lines?.map((l, i) => (
          <polyline key={i} points={l.map((v, j) => v * (j % 2 ? lh : lw)).join(' ')} fill="none" stroke={o.color}
            strokeWidth={GLYPH_STROKE * m} strokeLinecap="round" strokeLinejoin="round" />
        ))}
        {g.dot && <circle cx={g.dot[0] * lw} cy={g.dot[1] * lh} r={g.dot[2] * m} fill={o.color} />}
      </svg>
    </Local>
  );
}

function Body({ o, editing }: { o: Obj; editing: boolean }) {
  const s = o.stroke;
  switch (o.type) {
    case 'text': return <TextObj o={o} editing={editing} />;
    case 'note': case 'caret': return <NoteObj o={o} editing={editing} />;
    case 'line': case 'arrow': case 'freehand': return <PtsObj o={o} />;
    case 'check': return <Check o={o} />;
    case 'whiteout': return <div className="obj-fill" style={{ background: o.fill || '#ffffff' }} />;
    case 'redact': return <div className="obj-fill" style={REDACT_MARK} title="To be redacted" />;
    case 'highlight': return <div className="obj-fill" style={{ background: o.color, opacity: 0.4 }} />;
    case 'image': {
      const { lw, lh } = localSize(o);
      return <Local o={o}><img src={o.src} alt="" draggable={false} width={lw} height={lh} /></Local>;
    }
    case 'rect': case 'ellipse': {
      // stroke sits inside the bbox (centred on an edge inset by stroke/2)
      const fill = o.fill || 'none', stroke = s > 0 ? o.color : 'none';
      const iw = Math.max(0, o.w - s), ih = Math.max(0, o.h - s);
      return (
        <svg className="obj-svg" width={o.w} height={o.h}>
          {o.type === 'rect'
            ? <rect x={s / 2} y={s / 2} width={iw} height={ih} fill={fill} stroke={stroke} strokeWidth={s} />
            : <ellipse cx={o.w / 2} cy={o.h / 2} rx={iw / 2} ry={ih / 2} fill={fill} stroke={stroke} strokeWidth={s} />}
        </svg>
      );
    }
    case 'underline': case 'strike': {
      const y = o.type === 'underline' ? o.h - s / 2 : o.h / 2;
      return (
        <svg className="obj-svg" width={o.w} height={o.h}>
          <line x1={0} y1={y} x2={o.w} y2={y} stroke={o.color} strokeWidth={s} />
        </svg>
      );
    }
    case 'link':
      return <div className="obj-link" title={o.text ? `Link: ${o.text}` : 'Link (no target yet)'} />;
    case 'field': {
      const round = o.kind === 'radio';
      return (
        <div className={'obj-field' + (round ? ' round' : '')} title={`${o.kind} field “${o.name}”`}
          style={{ fontSize: Math.max(5, Math.min(11, o.h * 0.55)) }}>
          {o.kind === 'checkbox' || o.kind === 'radio' ? '' : <span>{o.kind} · {o.name}{o.calc && <CalcValue name={o.name} />}</span>}
        </div>
      );
    }
  }
}

/** One object, drawn at scale 1 in display space. `live` = takes pointer events. */
export const ObjView = memo(function ObjView({ o, live, editing }: { o: Obj; live: boolean; editing: boolean }) {
  const cls = 'obj obj-' + o.type + (live ? ' live' : '') + (hasPts(o.type) ? ' pts' : '') + (editing ? ' is-editing' : '');
  return (
    <div className={cls} data-obj={o.id} style={{ left: o.x, top: o.y, width: o.w, height: o.h }}
      title={(o.type === 'note' || o.type === 'caret') && !editing ? o.text || undefined : undefined}>
      <Body o={o} editing={editing} />
    </div>
  );
});

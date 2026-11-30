import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { notify } from '../actions';
import { passwordRequest } from '../passwordPrompt';
import {
  availableFaces, deleteSignature, fitWithin, loadSignatures, pressureOf, saveSignature, signatureStorage,
  paperWhite, removeBackground, SIGNATURE_CAP, smoothStroke, strokeSegments, tightCrop, WHITE, WHITE_MIN,
  type Face, type Signature, type StrokePoint,
} from '../signature';
import { padPointer } from '../touch';
import { closeSignature, placeSignature, signatureOpen, subscribeSignature } from '../signatureActions';
import { uid, useStore } from '../store';
import { Icon } from '@inkvero/core/Icon';

type Mode = 'draw' | 'type' | 'image';
const MODES: { mode: Mode; label: string }[] = [
  { mode: 'draw', label: 'Draw' }, { mode: 'type', label: 'Type' }, { mode: 'image', label: 'Image' },
];
const INKS = [{ color: '#111111', label: 'Black' }, { color: '#14286e', label: 'Dark blue' }];
const PAD = { w: 520, h: 180, scale: 3 }; // the drawing pad: its own units, and canvas pixels per unit
const MAX_OUT = { w: 1200, h: 600 };      // pixels of a finished signature: sharp at several times its placed size
const TYPE_SIZE = 144;

// ---- canvases -> signature --------------------------------------------------
function canvasOf(w: number, h: number) {
  const el = document.createElement('canvas');
  el.width = w; el.height = h;
  const ctx = el.getContext('2d');
  if (!ctx) throw new Error('Could not draw the signature.');
  return { el, ctx };
}

/** Crop a canvas to what is visible on it and return that as a PNG; null when it is blank. `white`: the paper
 *  level to make transparent (signature.ts removeBackground), null to keep the background. */
function finish(source: HTMLCanvasElement, white: number | null = null): Signature | null {
  const image = source.getContext('2d')!.getImageData(0, 0, source.width, source.height);
  if (white !== null) removeBackground(image.data, white);
  const cut = tightCrop(image, 2);
  if (!cut) return null;
  const full = canvasOf(cut.width, cut.height);
  full.ctx.putImageData(new ImageData(cut.data as Uint8ClampedArray<ArrayBuffer>, cut.width, cut.height), 0, 0);
  const size = fitWithin(cut.width, cut.height, MAX_OUT.w, MAX_OUT.h);
  let out = full.el;
  if (size.w !== cut.width || size.h !== cut.height) {
    const small = canvasOf(size.w, size.h);
    small.ctx.imageSmoothingQuality = 'high';
    small.ctx.drawImage(full.el, 0, 0, size.w, size.h);
    out = small.el;
  }
  return { src: out.toDataURL('image/png'), ...size };
}

function paintStrokes(ctx: CanvasRenderingContext2D, strokes: StrokePoint[][], color: string, width: number) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(PAD.scale, 0, 0, PAD.scale, 0, 0);
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const stroke of strokes) {
    for (const s of strokeSegments(smoothStroke(stroke), width)) {
      ctx.lineWidth = s.w;
      ctx.beginPath();
      ctx.moveTo(s.x0, s.y0);
      ctx.quadraticCurveTo(s.cx, s.cy, s.x1, s.y1);
      ctx.stroke();
    }
  }
}

function drawnSignature(strokes: StrokePoint[][], color: string, width: number) {
  if (!strokes.length) return null;
  const { el, ctx } = canvasOf(PAD.w * PAD.scale, PAD.h * PAD.scale);
  paintStrokes(ctx, strokes, color, width);
  return finish(el);
}

function typedSignature(text: string, face: Face, color: string) {
  if (!text) return null;
  const font = `${TYPE_SIZE}px ${face.family}`;
  const probe = canvasOf(1, 1).ctx;
  probe.font = font;
  const m = probe.measureText(text);
  // script faces swing well outside their advance widths: leave a font size of room on every side, then crop
  const left = Math.ceil(m.actualBoundingBoxLeft) + TYPE_SIZE;
  const width = left + Math.ceil(Math.max(m.width, m.actualBoundingBoxRight)) + TYPE_SIZE;
  const { el, ctx } = canvasOf(width, TYPE_SIZE * 4);
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.fillText(text, left, TYPE_SIZE * 2.5);
  return finish(el);
}

/** The picture drawn once at working size, with its automatic paper level (signature.ts paperWhite). */
function pictureCanvas(img: HTMLImageElement) {
  const size = fitWithin(img.naturalWidth || 600, img.naturalHeight || 300, 2000, 2000);
  const { el, ctx } = canvasOf(size.w, size.h);
  ctx.drawImage(img, 0, 0, size.w, size.h);
  return { el, auto: paperWhite(ctx.getImageData(0, 0, size.w, size.h).data) };
}

function readImage(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`"${file.name}" is not an image this browser can read.`)); };
    img.src = url;
  });
}

const isImageFile = (f: File) => f.type.startsWith('image/');

// ---- the dialog -------------------------------------------------------------
/** The Signature tool's dialog: reuse a saved signature, or draw, type or import one. Nothing while closed. */
export function SignatureDialog() {
  const open = useSyncExternalStore(subscribeSignature, signatureOpen, signatureOpen);
  const hasDoc = useStore((s) => s.ui.name !== '');
  return open && hasDoc ? <Dialog /> : null;
}

function Dialog() {
  const [saved, setSaved] = useState(() => loadSignatures());
  const [canStore] = useState(() => signatureStorage() !== null);
  const [keep, setKeep] = useState(true);
  const [mode, setMode] = useState<Mode>('draw');
  const [ink, setInk] = useState(INKS[0].color);
  const [penWidth, setPenWidth] = useState(3);
  const [strokes, setStrokes] = useState<StrokePoint[][]>([]);
  const [name, setName] = useState('');
  const [faces] = useState(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    return availableFaces((font) => {
      if (!ctx) return 0;
      ctx.font = font;
      return ctx.measureText('mmmmmmmmmmlliWQ Signature').width;
    });
  });
  const [face, setFace] = useState(0);
  const [picture, setPicture] = useState<HTMLImageElement | null>(null);
  const [removeWhite, setRemoveWhite] = useState(true);
  const [level, setLevel] = useState<number | null>(null); // the paper level set with the slider; null = automatic
  const [problem, setProblem] = useState('');
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => { box.current?.focus(); }, []);

  const drawn = useMemo(() => {
    if (!picture) return null;
    try { return pictureCanvas(picture); } catch { return null; }
  }, [picture]);
  const white = level ?? drawn?.auto ?? WHITE;
  const processed = useMemo(() => {
    if (!drawn) return null;
    try { return finish(drawn.el, removeWhite ? white : null); } catch { return null; }
  }, [drawn, removeWhite, white]);

  const load = (file: File) => {
    setMode('image');
    setProblem('');
    readImage(file).then((img) => { setLevel(null); setPicture(img); }, (e: Error) => { setPicture(null); setProblem(e.message); });
  };

  // While the dialog is up, keys and pastes must not act on the document behind it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (passwordRequest() || (e.target instanceof Element && e.target.closest('[role="dialog"]'))) return;
      e.stopPropagation(); // the focus was lost to the page body
      if (e.key === 'Escape') { e.preventDefault(); closeSignature(); }
    };
    const onPaste = (e: ClipboardEvent) => {
      if (passwordRequest()) return;
      const file = Array.from(e.clipboardData?.files ?? []).find(isImageFile);
      const field = e.target instanceof Element && e.target.matches('input, textarea');
      if (!file && field) return;
      e.preventDefault(); // App.tsx leaves a handled paste alone
      if (file) load(file);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('paste', onPaste, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('paste', onPaste, true);
    };
  }, []);

  const ready = mode === 'draw' ? strokes.length > 0 : mode === 'type' ? name.trim() !== '' : processed !== null;

  const placeAndClose = (sig: Signature) => { placeSignature(sig); closeSignature(); };
  const submit = () => {
    if (!ready) return;
    let sig: Signature | null = null;
    try {
      sig = mode === 'draw' ? drawnSignature(strokes, ink, penWidth)
        : mode === 'type' ? typedSignature(name.trim(), faces[face], ink)
          : processed;
    } catch { /* reported below */ }
    if (!sig) { setProblem('Could not make a signature from this: nothing visible was left.'); return; }
    if (keep && canStore) {
      const { error } = saveSignature({ id: uid(), ...sig });
      if (error) {
        notify(error === 'full'
          ? 'The signature was placed but not saved: this browser’s storage is full. Delete a saved signature to make room.'
          : 'The signature was placed but not saved: this browser did not allow storing it.');
      }
    }
    placeAndClose(sig);
  };
  const remove = (id: string) => {
    const { list, error } = deleteSignature(id);
    setSaved(list);
    setProblem(error ? 'Could not delete it: this browser did not allow changing its storage.' : '');
    box.current?.focus(); // the button that had the focus is gone
  };

  return (
    <div
      className="ui-modal-backdrop"
      onPointerDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onDrop={(e) => {
        e.preventDefault(); e.stopPropagation();
        const file = Array.from(e.dataTransfer.files).find(isImageFile);
        if (file) load(file);
      }}
    >
      <form
        ref={box} tabIndex={-1} className="ui-sign" role="dialog" aria-modal="true" aria-label="Signature"
        onSubmit={(e) => { e.preventDefault(); submit(); }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') { e.preventDefault(); closeSignature(); }
          else if (e.key === 'Tab') keepFocus(e, e.currentTarget);
        }}
      >
        <header>
          <Icon name="signature" size={16} /><span>Signature</span>
          <button type="button" className="ui-btn icon small" title="Close" aria-label="Close" onClick={closeSignature}><Icon name="close" size={14} /></button>
        </header>
        <p className="ui-muted ui-sign-small">A picture of your signature placed on the page, not a certificate (digital) signature.</p>

        {saved.length > 0 && (
          <section aria-label="Saved signatures">
            <span className="ui-muted">Saved: click to place</span>
            <ul className="ui-sign-saved">
              {saved.map((s, i) => (
                <li key={s.id}>
                  <button type="button" className="ui-sign-use" title="Place this signature" onClick={() => placeAndClose(s)}>
                    <img src={s.src} alt={`Saved signature ${i + 1}`} draggable={false} />
                  </button>
                  <button type="button" className="ui-btn icon small danger" title="Delete this saved signature" aria-label={`Delete saved signature ${i + 1}`} onClick={() => remove(s.id)}><Icon name="trash" size={13} /></button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="ui-sign-modes" role="group" aria-label="Make a new signature">
          {MODES.map((m) => (
            <button key={m.mode} type="button" className="ui-btn toggle" aria-pressed={mode === m.mode} onClick={() => { setMode(m.mode); setProblem(''); }}>{m.label}</button>
          ))}
        </div>

        {mode === 'draw' && (
          <>
            <DrawPad strokes={strokes} onChange={setStrokes} color={ink} width={penWidth} />
            <div className="ui-sign-row">
              <Inks value={ink} onChange={setInk} />
              <label>
                <span className="ui-muted">Pen width</span>
                <input type="range" min={1} max={7} step={0.5} value={penWidth} onChange={(e) => setPenWidth(Number(e.target.value))} />
              </label>
              <button type="button" className="ui-btn outline" disabled={!strokes.length} onClick={() => setStrokes([])}>Clear</button>
            </div>
          </>
        )}

        {mode === 'type' && (
          <>
            <input
              className="ui-input ui-sign-name" aria-label="Your name" placeholder="Your name" autoFocus
              spellCheck={false} autoComplete="off" maxLength={60} value={name} onChange={(e) => setName(e.target.value)}
            />
            <div className="ui-sign-faces" role="radiogroup" aria-label="Style">
              {faces.map((f, i) => (
                <button key={f.label} type="button" role="radio" aria-checked={face === i} title={f.label} onClick={() => setFace(i)}>
                  <span style={{ fontFamily: f.family, color: ink }}>{name.trim() || 'Your name'}</span>
                </button>
              ))}
            </div>
            <div className="ui-sign-row"><Inks value={ink} onChange={setInk} /></div>
          </>
        )}

        {mode === 'image' && (
          <>
            <label className="ui-sign-preview" title="Choose a PNG or JPEG of your signature">
              <input
                type="file" accept="image/png,image/jpeg" aria-label="Choose an image of your signature"
                onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) load(file); }}
              />
              {processed
                ? <img src={processed.src} alt="Preview of the signature" draggable={false} />
                : <span className="ui-muted">{picture ? 'Nothing visible is left of this image.' : 'Choose or drop a PNG or JPEG of your signature'}</span>}
            </label>
            <div className="ui-sign-row">
              <label><input type="checkbox" checked={removeWhite} onChange={(e) => setRemoveWhite(e.target.checked)} />Remove background</label>
              {picture && removeWhite && (
                <label title="How much of the paper's tone is removed. Starts at the level found in the picture.">
                  <span className="ui-muted">Background</span>
                  {/* right = stronger: a lower paper level, so darker paper goes too */}
                  <input
                    type="range" aria-label="Background removal strength" min={0} max={255 - WHITE_MIN} step={1} value={255 - white}
                    onChange={(e) => setLevel(255 - Number(e.target.value))} onDoubleClick={() => setLevel(null)}
                  />
                </label>
              )}
              {picture && <span className="ui-muted ui-sign-small">Click the preview to choose another.</span>}
            </div>
          </>
        )}

        {problem && <p role="alert" className="ui-sign-problem">{problem}</p>}

        <label className="ui-sign-keep">
          <input type="checkbox" checked={keep && canStore} disabled={!canStore} onChange={(e) => setKeep(e.target.checked)} />
          Save for next time
        </label>
        <p className="ui-muted ui-sign-small">
          {canStore
            ? `Saved signatures stay in this browser on this computer, where anyone using this browser profile can see them. Up to ${SIGNATURE_CAP} are kept; the oldest makes way.`
            : 'This browser is blocking storage, so signatures cannot be saved here.'}
        </p>
        <div className="ui-sign-actions">
          <button type="button" className="ui-btn outline" onClick={closeSignature}>Cancel</button>
          <button type="submit" className="ui-btn primary" disabled={!ready}>Place signature</button>
        </div>
      </form>
    </div>
  );
}

/** Tab stays within the dialog. */
function keepFocus(e: React.KeyboardEvent, root: HTMLElement) {
  const all = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')];
  const first = all[0], last = all[all.length - 1], at = document.activeElement;
  if (e.shiftKey && (at === first || at === root)) { e.preventDefault(); last?.focus(); }
  else if (!e.shiftKey && at === last) { e.preventDefault(); first?.focus(); }
}

function Inks({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div className="ui-sign-inks" role="radiogroup" aria-label="Ink colour">
      {INKS.map((i) => (
        <button key={i.color} type="button" role="radio" aria-checked={value === i.color} aria-label={i.label} title={i.label} style={{ background: i.color }} onClick={() => onChange(i.color)} />
      ))}
    </div>
  );
}

/** Draw with mouse, pen or finger. One pointer at a time; the whole drawing takes the current colour and width. */
function DrawPad({ strokes, onChange, color, width }: {
  strokes: StrokePoint[][]; onChange: (next: StrokePoint[][]) => void; color: string; width: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<{ id: number; type: string; points: StrokePoint[] } | null>(null);
  const penSeen = useRef(false); // palm rejection (touch.ts padPointer): once a pen drew here, fingers do not
  const paint = () => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) paintStrokes(ctx, live.current ? [...strokes, live.current.points] : strokes, color, width);
  };
  useEffect(paint);

  const sample = (e: PointerEvent): StrokePoint => {
    const r = canvas.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * PAD.w,
      y: ((e.clientY - r.top) / r.height) * PAD.h,
      p: pressureOf(e.pointerType, e.pressure),
    };
  };
  const end = (e: React.PointerEvent) => {
    const s = live.current;
    if (!s || s.id !== e.pointerId) return;
    live.current = null;
    onChange([...strokes, s.points]);
  };

  return (
    <canvas
      ref={canvas} className="ui-sign-pad" width={PAD.w * PAD.scale} height={PAD.h * PAD.scale}
      role="img" aria-label="Draw your signature here"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const act = padPointer(live.current?.type ?? null, e.pointerType, penSeen.current);
        if (act === 'ignore') return;
        e.preventDefault();
        if (e.pointerType === 'pen') penSeen.current = true;
        // 'replace': a pen came down while a finger (the palm, most likely) was drawing: that stroke is dropped
        const old = act === 'replace' ? live.current?.id : undefined;
        live.current = { id: e.pointerId, type: e.pointerType, points: [sample(e.nativeEvent)] };
        if (old !== undefined && e.currentTarget.hasPointerCapture(old)) e.currentTarget.releasePointerCapture(old);
        e.currentTarget.setPointerCapture(e.pointerId);
        paint();
      }}
      onPointerMove={(e) => {
        const s = live.current;
        if (!s || s.id !== e.pointerId) return;
        const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
        for (const ev of events.length ? events : [e.nativeEvent]) {
          const q = sample(ev), prev = s.points[s.points.length - 1];
          if (Math.hypot(q.x - prev.x, q.y - prev.y) >= 0.7) s.points.push(q);
        }
        paint();
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    />
  );
}

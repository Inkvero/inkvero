import { Logo, Wordmark } from '@inkvero/core/Logo';
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import {
  addImageFile, download, fitWidth, getBusyCancel, newBlank, notifyError, onError, openDialog, openFiles, printDoc, subscribeBusyCancel,
  setZoom, syncCurrentPage, zoomStep,
} from './actions';
import { Decor } from './components/Decor';
import { Deskew } from './components/Deskew';
import { Extract } from './components/Extract';
import { ExportImages } from './components/ExportImages';
import { Ocr } from './components/Ocr';
import { Icon } from '@inkvero/core/Icon';
import { MOD, PAPER_SIZES } from './components/labels';
import { PageView } from './components/PageView';
import { Palette } from './components/Palette';
import { PropsBar } from './components/PropsBar';
import { PasswordDialog } from './components/PasswordDialog';
import { SignDialog } from './components/SignDialog';
import { ReduceDialog } from './components/ReduceDialog';
import { SignatureDialog } from './components/SignatureDialog';
import { passwordRequest } from './passwordPrompt';
import { Recover } from './components/Recover';
import { SidePanel } from './components/Outline';
import { TopBar } from './components/TopBar';
import { deleteSelectedAnnot } from './annots';
import { cloneObjs, deleteObjs, duplicateObjs, moveObjs, objsOf, selectAll } from './ops';
import { getState, redo, selection, setUI, undo, useStore } from './store';
import { setTouchPrefs } from './touch';
import { narrow, useKeyboardInset, usePinchZoom, useTouchPrefs } from './touchUI';
import type { Obj } from './types';
import { feature, ownsTarget, useFeature } from './host';

/** The editor's user interface, inside the root element PdfEditor renders (`root`). */
export default function App({ root, warnOnUnload, recovery }: { root: RefObject<HTMLElement | null>; warnOnUnload: boolean; recovery: boolean }) {
  const open = useStore((s) => s.ui.name !== '');
  const pages = useStore((s) => s.doc.pages);

  // Search rectangles are in display space: they go stale when pages rotate, crop, move or disappear.
  useEffect(() => { if (getState().ui.hits.length) setUI({ hits: [], hit: 0 }); }, [pages]);
  useKeyboard();
  useClipboard();
  useUnloadWarning(warnOnUnload);
  const dragging = useFileDrop(root);

  return (
    <div className="ui-app">
      <TopBar />
      {open ? <Workspace /> : <Welcome dragging={dragging} />}
      {dragging && open && <div className="ui-drop-overlay"><div><Icon name="open" size={28} /><span>Drop a PDF to open it, or an image to place it</span></div></div>}
      {recovery && <Recover />}
      <BusyOverlay />
      <SignatureDialog />
      <PasswordDialog />
      <SignDialog />
      <ReduceDialog />
      <Toasts />
    </div>
  );
}

function Workspace() {
  const viewer = useRef<HTMLDivElement>(null);
  useViewer(viewer);
  const pages = useStore((s) => s.doc.pages);
  const deskew = useStore((s) => s.ui.tool === 'deskew');
  usePinchZoom(viewer);
  useKeyboardInset(viewer);
  const { side, several } = useTouchPrefs();
  return (
    <>
      <PropsBar />
      {deskew && <Deskew />}
      <Extract />
      <ExportImages />
      <Ocr />
      <Decor />
      <div className={'ui-workspace' + (side === true ? ' side-open' : side === false ? ' side-closed' : '')}>
        {/* on a narrow window the sidebar is a drawer: picking a tool or a page closes it (touch.ts `side`) */}
        <aside className="ui-sidebar" onClick={(e) => {
          if (narrow.get() && (e.target as Element).closest('.ui-tool, .ui-thumb-body')) setTouchPrefs({ side: null });
        }}>
          <Palette />
          <SidePanel />
        </aside>
        <div
          id="viewer" ref={viewer} tabIndex={-1} className={several ? 'ui-several' : undefined}
          // Page interaction may preventDefault the pointer event, which would leave a toolbar field focused.
          onPointerDownCapture={(e) => {
            const a = document.activeElement as HTMLElement | null;
            if (a && isField(a) && !e.currentTarget.contains(a)) a.blur();
            if (side && narrow.get()) setTouchPrefs({ side: null }); // a press on the pages closes the drawer
          }}
        >
          <div className="ui-pages">
            {pages.map((rec, i) => <PageView key={rec.id} rec={rec} num={i + 1} />)}
          </div>
        </div>
      </div>
    </>
  );
}

/** Current-page tracking and Ctrl/Cmd + wheel zoom on the scroll container. */
function useViewer(ref: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; syncCurrentPage(); });
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1); // lines -> pixels
      const factor = Math.exp(-Math.max(-40, Math.min(40, delta)) * 0.005);
      setZoom(getState().ui.zoom * factor, { x: e.clientX, y: e.clientY });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
    };
  }, [ref]);
}

// ---- keyboard and clipboard --------------------------------------------------
const isField = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));

/** The in-app object clipboard: the selected object(s) when copied. The system clipboard carries their ids, so a
 *  later copy elsewhere wins. */
let clip: Obj[] | null = null;
const CLIP_TYPE = 'application/x-inkvero-object';
const clipKey = (objs: Obj[]) => objs.map((o) => o.id).join(' ');
const selectedObjs = () => objsOf(selection());

/** Paste the clipboard (offset, keeping the objects' relative positions), selecting the copies. Objects copied from
 *  one page go onto the current page; a copy spanning pages puts each object back on its own page, or on the current
 *  page when its page has been deleted since. */
function pasteObject() {
  const { doc, ui } = getState();
  const page = ui.cur ?? doc.pages[0]?.id;
  if (!clip?.length || !page) return;
  // each object as it is now; one deleted since it was copied is pasted from the snapshot
  const objs = clip.map((c) => doc.objs.find((o) => o.id === c.id) ?? c);
  if (new Set(objs.map((o) => o.page)).size < 2) { cloneObjs(objs, page); return; }
  cloneObjs(objs.map((o) => (doc.pages.some((p) => p.id === o.page) ? o : { ...o, page })));
}

/** Cmd/Ctrl+A belongs to the page (select every object, see ops.selectAll) only with the Select tool, outside text
 *  fields (checked by the caller), the sidebar's thumbnails / bookmarks, an object's text editor and a drag selecting
 *  the page's own text; elsewhere the browser's select-all is left alone. */
function selectAllKey(e: KeyboardEvent): boolean {
  const { ui } = getState();
  const t = e.target;
  if (ui.tool !== 'select' && ui.tool !== 'image') return false;
  if (ui.editing || (t instanceof Element && t.closest('.ui-side-pane, .ui-outline, .ui-side-switch, [role="dialog"]'))) return false;
  if (document.querySelector('.textLayer[data-selecting]')) return false;
  e.preventDefault();
  // a page-text selection would otherwise win the next Cmd+C
  const s = window.getSelection(), n = s?.rangeCount ? s.anchorNode : null;
  if ((n instanceof Element ? n : n?.parentElement)?.closest('.textLayer')) s!.removeAllRanges();
  selectAll();
  return true;
}

function useKeyboard() {
  useEffect(() => {
    // File shortcuts work everywhere, so the browser's own dialogs never appear. Captured, because
    // text editors and form widgets on the page stop key events from bubbling.
    const onFileKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !['s', 'o', 'p'].includes(key)) return;
      if (!ownsTarget(e.target)) return; // focus is in another part of the host page
      if ((key === 'o' && !feature('open')) || (key === 'p' && !feature('print'))) return; // the browser's own
      if (key !== 'o' && !getState().ui.name) return; // nothing to save or print: the browser's own
      e.preventDefault();
      if (getState().ui.busy || e.repeat || passwordRequest()) return; // not under the password dialog
      if (key === 'o') openDialog();
      else if (key === 's') void download();
      else void printDoc();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const { ui } = getState();
      if (ui.busy || isField(e.target) || !ui.name || !ownsTarget(e.target)) return;

      if (mod) {
        if (key === 'z') { e.preventDefault(); (e.shiftKey ? redo : undo)(); }
        else if (key === 'y' && e.ctrlKey) { e.preventDefault(); redo(); }
        else if (key === 'd') { e.preventDefault(); const ids = selection(); if (ids.length) duplicateObjs(ids); }
        else if (key === 'a' && !e.shiftKey) selectAllKey(e);
        else if (key === 'c') { const objs = selectedObjs(); if (objs.length && !window.getSelection()?.toString()) clip = objs; } // the 'copy' event follows; selected text wins
        else if (key === '+' || key === '=') { e.preventDefault(); zoomStep(1); }
        else if (key === '-' || key === '_') { e.preventDefault(); zoomStep(-1); }
        else if (key === '0') { e.preventDefault(); fitWidth(); }
        else if (key === 'f') {
          e.preventDefault();
          const input = document.getElementById('ui-search-input') as HTMLInputElement | null;
          input?.focus(); input?.select();
        }
        return;
      }

      if (e.key === 'Escape') {
        if (ui.annot) setUI({ annot: null }); // a selected source annotation (annots.ts)
        else if (ui.sel || ui.editing) setUI({ sel: null, editing: null });
        else if (ui.tool !== 'select') setUI({ tool: 'select' });
        return;
      }
      const ids = selection(); // one object or several (possibly on several pages)
      if (!ids.length && (e.key === 'Delete' || e.key === 'Backspace') && deleteSelectedAnnot()) { e.preventDefault(); return; }
      if (!ids.length) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteObjs(ids);
        return;
      }
      const step = e.shiftKey ? 10 : 1;
      const move: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
      };
      const d = move[e.key];
      if (d) {
        e.preventDefault();
        moveObjs(ids, d[0], d[1], 'nudge:' + ids.join());
      }
    };
    window.addEventListener('keydown', onFileKey, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onFileKey, true);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
}

function useClipboard() {
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      if (isField(e.target) || !ownsTarget(e.target) || window.getSelection()?.toString()) return;
      const objs = selectedObjs();
      if (!objs.length || !e.clipboardData) return;
      clip = objs;
      e.clipboardData.setData(CLIP_TYPE, clipKey(objs));
      const text = objs.map((o) => o.text).filter(Boolean).join('\n');
      if (text) e.clipboardData.setData('text/plain', text);
      e.preventDefault();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || isField(e.target) || !ownsTarget(e.target) || getState().ui.busy || !getState().ui.name) return;
      const data = e.clipboardData;
      const own = !!clip && data?.getData(CLIP_TYPE) === clipKey(clip);
      const image = Array.from(data?.files ?? []).find((f) => f.type.startsWith('image/'));
      if (own) { e.preventDefault(); pasteObject(); }
      else if (image) { e.preventDefault(); void addImageFile(image); }
      else if (clip && !data?.types.length) { e.preventDefault(); pasteObject(); } // browsers that skip 'copy' without a selection
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('paste', onPaste);
    return () => { document.removeEventListener('copy', onCopy); document.removeEventListener('paste', onPaste); };
  }, []);
}

function useUnloadWarning(enabled: boolean) {
  const dirty = useStore((s) => s.ui.dirty);
  useEffect(() => {
    if (!dirty || !enabled) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, enabled]);
}

/** Accept files dropped on the editor (`root`). Returns true while files are being dragged over it. */
function useFileDrop(root: RefObject<HTMLElement | null>) {
  const [dragging, setDragging] = useState(false);
  const allowed = useFeature('open');
  useEffect(() => {
    const el = root.current;
    if (!el || !allowed) return;
    let internal = false; // a drag that started inside the editor (e.g. an image) is not a file drop
    let timer = 0;
    const isFiles = (e: DragEvent) => !internal && !!e.dataTransfer?.types.includes('Files');
    const stop = () => { clearTimeout(timer); setDragging(false); };
    const onStart = (e: DragEvent) => { internal = !e.defaultPrevented; }; // a cancelled drag never ends
    const onEnd = () => { internal = false; };
    const onOver = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
      setDragging(true);
      // 'dragover' repeats while the pointer is over the editor; silence means it left.
      clearTimeout(timer);
      timer = window.setTimeout(stop, 200);
    };
    const onDrop = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      stop();
      const files = Array.from(e.dataTransfer!.files);
      if (!files.length) return;
      if (getState().ui.busy) { notifyError(new Error('Still working. Drop the file again in a moment.')); return; }
      setTimeout(() => void openFiles(files), 0); // let the drag finish before a confirm dialog can appear
    };
    // A removed drag source never fires 'dragend', so any new pointer press also ends an internal drag.
    el.addEventListener('pointerdown', onEnd, true);
    el.addEventListener('dragstart', onStart);
    el.addEventListener('dragend', onEnd);
    el.addEventListener('dragover', onOver);
    el.addEventListener('drop', onDrop);
    return () => {
      stop();
      el.removeEventListener('pointerdown', onEnd, true);
      el.removeEventListener('dragstart', onStart);
      el.removeEventListener('dragend', onEnd);
      el.removeEventListener('dragover', onOver);
      el.removeEventListener('drop', onDrop);
    };
  }, [root, allowed]);
  return dragging;
}

// ---- welcome, busy, errors ---------------------------------------------------
function Welcome({ dragging }: { dragging: boolean }) {
  const canOpen = useFeature('open');
  if (!canOpen) {
    return (
      <main className="ui-welcome">
        <div className="ui-welcome-card">
          <div className="ui-welcome-mark"><Logo size={64} /></div>
          <p className="ui-muted">No document is open.</p>
        </div>
      </main>
    );
  }
  return (
    <main className="ui-welcome">
      <div className="ui-welcome-card">
        <div className="ui-welcome-mark"><Logo size={64} /></div>
        <h1><Wordmark height={30} /></h1>
        <p className="ui-welcome-tagline">Open-source PDF editor</p>
        <p className="ui-muted">Edit, fill, annotate and rearrange PDF pages.</p>
        <button className={dragging ? 'ui-dropzone over' : 'ui-dropzone'} title={`Open a PDF (${MOD}O)`} onClick={openDialog}>
          <Icon name="open" size={28} />
          <span>Drop a PDF here</span>
          <small>or images: each becomes a page</small>
        </button>
        <button className="ui-btn primary large" title={`Open a PDF (${MOD}O)`} onClick={openDialog}><Icon name="open" /><span>Open PDF</span></button>
        <div className="ui-welcome-new">
          <span>New blank document</span>
          {PAPER_SIZES.map((p) => (
            <button key={p.label} className="ui-btn outline" title={`${p.w} × ${p.h} pt`} onClick={() => void newBlank(p.w, p.h)}>{p.label}</button>
          ))}
        </div>
        <p className="ui-privacy"><Icon name="lock" size={14} />Your files never leave this computer.</p>
      </div>
    </main>
  );
}

function BusyOverlay() {
  const busy = useStore((s) => s.ui.busy);
  const cancel = useSyncExternalStore(subscribeBusyCancel, getBusyCancel, getBusyCancel);
  if (!busy) return null;
  return (
    <div className="ui-busy" role="status">
      <div><i /><span>{busy}</span>{cancel && <button className="ui-btn outline" onClick={cancel}>Cancel</button>}</div>
    </div>
  );
}

let toastId = 0;
function Toasts() {
  const [toasts, setToasts] = useState<{ id: number; message: string; info?: boolean }[]>([]);
  useEffect(() => onError((message, info) => {
    const id = ++toastId;
    setToasts((list) => [...list.filter((t) => t.message !== message), { id, message, info }].slice(-4));
    // a notice (not an error) goes away by itself
    if (info) setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), 10000);
  }), []);
  return (
    <div className="ui-toasts" aria-live="assertive">
      {toasts.map((t) => (
        <div key={t.id} className={t.info ? 'ui-toast info' : 'ui-toast'} role={t.info ? 'status' : 'alert'}>
          <Icon name={t.info ? 'check' : 'alert'} />
          <span>{t.message}</span>
          <button className="ui-btn icon small" title="Dismiss" aria-label="Dismiss" onClick={() => setToasts((list) => list.filter((x) => x.id !== t.id))}><Icon name="close" size={14} /></button>
        </div>
      ))}
    </div>
  );
}

import {
  forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef,
  type ForwardRefExoticComponent, type RefAttributes,
} from 'react';
import { nameOf, readInput, type PdfInput } from '@inkvero/core/files';
import App from './App';
import { onDocumentLoaded, onError as onErrorChannel, openFiles, savedBytes } from './actions';
import type { PdfEditorHandle, PdfEditorProps } from './api';
import { startAutosave } from './autosave';
import { registerWebFonts } from './fonts';
import { flushHostConfig, setAssets, setHostConfig } from './host';
import { getState, redo, subscribe, undo } from './store';

let mounted = 0;

/** A File for whatever the host passed (images open as pages, like the Open button). */
async function toFile(input: PdfInput, fileName?: string): Promise<File> {
  if (typeof File !== 'undefined' && input instanceof File && !fileName) return input;
  const name = fileName || nameOf(input);
  const type = input instanceof Blob && input.type ? input.type : 'application/pdf';
  return new File([await readInput(input) as Uint8Array<ArrayBuffer>], name, { type });
}

/** The PDF editor. Fills the element it is placed in. One editor per page. */
export const PdfEditor: ForwardRefExoticComponent<PdfEditorProps & RefAttributes<PdfEditorHandle>> = forwardRef<PdfEditorHandle, PdfEditorProps>(function PdfEditor(props, ref) {
  const {
    file, fileName, assets, features, onSave,
    globalShortcuts = true, warnOnUnload = true, recovery = true, className, style,
  } = props;
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;

  // Configuration the rest of the editor reads (host.ts): set while rendering so the children see it now; their
  // subscribers are told after the commit.
  // Without WebAssembly there is no OCR (its engine is WebAssembly only): it is off whatever `features` says.
  const webAssembly = props.webAssembly !== false;
  setHostConfig({ features: webAssembly ? features ?? {} : { ...features, ocr: false }, onSave: onSave ?? null, globalShortcuts, webAssembly }, true);
  const assetKey = typeof assets === 'string' ? assets : JSON.stringify(assets ?? null);
  useLayoutEffect(() => {
    setAssets(assets);
    registerWebFonts();
  }, [assetKey]); // eslint-disable-line react-hooks/exhaustive-deps -- the key stands for `assets`
  useLayoutEffect(() => { flushHostConfig(); });
  useLayoutEffect(() => {
    setHostConfig({ root: root.current });
    if (++mounted > 1) console.warn('@inkvero/pdf-editor: only one <PdfEditor> per page is supported; the instances share one document.');
    return () => { mounted--; setHostConfig({ root: null }); };
  }, []);
  useEffect(() => { if (recovery) startAutosave(); }, [recovery]);

  // Events for the host (the latest callbacks, through `latest`).
  useEffect(() => {
    let dirty = getState().ui.dirty;
    const offStore = subscribe(() => {
      const now = getState().ui.dirty;
      if (now !== dirty) { dirty = now; latest.current.onChange?.(now); }
    });
    const offLoad = onDocumentLoaded((info) => latest.current.onDocumentLoad?.(info));
    const offError = onErrorChannel((_message, info, error) => { if (!info && error) latest.current.onError?.(error); });
    return () => { offStore(); offLoad(); offError(); };
  }, []);

  // The `file` prop: open each new value once.
  const opened = useRef<PdfInput | null | undefined>(undefined);
  useEffect(() => {
    if (!file || opened.current === file) return;
    opened.current = file;
    let stale = false;
    toFile(file, fileName).then(
      (f) => { if (!stale) void openFiles([f], false, true, false); },
      (e: unknown) => { if (!stale) latest.current.onError?.(e instanceof Error ? e : new Error(String(e))); },
    );
    return () => { stale = true; opened.current = undefined; };
  }, [file, fileName]);

  useImperativeHandle(ref, () => ({
    async open(input, name) { await openFiles([await toFile(input, name)], false, true, false); },
    getPdf: () => savedBytes(),
    isDirty: () => getState().ui.dirty,
    undo,
    redo,
  }), []);

  return (
    <div
      ref={root} tabIndex={-1}
      className={'inkvero inkvero-editor' + (className ? ' ' + className : '')} style={style}
      // Keys go to the focused element: a press inside the editor brings focus into it (unless the press lands on
      // a control that takes focus itself), so its shortcuts work without global listeners.
      onPointerDownCapture={(e) => {
        const a = document.activeElement;
        if (!e.currentTarget.contains(a)) e.currentTarget.focus({ preventScroll: true });
      }}
    >
      <App root={root} warnOnUnload={warnOnUnload} recovery={recovery} />
    </div>
  );
});

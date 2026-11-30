import { useSyncExternalStore } from 'react';
import type { DocState, Obj, State, UI } from './types';

const emptyDoc: DocState = { pages: [], objs: [], forms: {} };
const initialUI: UI = {
  name: '', tool: 'select', sel: null, sels: [], editing: null, cur: null, zoom: 1,
  defaults: {}, hits: [], hit: 0, busy: '', dirty: false, skewPreview: null, decorEdit: null, annot: null,
};
let state: State = { doc: emptyDoc, ui: initialUI };
const listeners = new Set<() => void>();
const undoStack: DocState[] = [];
const redoStack: DocState[] = [];
let lastKey = '', lastT = 0;

const emit = () => listeners.forEach((l) => l());
export const getState = () => state;
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** Selector must return a stable reference for unchanged state (select slices, derive with useMemo). */
export function useStore<T>(sel: (s: State) => T): T {
  const get = () => sel(state);
  return useSyncExternalStore(subscribe, get, get);
}

/** Snapshot the document for undo. Call BEFORE a user-visible change. Calls sharing a `key`
 *  within 1s coalesce into one undo step (colour pickers, typing, nudging). */
export function checkpoint(key?: string) {
  const now = performance.now();
  if (key && key === lastKey && now - lastT < 1000) { lastT = now; return; }
  lastKey = key ?? ''; lastT = now;
  undoStack.push(state.doc);
  dirtyAt.set(state.doc, state.ui.dirty);
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
}
const dirtyAt = new WeakMap<DocState, boolean>(); // snapshot -> the dirty flag when it was taken
/** Remove an object that was just created and is being abandoned (a new text box left empty). When the last
 *  undo snapshot is exactly the document without it, take that step back instead: no no-op undo step stays,
 *  and the dirty flag is what it was before. Otherwise this is a plain removeObj. */
export function abandonObj(id: string) {
  const prev = undoStack[undoStack.length - 1], cur = state.doc;
  const objs = cur.objs.filter((o) => o.id !== id);
  const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(cur)]) as Set<keyof DocState>;
  const same = !!prev && objs.length === prev.objs.length && objs.every((o, i) => o === prev.objs[i])
    && [...keys].every((k) => k === 'objs' || prev[k] === cur[k]);
  if (!same) { removeObj(id); return; }
  undoStack.pop();
  lastKey = '';
  state = { doc: prev, ui: { ...state.ui, dirty: dirtyAt.get(prev) ?? true } };
  emit();
}
/** Replace the document (no undo snapshot — call checkpoint() first when appropriate). */
export function setDoc(fn: (d: DocState) => DocState, dirty = true) {
  const doc = fn(state.doc);
  if (doc === state.doc) return;
  let ui = dirty && !state.ui.dirty ? { ...state.ui, dirty: true } : state.ui;
  if (ui.annot && doc.pages !== state.doc.pages) ui = { ...ui, annot: null }; // the selected source annotation (annots.ts)
  state = { doc, ui };
  emit();
}
export function setUI(patch: Partial<UI>) {
  const ui = { ...state.ui, ...patch };
  if ('sels' in patch) {
    // keep the invariant: `sels` has 2+ distinct ids including `sel`, or is empty
    const ids = [...new Set(ui.sels)];
    if (ids.length > 1) { ui.sels = ids; if (!ui.sel || !ids.includes(ui.sel)) ui.sel = ids[ids.length - 1]; }
    else { ui.sels = []; if (ids.length === 1) ui.sel = ids[0]; }
  } else if ('sel' in patch) ui.sels = []; // setting the one selected object (or none) ends a group selection
  // a selected source annotation (annots.ts) gives way to an object selection and to another tool
  if (ui.annot && !('annot' in patch) && ('sel' in patch || 'sels' in patch || (patch.tool !== undefined && patch.tool !== state.ui.tool))) ui.annot = null;
  state = { ...state, ui };
  emit();
}

/** The selected object ids (one, several, or none; several may lie on different pages); ids of objects that no
 *  longer exist are dropped. */
export function selection(): string[] {
  const { ui, doc } = state;
  const ids = ui.sels.length ? ui.sels : ui.sel ? [ui.sel] : [];
  return ids.filter((id) => doc.objs.some((o) => o.id === id));
}
/** Select these objects (on any pages) and end any text edit. `primary` becomes `sel` when it is
 *  one of them (default: the last). UI state only: not undoable. */
export function setSelection(ids: string[], primary?: string) {
  const u = [...new Set(ids)];
  const sel = primary && u.includes(primary) ? primary : u[u.length - 1] ?? null;
  setUI({ sel, sels: u, editing: null });
}

function restore(doc: DocState) {
  const cur = doc.pages.some((p) => p.id === state.ui.cur) ? state.ui.cur : doc.pages[0]?.id ?? null;
  state = { doc, ui: { ...state.ui, sel: null, sels: [], editing: null, annot: null, cur, dirty: true } };
  lastKey = '';
  emit();
}
export function undo() { const d = undoStack.pop(); if (d) { redoStack.push(state.doc); restore(d); } }
export function redo() { const d = redoStack.pop(); if (d) { undoStack.push(state.doc); restore(d); } }
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

/** Start over with a fresh document (clears history). */
export function resetDoc(doc: DocState, name: string) {
  undoStack.length = 0; redoStack.length = 0; lastKey = '';
  state = { doc, ui: { ...initialUI, defaults: state.ui.defaults, zoom: state.ui.zoom, name, cur: doc.pages[0]?.id ?? null } };
  emit();
}

// ---- small object helpers -------------------------------------------------
export const uid = () => Math.random().toString(36).slice(2, 10);
export const updateObj = (id: string, patch: Partial<Obj>) =>
  setDoc((d) => ({ ...d, objs: d.objs.map((o) => (o.id === id ? { ...o, ...patch } : o)) }));
export const replaceObj = (o: Obj) => setDoc((d) => ({ ...d, objs: d.objs.map((x) => (x.id === o.id ? o : x)) }));
export const addObj = (o: Obj) => setDoc((d) => ({ ...d, objs: [...d.objs, o] }));
export const removeObj = (id: string) => setDoc((d) => ({ ...d, objs: d.objs.filter((o) => o.id !== id) }));

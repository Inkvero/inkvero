// What the page hosting the editor configured through <PdfEditor> props: asset locations, feature switches, the
// save hand-off and the element the editor is mounted in. One editor per page (the document store is shared), so
// this is plain module state, written by PdfEditor.tsx and read by the rest of the editor.
import { useSyncExternalStore } from 'react';
import { resolveAssets, type InkveroAssets, type ResolvedAssets } from '@inkvero/core/assets';

import type { EditorFeatures } from './api';
export type { EditorFeatures };
export type FeatureName = keyof EditorFeatures;

export interface HostConfig {
  features: Required<EditorFeatures>;
  /** When set, Download hands the bytes here instead of saving a file. */
  onSave: ((bytes: Uint8Array, name: string) => void | Promise<void>) | null;
  /** Keyboard and clipboard shortcuts also act while focus is outside the editor (on the page body). */
  globalShortcuts: boolean;
  /** The editor's root element (portals, drop target, container width). */
  root: HTMLElement | null;
  /** pdf.js may compile WebAssembly (false: it is told not to; OCR is off then, see PdfEditor.tsx). */
  webAssembly: boolean;
}

const ALL_ON: Required<EditorFeatures> = {
  open: true, print: true, ocr: true, sign: true, signature: true, redact: true, deskew: true, decor: true,
  extract: true, protect: true, reduce: true, exportImages: true,
};

let config: HostConfig = { features: ALL_ON, onSave: null, globalShortcuts: true, root: null, webAssembly: true };
let resolved: ResolvedAssets = resolveAssets();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const hostConfig = (): HostConfig => config;
let pending = false;
/** Update the configuration. With `quiet` (during a render) subscribers are told only at the next flushHostConfig(). */
export function setHostConfig(patch: Partial<Omit<HostConfig, 'features'>> & { features?: EditorFeatures }, quiet = false) {
  const features = patch.features ? { ...ALL_ON, ...stripUndefined(patch.features) } : config.features;
  const next = { ...config, ...patch, features };
  if (sameConfig(next, config)) return;
  config = next;
  if (quiet) pending = true;
  else emit();
}
export function flushHostConfig() {
  if (!pending) return;
  pending = false;
  emit();
}
const stripUndefined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
const sameConfig = (a: HostConfig, b: HostConfig) =>
  a.onSave === b.onSave && a.globalShortcuts === b.globalShortcuts && a.root === b.root && a.webAssembly === b.webAssembly
  && (Object.keys(ALL_ON) as FeatureName[]).every((k) => a.features[k] === b.features[k]);

/** Asset locations (pdf.js, fonts, OCR) as absolute URLs. */
export const assets = (): ResolvedAssets => resolved;
export function setAssets(a?: string | InkveroAssets | null) { resolved = resolveAssets(a); }

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** Whether an entry point is shown; components re-render when the host changes it. */
export const useFeature = (name: FeatureName): boolean => {
  const get = () => config.features[name];
  return useSyncExternalStore(subscribe, get, get);
};
export const feature = (name: FeatureName): boolean => config.features[name];

/** Where dialogs and pop-ups that escape their parent are rendered: inside the editor, so its styles apply. */
export const portalTarget = (): HTMLElement => config.root ?? document.body;

/** Is this event target one the editor's shortcuts may act on: inside the editor, or (with global shortcuts)
 *  the page itself rather than some other control of the host page. */
export function ownsTarget(t: EventTarget | null): boolean {
  const root = config.root;
  if (!root) return true;
  if (t instanceof Node && root.contains(t)) return true;
  if (!config.globalShortcuts) return false;
  return t === null || t === document || t === document.body || t === document.documentElement || t === window;
}

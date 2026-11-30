// The "Download reduced size…" question: which preset. Answered by components/ReduceDialog.tsx.
import type { Preset } from './compress';

let current: { name: string; id: number; resolve: (p: Preset | null) => void } | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const subscribeReduce = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** The open question (the document's name), or null. */
export const reduceRequest = (): { name: string; id: number } | null => current; // the same object until it changes (useSyncExternalStore)

/** Ask which preset; resolves with it, or null on Cancel. A question still open is cancelled. */
export function askReduce(name: string): Promise<Preset | null> {
  current?.resolve(null);
  return new Promise((resolve) => {
    current = { name, id: ++seq, resolve };
    emit();
  });
}

export function answerReduce(p: Preset | null) {
  const c = current;
  current = null;
  emit();
  c?.resolve(p);
}

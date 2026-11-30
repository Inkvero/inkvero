// The Signature tool: whether its dialog is open, and putting a signature on the page as an ordinary image object.
import { curPage, makeObj } from './ops';
import { viewSize } from './pdf';
import { signatureBox, visibleCentre, type Signature } from './signature';
import { addObj, checkpoint, setUI } from './store';

let open = false;
const listeners = new Set<() => void>();
const set = (v: boolean) => { open = v; listeners.forEach((l) => l()); };

export const subscribeSignature = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const signatureOpen = () => open;
export function openSignature() {
  (document.activeElement as HTMLElement | null)?.blur?.(); // commit a pending text edit
  setUI({ editing: null });
  set(true);
}
export const closeSignature = () => set(false);

/** Place a signature on the current page, in the middle of the part that is showing, and select it. */
export function placeSignature(sig: Signature) {
  const rec = curPage();
  if (!rec) return;
  const page = viewSize(rec);
  const at = visibleCentre(
    document.getElementById('page-' + rec.id)?.getBoundingClientRect(),
    document.getElementById('viewer')?.getBoundingClientRect(),
    page,
  );
  const obj = makeObj('image', rec.id, signatureBox(page, sig, at), { src: sig.src });
  checkpoint();
  addObj(obj);
  setUI({ sel: obj.id, editing: null, tool: 'select' });
}

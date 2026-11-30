// The header & footer and watermark panels: open with a draft (UI.decorEdit, shown live on the pages), then apply
// it to the document as one undo step, remove the setting, or cancel.
import { fitPixels, newHeaderFooter, newWatermark, sameSetting, setDecorPart } from './decor';
import { imageKind, jpegOrientation } from './images';
import { checkpoint, getState, setDoc, setUI } from './store';
import type { DecorEdit, DocState, HeaderFooter, Watermark } from './types';

/** The draft a panel starts with: the document's setting, else a new one. */
export function draftOf(which: DecorEdit['which']): DecorEdit {
  const { decor } = getState().doc;
  return which === 'hf' ? { which, draft: decor?.hf ?? newHeaderFooter() } : { which, draft: decor?.wm ?? newWatermark() };
}
/** Show a panel (one already open keeps its draft). Open it through actions.ts openDecor, which also closes the
 *  other panels of that corner. */
export function startDecor(which: DecorEdit['which']) {
  if (getState().ui.decorEdit?.which !== which) setUI({ decorEdit: draftOf(which) });
}
export const setDecorDraft = (edit: DecorEdit) => setUI({ decorEdit: edit });
export function closeDecor() { if (getState().ui.decorEdit) setUI({ decorEdit: null }); }

/** Set one of the two settings in one undo step; no step when the document would not change. */
function commit(which: DecorEdit['which'], value: HeaderFooter | Watermark | undefined) {
  const { decor } = getState().doc;
  const next = setDecorPart(decor, which, value);
  if (sameSetting(next?.[which], decor?.[which])) return;
  checkpoint();
  setDoc((d) => {
    const doc: DocState = { ...d, decor: next };
    if (!next) delete doc.decor;
    return doc;
  });
}
/** Make the picked PNG or JPEG file the picture of the watermark being edited (no-op once that panel is closed).
 *  Throws with a message to show when the file is not such a picture or cannot be read. Browser only. */
export async function pickWatermarkImage(file: File): Promise<void> {
  const picture = await readPicture(file);
  const edit = getState().ui.decorEdit;
  if (edit?.which !== 'wm') return;
  setDecorDraft({ which: 'wm', draft: { ...edit.draft, image: { ...picture, width: edit.draft.image?.width ?? 50 } } });
}

/** The file as a data URL of at most IMAGE_MAX pixels on the long side (decor.ts), upright: its own bytes when it
 *  is small enough and not turned by an EXIF orientation (which the export would ignore), else redrawn. */
async function readPicture(file: File): Promise<{ src: string; w: number; h: number }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = imageKind(bytes);
  const unreadable = () => new Error(`“${file.name}” is not a PNG or JPEG picture this browser can read.`);
  if (!kind) throw unreadable();
  const url = URL.createObjectURL(new Blob([bytes], { type: `image/${kind}` }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw unreadable(); });
    const full = { w: img.naturalWidth, h: img.naturalHeight };
    if (!full.w || !full.h) throw unreadable();
    const size = fitPixels(full.w, full.h);
    if (size.w === full.w && size.h === full.h && !(kind === 'jpeg' && jpegOrientation(bytes) > 1)) {
      return { src: await dataUrl(new Blob([bytes], { type: `image/${kind}` })), ...size };
    }
    const canvas = document.createElement('canvas');
    canvas.width = size.w; canvas.height = size.h;
    const g = canvas.getContext('2d');
    if (!g) throw new Error('Could not scale the picture.');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, size.w, size.h);
    return { src: canvas.toDataURL(`image/${kind}`, 0.9), ...size };
  } finally {
    URL.revokeObjectURL(url);
  }
}
const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result as string);
  r.onerror = () => reject(new Error('Could not read the picture file.'));
  r.readAsDataURL(blob);
});

/** Apply the open panel's draft and close it. A draft with nothing to draw removes the setting. */
export function applyDecor() {
  const edit = getState().ui.decorEdit;
  if (!edit) return;
  commit(edit.which, edit.draft);
  closeDecor();
}
/** Take the open panel's setting out of the document and close it. */
export function removeDecor() {
  const edit = getState().ui.decorEdit;
  if (!edit) return;
  commit(edit.which, undefined);
  closeDecor();
}

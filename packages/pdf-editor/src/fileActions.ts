// Actions that save several pages as files of their own: split into PDFs, and pages as images. Saved through the
// download path of actions.ts (saveMadeFile): pending redactions are applied before anything is written.
import { notify, saveMadeFile } from './actions';
import { buildPdf } from './export';
import { cappedNote, imageNames, openRenderer, writeImages, type RenderOptions } from './imageExport';
import { writeSplit, type SplitPart } from './split';
import { getState } from './store';
import { zip } from './zip';

const baseName = () => getState().ui.name.replace(/\.pdf$/i, '');
const zipBlob = (bytes: Uint8Array) => new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
const CANCELLED = 'Cancelled: nothing was saved.';

/** Save each part (planSplit, split.ts; its page numbers count the document's pages as they are now) as a PDF,
 *  all in `<name>-split.zip`. The open document is left as it is. */
export function splitDocument(parts: SplitPart[]): Promise<void> {
  const ids = getState().doc.pages.map((p) => p.id);
  if (!parts.length || !ids.length) return Promise.resolve();
  const name = `${baseName()}-split.zip`;
  return saveMadeFile('Splitting…', async (progress) => {
    const entries = await writeSplit(parts, ids, (only) => buildPdf({ only }),
      (i) => progress(`Writing file ${i + 1} of ${parts.length}…`));
    if (!entries || !await progress('Packing the files…')) { notify(CANCELLED); return null; }
    return { name, blob: zipBlob(zip(entries)) };
  });
}

/** Save these pages (PageRec ids; in document order) as images: one file, or `<name>-images.zip`. */
export function exportImages(ids: string[], options: RenderOptions): Promise<void> {
  const want = new Set(ids);
  const pages = getState().doc.pages;
  const nums = pages.flatMap((p, i) => (want.has(p.id) ? [i + 1] : []));
  if (!nums.length) return Promise.resolve();
  const only = pages.filter((p) => want.has(p.id)).map((p) => p.id);
  const names = imageNames(getState().ui.name, nums, pages.length, options.format);
  return saveMadeFile('Preparing the pages…', async (progress) => {
    const pdf = await buildPdf({ only });
    const renderer = await openRenderer(pdf, options);
    try {
      const run = await writeImages(renderer, nums, names.entries,
        (i) => progress(`Drawing page ${nums[i]} (${i + 1} of ${nums.length})…`));
      if (!run || !await progress('Saving…')) { notify(CANCELLED); return null; }
      const note = cappedNote(run.capped, options.dpi);
      if (note) notify(note);
      const blob = run.entries.length === 1
        ? new Blob([run.entries[0].bytes as Uint8Array<ArrayBuffer>], { type: `image/${options.format}` })
        : zipBlob(zip(run.entries));
      return { name: names.file, blob };
    } finally {
      await renderer.close().catch(() => {});
    }
  });
}

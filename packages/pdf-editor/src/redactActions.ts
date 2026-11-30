// The app side of redaction: pending 'redact' marks -> redact.ts per source -> new sources, one undo step.
// No busy overlay or error channel here: actions.ts wraps `redactMarks` (applyRedactions, ensureRedacted).
//
// Each mark (visible display space of its PageRec) becomes a quadrilateral in PDF user space through the inverse
// of pageMatrix (rotation, crop and deskew included), on the source page the PageRec shows. Every source with
// marks is redacted once and loaded as a new source; every page of the old source is repointed to it, as Rewrite
// and OCR do. Form values, annotation marks and fonts borrowed by text objects (Obj.pf) follow, so that nothing
// in the document keeps using the old source: the recovery copy (autosave.ts) then stops storing it. Undo still
// holds it in memory.
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFTextField } from 'pdf-lib';
import { moveAnnotKeys } from './annots';
import { loadOutline } from './outline';
import { addSource, getPage, pageMatrix, sources } from './pdf';
import { scanFonts } from './pdftext';
import { displayToUser, redactPdf } from './redact';
import type { Quad, RedactReport } from './redact';
import { checkpoint, getState, setDoc, setUI } from './store';
import type { Obj, OutlineNode } from './types';

/** "Also clean document properties" (Redact tool strip), remembered per browser. */
const CLEAN_KEY = 'inkvero-redact-clean';
export function cleanPref(): boolean {
  try { return localStorage.getItem(CLEAN_KEY) === '1'; } catch { return false; }
}
export function setCleanPref(on: boolean) {
  try { localStorage.setItem(CLEAN_KEY, on ? '1' : '0'); } catch { /* not remembered */ }
}

/** Words of the removed text worth warning about: runs of 3+ letters or digits, lower case. */
export function removedWords(texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const w of t.split(/[^\p{L}\p{N}]+/u)) if ([...w].length >= 3) out.add(w.toLowerCase());
  return [...out];
}
/** The words of `words` that `text` contains as whole words (case-insensitive). */
export function wordsIn(text: string, words: string[]): boolean {
  const t = ' ' + text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
  return words.some((w) => t.includes(' ' + w + ' '));
}
const quoteList = (l: string[], max = 3) => l.slice(0, max).map((t) => `“${t.length > 40 ? t.slice(0, 39) + '…' : t}”`).join(', ') + (l.length > max ? ` and ${l.length - max} more` : '');

/** The pending redaction marks of the document (on pages that still exist). */
export function pendingMarks(): Obj[] {
  const { doc } = getState();
  const ids = new Set(doc.pages.map((p) => p.id));
  return doc.objs.filter((o) => o.type === 'redact' && ids.has(o.page) && o.w > 0 && o.h > 0);
}

export interface RedactSummary {
  boxes: number;
  /** 1-based numbers of the document pages whose content was rasterised (text no longer selectable). */
  rasterised: number[];
  /** One line for the user. */
  message: string;
  reports: RedactReport[];
}

const inside = (o: Obj, m: Obj) => o.x >= m.x - 0.01 && o.y >= m.y - 0.01 && o.x + o.w <= m.x + m.w + 0.01 && o.y + o.h <= m.y + m.h + 0.01;

/** Apply every pending mark (one undo step). Null when there are none. Throws with a user-presentable message;
 *  the document is then unchanged. */
export async function redactMarks(): Promise<RedactSummary | null> {
  const marks = pendingMarks();
  if (!marks.length) return null;
  const doc0 = getState().doc;
  const recOf = new Map(doc0.pages.map((p) => [p.id, p]));
  const jobs = new Map<number, Map<number, Quad[]>>(); // src -> page index -> boxes in user space
  for (const m of marks) {
    const rec = recOf.get(m.page)!;
    const q = displayToUser(pageMatrix(await getPage(rec), rec, 1), m);
    const pages = jobs.get(rec.src) ?? new Map<number, Quad[]>();
    pages.set(rec.index, [...(pages.get(rec.index) ?? []), q]);
    jobs.set(rec.src, pages);
  }
  const newSrc = new Map<number, number>();
  const newBytes = new Map<number, Uint8Array>();
  const clean = cleanPref();
  const removedFields = new Map<number, Set<string>>();
  const reports: RedactReport[] = [];
  for (const [src, pages] of jobs) {
    const s = sources[src];
    const { bytes, report } = await redactPdf(s.bytes, [...pages].map(([pageIndex, boxes]) => ({ pageIndex, boxes })), { pdf: s.pdf, cleanDoc: clean });
    reports.push(report);
    removedFields.set(src, new Set([...report.fields, ...report.emptied])); // an emptied field's value goes too
    newBytes.set(src, bytes);
    newSrc.set(src, await addSource(bytes, s.name, undefined, s.encrypted));
  }
  const words = removedWords(reports.flatMap((r) => r.removedText));
  const titles: string[] = [];
  if (words.length) {
    const walk = (l: { title: string; children: unknown[] }[]) => { for (const n of l) { if (wordsIn(n.title, words)) titles.push(n.title); walk(n.children as typeof l); } };
    if (doc0.outline) walk(doc0.outline as OutlineNode[]);
    else for (const src of new Set(doc0.pages.map((p) => p.src))) walk(await loadOutline(src));
  }

  // Fonts borrowed from a redacted source: the same font object at the same place in the new source. Its glyph
  // list there may lack letters only the removed text used; unless their outlines were emptied, the font program
  // still draws them, so they carry over.
  const pfMap = new Map<string, { src: number; key: string } | null>();
  const emptiedFonts = new Set(reports.flatMap((r) => r.fonts.filter((f) => f.emptied).map((f) => f.name)));
  for (const o of doc0.objs) {
    if (!o.pf || !newSrc.has(o.pf.src) || pfMap.has(`${o.pf.src}:${o.pf.key}`)) continue;
    const to = newSrc.get(o.pf.src)!;
    const old = (await scanFonts(o.pf.src)).get(o.pf.key);
    const same = old && [...(await scanFonts(to)).values()].find((f) =>
      f.name === old.name && f.at.page === old.at.page && f.at.res === old.at.res && (f.at.forms ?? []).join('/') === (old.at.forms ?? []).join('/'));
    // (not when the redaction emptied the outlines of glyphs only removed text used: those letters use the fallback)
    if (old && same && !emptiedFonts.has(old.name.replace(/^[A-Z]{6}\+/, ''))) for (const [u, g] of old.glyphs) if (!same.glyphs.has(u)) same.glyphs.set(u, g);
    pfMap.set(`${o.pf.src}:${o.pf.key}`, same ? { src: to, key: same.css } : null);
  }

  const markIds = new Set(marks.map((m) => m.id));
  const marksOn = new Map<string, Obj[]>();
  for (const m of marks) marksOn.set(m.page, [...(marksOn.get(m.page) ?? []), m]);
  let lostFont = 0;
  checkpoint();
  setDoc((d) => {
    const forms: typeof d.forms = {};
    for (const [k, v] of Object.entries(d.forms)) {
      const i = k.indexOf(':'), from = Number(k.slice(0, i)), name = k.slice(i + 1);
      const to = newSrc.get(from);
      if (to === undefined) forms[k] = v;
      else if (!removedFields.get(from)?.has(name)) forms[`${to}:${name}`] = v; // a removed field's value goes too
    }
    let annots = d.annots;
    for (const [from, to] of newSrc) annots = moveAnnotKeys(annots, from, to);
    const objs: Obj[] = [];
    for (const o of d.objs) {
      if (markIds.has(o.id)) continue;
      if (marksOn.get(o.page)?.some((m) => inside(o, m))) continue; // Inkvero objects entirely under a mark go too
      if (o.pf && newSrc.has(o.pf.src)) {
        const to = pfMap.get(`${o.pf.src}:${o.pf.key}`);
        if (to) { objs.push({ ...o, pf: { ...o.pf, ...to } }); continue; }
        lostFont++;
        const { pf: _pf, ...rest } = o; // the font is gone with the page content: the object keeps its own font
        objs.push(rest);
        continue;
      }
      objs.push(o);
    }
    return { ...d, forms, annots, objs, pages: d.pages.map((p) => (newSrc.has(p.src) ? { ...p, src: newSrc.get(p.src)! } : p)) };
  });
  setUI({ sel: null, sels: [], editing: null, hits: [], hit: 0 });

  // document page numbers of the rasterised source pages
  const rasterised: number[] = [];
  const raster = new Set<string>();
  [...jobs.keys()].forEach((src, i) => { for (const p of reports[i].pages) if (p.raster) raster.add(`${src}:${p.pageIndex}`); });
  doc0.pages.forEach((p, i) => { if (raster.has(`${p.src}:${p.index}`)) rasterised.push(i + 1); });
  const boxes = marks.length;
  let message = `${boxes} ${boxes === 1 ? 'area' : 'areas'} redacted: the content under ${boxes === 1 ? 'it' : 'them'} is removed from the file.`;
  if (rasterised.length) {
    message += ` ${rasterised.length === 1 ? 'Page' : 'Pages'} ${rasterised.join(', ')} had to be turned into an image to do it safely, so ${rasterised.length === 1 ? 'its' : 'their'} text can no longer be selected or searched (OCR can bring it back).`;
  }
  if (lostFont) message += ` ${lostFont} added text ${lostFont === 1 ? 'object now uses its' : 'objects now use their'} fallback font.`;
  const emptied = [...new Set(reports.flatMap((r) => r.emptied))];
  if (emptied.length) message += ` ${emptied.length === 1 ? 'Form field' : 'Form fields'} ${quoteList(emptied)} had a part under a mark and ${emptied.length === 1 ? 'was' : 'were'} emptied.`;
  // what still holds the removed words
  if (words.length) {
    const fields: string[] = [];
    let comments = 0;
    const doc1 = getState().doc;
    for (const [k, v] of Object.entries(doc1.forms)) if (typeof v === 'string' && wordsIn(v, words)) fields.push(k.slice(k.indexOf(':') + 1));
    for (const o of doc1.objs) if (o.type === 'note' && o.text && wordsIn(o.text, words)) comments++;
    for (const m of Object.values(doc1.annots ?? {})) {
      if (m.deleted) continue;
      if (m.contents && wordsIn(m.contents, words)) comments++;
      for (const r of m.replies ?? []) if (wordsIn(r.text, words)) comments++;
    }
    for (const [src, bytes] of newBytes) {
      try {
        const lib = await PDFDocument.load(bytes, { updateMetadata: false });
        for (const f of lib.getForm().getFields()) {
          const key = `${newSrc.get(src)}:${f.getName()}`;
          if (f instanceof PDFTextField && !(key in doc1.forms) && wordsIn(f.getText() ?? '', words)) fields.push(f.getName());
        }
        for (const p of lib.getPages()) {
          for (const a of p.node.lookupMaybe(PDFName.of('Annots'), PDFArray)?.asArray() ?? []) {
            const d = a instanceof PDFRef ? lib.context.lookup(a) : a;
            const c = d instanceof PDFDict ? d.lookup(PDFName.of('Contents')) : undefined;
            if (c && 'decodeText' in c && wordsIn((c as unknown as { decodeText(): string }).decodeText(), words)) comments++;
          }
        }
      } catch { /* a warning less */ }
    }
    const where = [
      titles.length ? `${titles.length === 1 ? 'bookmark' : 'bookmarks'} ${quoteList(titles)}` : '',
      fields.length ? `${fields.length === 1 ? 'form field' : 'form fields'} ${quoteList([...new Set(fields)])}` : '',
      comments ? `${comments} ${comments === 1 ? 'comment' : 'comments'}` : '',
    ].filter(Boolean);
    if (where.length) message += ` Removed words still appear in ${where.join('; ')}: edit ${where.length === 1 && titles.length === 1 && !fields.length && !comments ? 'it' : 'them'} if they should go too.`;
  }
  const fonts = reports.flatMap((r) => r.fonts).filter((f) => !f.emptied);
  for (const f of fonts.slice(0, 2)) message += ` The font ${f.name} still contains the shapes of ${f.letters} ${f.letters === 1 ? 'letter' : 'letters'} that only removed text used.`;
  message += clean
    ? ' Document properties, metadata, attachments and scripts were removed; bookmarks, named destinations and page labels were not changed.'
    : ' Bookmarks, document properties, attachments and scripts were not changed.';
  return { boxes, rasterised, message, reports };
}

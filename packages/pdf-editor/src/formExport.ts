// Export side of the form features (export.ts calls finishForms once every object is drawn):
// - tab order: the widgets in each page's /Annots in reading order (formOrder.ts);
// - calculated fields (calc.ts): /AA /C JavaScript action, the AcroForm's /CO, and the value at save time;
// - a source PDF's own calculated fields (calcLive.ts): their up-to-date values (sourceCalcForms, setCalcValues), and
//   typed values of fields with a recognised format: formatted in the appearance, as typed in /V.
import {
  PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFHexString, PDFName, PDFNumber, PDFOptionList, PDFPage,
  PDFRadioGroup, PDFRawStream, PDFRef, PDFString, PDFTextField, decodePDFRawStream,
} from 'pdf-lib';
import type { PDFField, PDFObject } from 'pdf-lib';
import { getPage, makeViewport } from './pdf';
import { readingOrder } from './formOrder';
import type { OrderItem } from './formOrder';
import { calcDefs, calcScript, evaluate, formatNumber, formatValue, mentionsField, renameInCalcScript } from './calc';
import { fieldRules, fieldsReady, sourceCalcs } from './calcLive';
import type { DocState, Obj, PageRec } from './types';

const N = (k: string) => PDFName.of(k);
const warn = (what: string, e: unknown) => console.warn(`[export] ${what}:`, e);

/** After everything is drawn: calculations, then the tab order of every page. `made`: the Inkvero field object
 *  id -> the field export.ts made for it. */
export async function finishForms(out: PDFDocument, pages: readonly PageRec[], pdfPages: readonly PDFPage[], objs: readonly Obj[], made: ReadonlyMap<string, PDFField>) {
  try { writeCalcs(out, objs, made); } catch (e) { warn('calculated fields', e); }
  for (let i = 0; i < pages.length; i++) {
    try {
      const vp = makeViewport(await getPage(pages[i]), pages[i], 1);
      orderWidgets(out, pdfPages[i], vp.transform);
    } catch (e) { warn(`tab order of page ${i + 1}`, e); }
  }
}

// ---- tab order -----------------------------------------------------------------------------
/** The field a widget belongs to: itself when it carries /T, else its /Parent. */
function fieldOf(d: PDFDict): PDFDict {
  return d.has(N('T')) ? d : d.lookupMaybe(N('Parent'), PDFDict) ?? d;
}
function isRadio(f: PDFDict): boolean {
  for (let n: PDFDict | undefined = f, k = 0; n && k < 32; n = n.lookupMaybe(N('Parent'), PDFDict), k++) {
    const ft = n.lookupMaybe(N('FT'), PDFName);
    if (!ft) continue;
    if (ft !== N('Btn')) return false;
    const ff = f.lookupMaybe(N('Ff'), PDFNumber)?.asNumber() ?? n.lookupMaybe(N('Ff'), PDFNumber)?.asNumber() ?? 0;
    return (ff & (1 << 15)) !== 0;
  }
  return false;
}

/** Put the widgets of `page` in reading order in its /Annots; the other annotations keep their slots. `m` maps PDF
 *  user space to the page as displayed (rotation, crop). A /Tabs of /R or /C would make viewers compute an order of
 *  their own and is removed (/S, structure order of a tagged file, is left alone). */
export function orderWidgets(out: PDFDocument, page: PDFPage, m: ArrayLike<number>) {
  const annots = page.node.Annots();
  if (!annots) return;
  const c = out.context;
  const entries = annots.asArray();
  const slots: number[] = [], items: OrderItem[] = [];
  const groups = new Map<PDFDict, string>();
  entries.forEach((e, i) => {
    const d = c.lookupMaybe(e, PDFDict);
    if (!d || d.get(N('Subtype')) !== N('Widget')) return;
    const r = d.lookupMaybe(N('Rect'), PDFArray);
    const v = r?.asArray().map((x) => (c.lookup(x) instanceof PDFNumber ? (c.lookup(x) as PDFNumber).asNumber() : NaN));
    if (!v || v.length !== 4 || v.some((x) => !Number.isFinite(x))) return;
    const ps = [[v[0], v[1]], [v[2], v[1]], [v[0], v[3]], [v[2], v[3]]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
    const xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
    const f = fieldOf(d);
    let group: string | undefined;
    if (f !== d && isRadio(f)) { group = groups.get(f); if (!group) groups.set(f, (group = 'g' + groups.size)); }
    slots.push(i);
    items.push({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), group });
  });
  const tabs = page.node.lookupMaybe(N('Tabs'), PDFName);
  if (tabs === N('R') || tabs === N('C')) page.node.delete(N('Tabs'));
  if (items.length < 2) return;
  const order = readingOrder(items);
  if (order.every((k, j) => k === j)) return;
  const next: PDFObject[] = [...entries];
  order.forEach((k, j) => { next[slots[j]] = entries[slots[k]]; });
  page.node.set(N('Annots'), c.obj(next)); // a fresh array: the old one may be shared between pages
}

// ---- calculated fields ------------------------------------------------------------------------
/** A field's value as AFSimple_Calculate would read it (strings; the rest as pdf-lib reports it). */
function fieldValue(f: PDFField): unknown {
  if (f instanceof PDFTextField) return f.getText() ?? '';
  if (f instanceof PDFDropdown || f instanceof PDFOptionList) return f.getSelected()[0] ?? '';
  if (f instanceof PDFRadioGroup) return f.getSelected() ?? '';
  if (f instanceof PDFCheckBox) return f.isChecked() ? 'Yes' : 'Off';
  return '';
}

export function writeCalcs(out: PDFDocument, objs: readonly Obj[], made: ReadonlyMap<string, PDFField>) {
  const defs = calcDefs(objs).flatMap((d) => {
    const f = made.get(d.id);
    return f instanceof PDFTextField ? [{ ...d, name: f.getName(), wanted: d.name, f }] : [];
  });
  if (!defs.length) return;
  const form = out.getForm();
  const exists = (n: string) => { try { return !!form.getFieldMaybe(n); } catch { return false; } };
  // a source name refers to the field of that name in the saved file
  const named = defs.map((d) => ({ ...d, fields: d.fields.filter((n) => n !== d.name && exists(n)) }));
  const { results, order } = evaluate(named, (n) => {
    const f = form.getFieldMaybe(n);
    return f ? fieldValue(f) : undefined;
  });
  const byName = new Map(named.map((d) => [d.name, d]));
  const c = out.context;
  const acro = out.catalog.getOrCreateAcroForm().dict;
  const co = acro.lookupMaybe(N('CO'), PDFArray);
  const list: PDFObject[] = co ? co.asArray().filter((r) => !(r instanceof PDFRef) || !!c.lookup(r)) : [];
  for (const n of order) {
    const d = byName.get(n)!;
    const js = calcScript(d.op, d.fields);
    d.f.acroField.dict.set(N('AA'), c.obj({ C: c.obj({ Type: 'Action', S: 'JavaScript', JS: PDFHexString.fromText(js) }) }));
    d.f.setText(formatNumber(results.get(n)!));
    if (!list.includes(d.f.ref)) list.push(d.f.ref);
  }
  if (order.length) acro.set(N('CO'), c.obj(list));
}

// ---- a source PDF's own calculated and formatted fields ------------------------------------------------------
/** A source field whose appearance shows something else than its value: `display` in the appearance, `raw` in /V. */
export interface SavedValue { display: string; raw: string }

/** The form values to fill in (export.ts applyForms): doc.forms with every recognised calculated source field set
 *  to its result as displayed, and every typed value of a field with a recognised format (calc.ts parseFormat) as
 *  that format shows it (so the appearances show them formatted); and those fields by key (for setCalcValues). */
export async function sourceCalcForms(doc: DocState): Promise<{ forms: DocState['forms']; calcs: Map<string, SavedValue> }> {
  try {
    await fieldsReady(doc);
    const calcs = new Map<string, SavedValue>();
    for (const [k, r] of sourceCalcs(doc)) calcs.set(k, { display: r.display, raw: formatNumber(r.value) });
    for (const [k, v] of Object.entries(doc.forms)) {
      if (calcs.has(k) || typeof v !== 'string') continue;
      const f = fieldRules(doc, k)?.format;
      const shown = f ? formatValue(v, f) : null;
      if (shown !== null && shown !== v) calcs.set(k, { display: shown, raw: v });
    }
    if (!calcs.size) return { forms: doc.forms, calcs };
    const forms = { ...doc.forms };
    for (const [k, r] of calcs) forms[k] = r.display;
    return { forms, calcs };
  } catch (e) {
    warn('calculated fields of the source', e);
    return { forms: doc.forms, calcs: new Map() };
  }
}

/** After applyForms filled source `src` (appearance = the display string): /V of each such field becomes the raw
 *  value (a calculation's plain number, the text as typed), as Acrobat stores it (its /AA /F formats it for
 *  display). The field's /AA and the /CO stay. */
export function setCalcValues(lib: PDFDocument, src: number, calcs: ReadonlyMap<string, SavedValue>) {
  const prefix = `${src}:`;
  for (const [k, r] of calcs) {
    if (!k.startsWith(prefix) || r.display === r.raw) continue;
    try {
      const f = lib.getForm().getFieldMaybe(k.slice(prefix.length));
      if (f instanceof PDFTextField) f.acroField.dict.set(N('V'), PDFHexString.fromText(r.raw));
    } catch (e) { warn(`value of field ${k}`, e); }
  }
}

// ---- calculations of a merged-in PDF (export.ts attachCarried) ----------------------------------------------------
/** A JavaScript action's script text (string or stream), or undefined. */
function scriptOf(c: PDFDocument['context'], a: PDFObject | undefined): string | undefined {
  const d = a && c.lookup(a);
  if (!(d instanceof PDFDict) || d.lookupMaybe(N('S'), PDFName) !== N('JavaScript')) return undefined;
  const js = d.lookup(N('JS'));
  if (js instanceof PDFString || js instanceof PDFHexString) return js.decodeText();
  if (js instanceof PDFRawStream) {
    const b = decodePDFRawStream(js).decode();
    if (b[0] === 0xfe && b[1] === 0xff) return PDFHexString.of(Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')).decodeText();
    return Array.from(b, (x) => String.fromCharCode(x)).join('');
  }
  return undefined;
}

/** Link a carried source's calculations into the output: its /CO entries (`co`: output refs of the fields the
 *  source's /CO lists, in its order; fields left out are not in it) go after the output's own, and where roots
 *  were renamed (`renamed`: old root name -> new) the field names in the carried fields' recognised calculate
 *  scripts follow (calc.ts renameInCalcScript). Returns the number of scripts that mention a renamed field but
 *  are not recognised (left as they are). */
export function carryCalcs(out: PDFDocument, roots: readonly PDFObject[], co: readonly PDFObject[], renamed: ReadonlyMap<string, string>): number {
  const c = out.context;
  let left = 0;
  if (renamed.size) {
    const seen = new Set<PDFDict>();
    const walk = (r: PDFObject, depth: number) => {
      const d = c.lookup(r);
      if (!(d instanceof PDFDict) || seen.has(d) || depth > 32) return;
      seen.add(d);
      const aa = d.lookupMaybe(N('AA'), PDFDict);
      for (const [k, a] of aa?.entries() ?? []) {
        const act = c.lookup(a);
        if (!(act instanceof PDFDict) || seen.has(act)) continue; // an action shared by a field and its widget
        seen.add(act);
        const js = scriptOf(c, act);
        if (js === undefined) continue;
        const next = k === N('C') ? renameInCalcScript(js, renamed) : null;
        if (next === null) { if (mentionsField(js, renamed.keys())) left++; continue; }
        if (next !== js) act.set(N('JS'), PDFHexString.fromText(next));
      }
      for (const kid of d.lookupMaybe(N('Kids'), PDFArray)?.asArray() ?? []) walk(kid, depth + 1);
    };
    for (const r of roots) walk(r, 0);
  }
  if (co.length) {
    const acro = out.catalog.getOrCreateAcroForm().dict;
    const have = acro.lookupMaybe(N('CO'), PDFArray);
    const list: PDFObject[] = have ? have.asArray().filter((r) => !(r instanceof PDFRef) || !!c.lookup(r)) : [];
    for (let r of co) {
      // a field that was also its widget may have been split (a page used twice): the field is now the parent
      const d = c.lookup(r);
      if (!(d instanceof PDFDict)) continue;
      if (!d.has(N('T')) && d.get(N('Parent')) instanceof PDFRef) r = d.get(N('Parent'))!;
      if (!list.includes(r)) list.push(r);
    }
    acro.set(N('CO'), c.obj(list));
  }
  return left;
}

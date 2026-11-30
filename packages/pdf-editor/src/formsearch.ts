// Find / replace in the values of form fields that exist in a source PDF: single-line and multiline text fields.
// A match is shown as the widget's box (one hit per match), placed exactly like the editor places the widget
// (widgetRect: rotation, crop, deskew). Replacing changes the field's value in `doc.forms`, nothing else.
// Checkbox, radio, dropdown and list values are not searched; password fields neither.
import { getPage, makeViewport, skewTransform, widgetRect } from './pdf';
import type { FindOptions, ReplaceResult } from './replace';
import { checkpoint, getState, setDoc, setUI } from './store';
import { fieldsReady, sourceCalcs } from './calcLive';
import type { DocState, FormValue, Hit, PageRec, Rect } from './types';

// ---- pure part (scripts/test-formsearch.mjs) ----------------------------------------------------
/** The same pattern the page search builds (replace.ts): literal query, optional case and whole-word rules. */
export function fieldRegex(query: string, o: Pick<FindOptions, 'matchCase' | 'wholeWord'> = {}): RegExp {
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(o.wholeWord ? `(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])` : esc, o.matchCase ? 'gu' : 'giu');
}
/** Number of matches of `re` (a global regex) in a value. */
export const countIn = (value: string, re: RegExp): number => (value ? [...value.matchAll(re)].filter((m) => m[0].length).length : 0);
/** The value with every match replaced (the replacement is literal: no `$&` patterns). */
export const replaceIn = (value: string, re: RegExp, replacement: string): string => value.replace(re, () => replacement);
/** The text a field holds: what was typed into it in the editor, else what the file stores. */
export const fieldText = (stored: unknown, typed: FormValue | undefined): string =>
  typeof typed === 'string' ? typed : typeof stored === 'string' ? stored : '';

/** The parts of a pdf.js widget annotation used here. */
export interface TextWidget {
  subtype?: string; fieldType?: string; fieldName?: string; fieldValue?: unknown; hidden?: boolean;
  readOnly?: boolean; password?: boolean; maxLen?: number; rect: number[];
}
/** A text field whose value is searched: single-line or multiline, visible, not a password. */
export const isSearchable = (a: TextWidget): boolean =>
  a.subtype === 'Widget' && a.fieldType === 'Tx' && !!a.fieldName && !a.hidden && !a.password;

export interface FieldMatch { key: string; value: string; n: number; readOnly: boolean; maxLen: number }
/** The matches in one page's text widgets, in annotation order. `src` = the page's source (keys are
 *  `${src}:${fieldName}`), `forms` = doc.forms. */
export function matchWidgets(widgets: TextWidget[], src: number, forms: DocState['forms'], re: RegExp): (FieldMatch & { a: TextWidget })[] {
  const out: (FieldMatch & { a: TextWidget })[] = [];
  for (const a of widgets) {
    if (!isSearchable(a)) continue;
    const key = `${src}:${a.fieldName}`;
    const value = fieldText(a.fieldValue, forms[key]);
    const n = countIn(value, re);
    if (n) out.push({ a, key, value, n, readOnly: !!a.readOnly, maxLen: a.maxLen && a.maxLen > 0 ? a.maxLen : 0 });
  }
  return out;
}

export interface FieldPlan {
  /** new values by forms key */ values: Record<string, string>;
  replaced: number; readOnly: number; tooLong: number;
}
/** What replacing would do, per field (a field with several widgets counts once). */
export function planFields(matches: FieldMatch[], re: RegExp, replacement: string): FieldPlan {
  const plan: FieldPlan = { values: {}, replaced: 0, readOnly: 0, tooLong: 0 };
  const seen = new Set<string>();
  for (const m of matches) {
    if (seen.has(m.key)) continue;
    seen.add(m.key);
    if (m.readOnly) { plan.readOnly += m.n; continue; }
    const v = replaceIn(m.value, re, replacement);
    // pdf-lib refuses a value longer than /MaxLen (the editor's input does too)
    if (m.maxLen && v.length > m.maxLen) { plan.tooLong += m.n; continue; }
    plan.values[m.key] = v;
    plan.replaced += m.n;
  }
  return plan;
}

// ---- document part ------------------------------------------------------------------------------
/** Annotations of a source page (they come from the file, so they never change). */
const annCache = new Map<string, Promise<TextWidget[]>>();
function widgetsOf(rec: PageRec): Promise<TextWidget[]> {
  const k = `${rec.src}:${rec.index}`;
  let p = annCache.get(k);
  if (!p) {
    p = getPage(rec).then((page) => page.getAnnotations() as Promise<TextWidget[]>);
    p.catch(() => annCache.delete(k));
    annCache.set(k, p);
  }
  return p;
}

async function scan(query: string, o: FindOptions) {
  const out: { rec: PageRec; box: Rect; m: FieldMatch }[] = [];
  if (!query) return out;
  const re = fieldRegex(query, o);
  const doc = getState().doc;
  // a source's calculated fields are searched as they show (calcLive.ts) and are not replaced
  await fieldsReady(doc);
  const calcs = sourceCalcs(doc);
  const forms = { ...doc.forms };
  for (const [k, r] of calcs) forms[k] = r.display;
  for (const rec of doc.pages) {
    if (o.page && rec.id !== o.page) continue;
    const ms = matchWidgets(await widgetsOf(rec), rec.src, forms, re).map((m) => (calcs.has(m.key) ? { ...m, readOnly: true } : m));
    if (!ms.length) continue;
    const page = await getPage(rec);
    const vp = makeViewport(page, rec, 1), k = skewTransform(rec, 1);
    for (const m of ms) out.push({ rec, box: widgetRect(vp, k, m.a.rect), m });
  }
  return out;
}

/** Matches in form field values: `count` per field (as a replace counts them), `hits` one per match on each
 *  widget showing the field, in page order. */
export async function findFieldMatches(query: string, o: FindOptions = {}): Promise<{ count: number; hits: Hit[] }> {
  const found = await scan(query, o);
  const hits: Hit[] = [];
  const seen = new Set<string>();
  let count = 0;
  for (const { rec, box, m } of found) {
    for (let i = 0; i < m.n; i++) hits.push({ page: rec.id, ...box });
    if (!seen.has(m.key)) { seen.add(m.key); count += m.n; }
  }
  return { count, hits };
}

/** Work out the new field values before the page text is replaced (replaceAll may move pages to a new source). */
export async function planFieldReplace(query: string, replacement: string, o: FindOptions = {}): Promise<FieldPlan> {
  if (!query) return { values: {}, replaced: 0, readOnly: 0, tooLong: 0 };
  return planFields((await scan(query, o)).map((f) => f.m), fieldRegex(query, o), replacement);
}

const READ_ONLY = 'Read-only form fields are left as they are.';
const TOO_LONG = 'Form fields the new text would make longer than they allow are left as they are.';

/** Apply the planned values after replaceAll, in the same undo step: replaceAll's checkpoint when it changed
 *  the document, else one of our own. In rewrite mode the pages of a source move to a new source and their
 *  form values to its key: the new values follow them there. Returns the combined result. */
export function commitFieldReplace(plan: FieldPlan, before: DocState, r: ReplaceResult): ReplaceResult {
  const entries = Object.entries(plan.values);
  if (entries.length) {
    const now = getState().doc;
    if (now === before) checkpoint();
    const moved = new Map<number, number>();
    const srcOf = new Map(now.pages.map((p) => [p.id, p.src]));
    for (const p of before.pages) {
      const s = srcOf.get(p.id);
      if (s !== undefined && s !== p.src) moved.set(p.src, s);
    }
    setDoc((d) => {
      const forms = { ...d.forms };
      for (const [k, v] of entries) {
        forms[k] = v;
        const i = k.indexOf(':'), to = moved.get(Number(k.slice(0, i)));
        if (to !== undefined) forms[`${to}:${k.slice(i + 1)}`] = v;
      }
      return { ...d, forms };
    });
    setUI({ hits: [], hit: 0 });
  }
  const reasons = [r.skipped ? r.reason : undefined, plan.readOnly ? READ_ONLY : undefined, plan.tooLong ? TOO_LONG : undefined].filter(Boolean);
  return {
    ...r,
    replaced: r.replaced + plan.replaced,
    skipped: r.skipped + plan.readOnly + plan.tooLong,
    reason: reasons.length ? reasons.join(' ') : undefined,
  };
}

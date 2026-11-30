// Editor side of calculated fields (calc.ts): the text fields a calculation can read, their values as the user
// has typed them, and the live result of each calculated field: Inkvero's own (Obj.calc) and a source PDF's own
// (a field listed in the AcroForm /CO whose /AA /C script calc.ts recognises; never run as JavaScript).
// The results are derived from the document state, never stored in doc.forms: typing stays one undo step, and the
// export (formExport.ts sourceCalcForms) and find in form values (formsearch.ts) read them from here.
import { useSyncExternalStore } from 'react';
import { sources } from './pdf';
import { getState, useStore } from './store';
import { calcDefs, evaluate, formatNumber, formatValue, isNumberKeystroke, isTextKind, parseCalcScript, parseFormat, parseRange } from './calc';
import type { CalcDef, FieldFormat, Range } from './calc';
import type { DocState } from './types';

/** A field of a source PDF as pdf.js reports it (getFieldObjects): its type and value as in the file. */
interface SrcField { type: string; value: unknown }
/** A recognised calculation of a source field (the field's terminal name `name`). */
interface SrcCalc { name: string; script: string; format?: string }
/** A source text field's recognised format, keystroke and validate scripts (only fields that have one). */
export interface FieldRules { format: FieldFormat | null; numeric: boolean; range: Range | null }
interface SrcForm { fields: Record<string, SrcField>; calcs: SrcCalc[]; rules: Record<string, FieldRules> }
const loaded = new Map<number, SrcForm>();
const loading = new Map<number, Promise<void>>();
let version = 0;
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => listeners.delete(f); };

type FieldObj = { id?: string; type?: string; value?: unknown; kidIds?: string[]; actions?: unknown };
/** One action's script from pdf.js's `actions` (a plain object in v6; a Map is accepted too). */
function action(acts: unknown, k: string): string | undefined {
  const v = acts instanceof Map ? acts.get(k) : acts && typeof acts === 'object' ? (acts as Record<string, unknown>)[k] : undefined;
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('\n') || undefined : typeof v === 'string' ? v : undefined;
}

/** Read the fields of one source: values, and the calculations in /CO order. */
async function readSource(s: number): Promise<SrcForm> {
  const src = sources[s];
  const all = await src.pdf.getFieldObjects();
  const fields: Record<string, SrcField> = {};
  const byId = new Map<string, string>(), acts = new Map<string, unknown[]>();
  for (const [name, list] of all ?? []) { // a Map in pdf.js v6
    const objs = list as FieldObj[];
    // a field with widget kids comes first, without a type: read its first widget
    const f = objs.find((x) => x.type);
    if (f) fields[name] = { type: f.type ?? '', value: f.value };
    for (const o of objs) {
      if (o.id) byId.set(o.id, name);
      if (o.actions) acts.set(name, [...(acts.get(name) ?? []), o.actions]);
    }
  }
  const calcs: SrcCalc[] = [];
  let co: string[] | null = null;
  try { co = await src.pdf.getCalculationOrderIds(); } catch { /* none */ }
  const seen = new Set<string>();
  for (const id of co ?? []) {
    const name = byId.get(id);
    if (!name || seen.has(name) || fields[name]?.type !== 'text') continue;
    seen.add(name);
    const a = acts.get(name) ?? [];
    const script = a.map((x) => action(x, 'Calculate')).find(Boolean);
    if (script) calcs.push({ name, script, format: a.map((x) => action(x, 'Format')).find(Boolean) });
  }
  // format (/AA /F), keystroke (/K) and validate (/V) of every text field
  const rules: Record<string, FieldRules> = {};
  for (const [name, a] of acts) {
    if (fields[name]?.type !== 'text') continue;
    const js = (k: string) => a.map((x) => action(x, k)).find(Boolean);
    const f = js('Format'), k = js('Keystroke'), v = js('Validate');
    const r: FieldRules = { format: f ? parseFormat(f) : null, numeric: !!k && isNumberKeystroke(k), range: v ? parseRange(v) : null };
    if (r.format || r.numeric || r.range) rules[name] = r;
  }
  return { fields, calcs, rules };
}

/** Read the fields of the sources the document uses (once per source); later renders see them. */
function load(doc: DocState): Promise<void> {
  const wait: Promise<void>[] = [];
  for (const s of new Set(doc.pages.map((p) => p.src))) {
    if (!sources[s] || loaded.has(s)) continue;
    let p = loading.get(s);
    if (!p) {
      p = readSource(s).then((m) => { loaded.set(s, m); })
        .catch((e) => { console.warn('reading form fields failed', e); loaded.set(s, { fields: {}, calcs: [], rules: {} }); })
        .finally(() => { loading.delete(s); version++; for (const f of listeners) f(); });
      loading.set(s, p);
    }
    wait.push(p);
  }
  return Promise.all(wait).then(() => undefined);
}
/** Wait until the fields of every source the document uses are read (export, find). */
export const fieldsReady = (doc: DocState) => load(doc);

/** The sources in the order their fields win a name: the base (first page's source) first. */
const srcOrder = (doc: DocState) => [...new Set(doc.pages.map((p) => p.src))];

/** The value of the field `name` that is not calculated by Inkvero: a source field (as typed, else as in the
 *  file), else an Inkvero field (empty: Inkvero's own fields are filled in a viewer), else undefined. */
export function fieldValue(doc: DocState, name: string): unknown {
  for (const s of srcOrder(doc)) {
    const f = loaded.get(s)?.fields[name];
    if (!f) continue;
    const v = doc.forms[`${s}:${name}`];
    return v !== undefined ? (Array.isArray(v) ? v[0] ?? '' : v) : f.value;
  }
  return doc.objs.some((o) => o.type === 'field' && o.name === name) ? '' : undefined;
}

/** The text field names a calculation can read: the sources' text fields, then Inkvero's text fields. */
export function textFieldNames(doc: DocState): string[] {
  const out = new Set<string>();
  for (const s of srcOrder(doc)) for (const [n, f] of Object.entries(loaded.get(s)?.fields ?? {})) if (f.type === 'text') out.add(n);
  for (const o of doc.objs) if (o.type === 'field' && isTextKind(o) && o.name) out.add(o.name);
  return [...out];
}

/** Does a field of this name exist (in a source the document uses, or made in Inkvero)? */
export const fieldExists = (doc: DocState, name: string) => fieldValue(doc, name) !== undefined;

const loadedVersion = () => version;
const useLoaded = () => useSyncExternalStore(subscribe, loadedVersion, loadedVersion);

/** The text field names (see textFieldNames), re-read when the sources' fields are known. */
export function useTextFieldNames(): string[] {
  useLoaded();
  const doc = useStore((s) => s.doc);
  load(doc);
  return textFieldNames(doc);
}

/** A calculated field's result: the number, what the field shows, and a description for a tooltip. */
export interface CalcResult { value: number; display: string; text: string }
interface Results {
  /** every result: Inkvero field name, or `${src}:${name}` (a doc.forms key) for a source field */
  all: Map<string, number>;
  /** the source fields that are calculated, by doc.forms key */
  src: Map<string, CalcResult>;
}

/** Every definition: Inkvero's (names as they are; a name a source has reads that source's field) and the sources'
 *  recognised ones (named by forms key). `value(key)` reads a field that is not calculated. */
function definitions(doc: DocState) {
  const order = srcOrder(doc);
  const where = new Map<string, { s: number; name: string }>();
  for (const s of order) for (const name of Object.keys(loaded.get(s)?.fields ?? {})) where.set(`${s}:${name}`, { s, name });
  const inkvero = new Set(doc.objs.flatMap((o) => (o.type === 'field' && o.name ? [o.name] : [])));
  const firstSrc = (n: string) => { for (const s of order) if (loaded.get(s)?.fields[n]) return `${s}:${n}`; return n; };
  const defs: CalcDef[] = calcDefs(doc.objs).map((d) => ({ name: d.name, op: d.op, fields: d.fields.map(firstSrc) }));
  const meta = new Map<string, { text: string; format: FieldFormat | null }>();
  for (const s of order) {
    const sf = loaded.get(s);
    if (!sf) continue;
    const names = Object.keys(sf.fields);
    // a name refers to that field, or to a parent: every terminal field below it (as getField(p).getArray())
    const expand = (n: string) => (sf.fields[n] ? [`${s}:${n}`] : names.filter((m) => m.startsWith(n + '.')).map((m) => `${s}:${m}`));
    for (const c of sf.calcs) {
      const p = parseCalcScript(c.script);
      if (!p) continue;
      const key = `${s}:${c.name}`;
      if (p.expr) {
        const fs = p.fields.map((n) => (sf.fields[n] ? `${s}:${n}` : inkvero.has(n) ? n : null));
        if (fs.some((f) => f === null)) continue; // getField would fail: not recalculated
        defs.push({ name: key, op: 'sum', fields: fs as string[], expr: p.expr });
      } else {
        defs.push({ name: key, op: p.op, fields: p.fields.flatMap((n) => { const e = expand(n); return e.length ? e : inkvero.has(n) ? [n] : []; }) });
      }
      meta.set(key, { text: p.text, format: c.format ? parseFormat(c.format) : null });
    }
  }
  const value = (k: string): unknown => {
    const w = where.get(k);
    if (w) {
      const v = doc.forms[k];
      return v !== undefined ? (Array.isArray(v) ? v[0] ?? '' : v) : loaded.get(w.s)!.fields[w.name].value;
    }
    return inkvero.has(k) ? '' : undefined;
  };
  return { defs, meta, value };
}

let cache: { key: unknown[]; r: Results } | null = null;
/** The results for this state (cached while forms, objects, pages and the loaded sources are the same). */
function results(doc: DocState): Results {
  const key = [doc.forms, doc.objs, doc.pages, version];
  if (cache && cache.key.every((k, i) => k === key[i])) return cache.r;
  const { defs, meta, value } = definitions(doc);
  const all = evaluate(defs, value).results;
  const src = new Map<string, CalcResult>();
  for (const [k, m] of meta) {
    const v = all.get(k);
    if (v === undefined) continue; // in a cycle, or no finite result: left alone
    src.set(k, { value: v, display: (m.format && formatValue(v, m.format)) ?? formatNumber(v), text: m.text });
  }
  cache = { key, r: { all, src } };
  return cache.r;
}

/** The calculated source fields by doc.forms key (fields not read yet are missing: see fieldsReady). */
export function sourceCalcs(doc: DocState): Map<string, CalcResult> {
  load(doc);
  return results(doc).src;
}

/** The live result of a calculated source field (`key` = `${src}:${fieldName}`), or null. */
export function useSourceCalc(key: string): CalcResult | null {
  useLoaded();
  return useStore((s) => sourceCalcs(s.doc).get(key) ?? null);
}

/** The recognised format / keystroke / validate rules of a source text field (`key` = `${src}:${fieldName}`). */
export function fieldRules(doc: DocState, key: string): FieldRules | null {
  load(doc);
  const i = key.indexOf(':');
  return loaded.get(Number(key.slice(0, i)))?.rules[key.slice(i + 1)] ?? null;
}
/** fieldRules, re-read when the sources' fields are known. */
export function useFieldRules(key: string): FieldRules | null {
  useLoaded();
  return useStore((s) => fieldRules(s.doc, key));
}

/** The live result of the calculated field `name`, formatted ('' when it is not calculated). */
export function useCalcValue(name: string | undefined): string {
  useLoaded();
  return useStore((s) => {
    if (!name) return '';
    load(s.doc);
    if (!calcDefs(s.doc.objs).some((d) => d.name === name)) return '';
    const r = results(s.doc).all.get(name);
    return r === undefined ? '' : formatNumber(r);
  });
}

/** For tests and the console: the current results (Inkvero fields by name, source fields by forms key). */
export function liveResults(): Map<string, number> {
  const doc = getState().doc;
  load(doc);
  return results(doc).all;
}

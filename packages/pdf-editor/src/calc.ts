// Simple calculated form fields (Obj.calc): sum, product, average, minimum or maximum of other text fields, as
// Acrobat's AFSimple_Calculate does it. Pure: the editor (calcLive.ts) and the export (formExport.ts) give the
// field values. Behaviour follows pdf.js's AFSimple_Calculate (scripting_api/aform.js): a name that is no field
// is skipped (not counted), a value that is not a number counts as 0, no values at all gives 0, the result is
// rounded to 6 decimals.
import type { CalcOp, Obj } from './types';

export const CALC_OPS: [CalcOp, string][] = [
  ['sum', 'Sum'], ['product', 'Product'], ['average', 'Average'], ['min', 'Minimum'], ['max', 'Maximum'],
];
/** The AFSimple_Calculate function names. */
export const CALC_FN: Record<CalcOp, string> = { sum: 'SUM', product: 'PRD', average: 'AVG', min: 'MIN', max: 'MAX' };

/** A field value as a number, or null (AFMakeNumber: trims, takes the first comma as the decimal point). */
export function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const n = parseFloat(v.trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** The result for these field values (one per existing source field). */
export function calculate(op: CalcOp, values: readonly unknown[]): number {
  const xs = values.map((v) => toNumber(v) ?? 0);
  if (!xs.length) return 0;
  let r: number;
  switch (op) {
    case 'sum': r = xs.reduce((a, b) => a + b, 0); break;
    case 'product': r = xs.reduce((a, b) => a * b, 1); break;
    case 'average': r = xs.reduce((a, b) => a + b, 0) / xs.length; break;
    case 'min': r = Math.min(...xs); break;
    case 'max': r = Math.max(...xs); break;
  }
  return Math.round(1e6 * r) / 1e6;
}

/** A number as a field shows it: no trailing zeros, at most 6 decimals, no exponent for ordinary sizes. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '';
  const r = Math.round(n * 1e6) / 1e6;
  if (Object.is(r, -0) || r === 0) return '0';
  return Math.abs(r) >= 1e21 ? String(r) : r.toFixed(6).replace(/\.?0+$/, '');
}

/** The JavaScript of the field's calculate action. */
export function calcScript(op: CalcOp, names: readonly string[]): string {
  return `AFSimple_Calculate(${JSON.stringify(CALC_FN[op])}, new Array(${names.map((n) => JSON.stringify(n)).join(', ')}));`;
}

/** A calculated field: its name and what it computes. With `expr`, the result is that expression over the values of
 *  `fields` (by position, Expr `field` = index), and `op` is not used. */
export interface CalcDef { name: string; op: CalcOp; fields: readonly string[]; expr?: Expr }

/** The calculated Inkvero fields of `objs`: text fields (one or several lines) with a calculation and a name. */
export function calcDefs(objs: readonly Obj[]): (CalcDef & { id: string })[] {
  return objs.flatMap((o) => (o.type === 'field' && isTextKind(o) && o.calc && o.name
    ? [{ id: o.id, name: o.name, op: o.calc.op, fields: o.calc.fields }] : []));
}
export const isTextKind = (o: Pick<Obj, 'kind'>) => (o.kind ?? 'text') === 'text' || o.kind === 'multiline';

/** A dependency cycle through `name` if it computed from `fields` (the other definitions as in `defs`), as the
 *  list of names around it (starting and ending with `name`), else null. */
export function cycleThrough(defs: readonly CalcDef[], name: string, fields: readonly string[]): string[] | null {
  const deps = new Map<string, readonly string[]>();
  for (const d of defs) if (d.name !== name && !deps.has(d.name)) deps.set(d.name, d.fields);
  deps.set(name, fields);
  const seen = new Set<string>();
  const walk = (n: string, path: string[]): string[] | null => {
    for (const m of deps.get(n) ?? []) {
      if (m === name) return [...path, m];
      if (seen.has(m)) continue;
      seen.add(m);
      const r = walk(m, [...path, m]);
      if (r) return r;
    }
    return null;
  };
  return walk(name, [name]);
}

/** Evaluate every definition, sources first. `value(name)`: the value of a field that is not calculated, or
 *  undefined when there is no such field. Definitions in a cycle (refused by the editor) and second definitions
 *  of a name are left out. Returns name -> result, and `order`: the names in calculation order (each after the
 *  calculated fields it reads). */
export function evaluate(defs: readonly CalcDef[], value: (name: string) => unknown): { results: Map<string, number>; order: string[] } {
  const byName = new Map<string, CalcDef>();
  for (const d of defs) if (!byName.has(d.name)) byName.set(d.name, d);
  // a name in a cycle is read as a plain field (every member of the cycle, not just the first one found)
  const all = [...byName.values()];
  for (const d of all.filter((x) => cycleThrough(all, x.name, x.fields))) byName.delete(d.name);
  const results = new Map<string, number>(), order: string[] = [];
  const run = (n: string) => {
    if (results.has(n)) return;
    const d = byName.get(n)!;
    const vals: unknown[] = [];
    for (const m of d.fields) {
      if (byName.has(m)) { run(m); vals.push(results.get(m)); continue; }
      const v = value(m);
      if (v !== undefined || d.expr) vals.push(v); // an expression reads by position
    }
    const r = d.expr ? evalExpr(d.expr, vals) : calculate(d.op, vals);
    if (r !== null) results.set(n, r); // an expression without a finite result leaves the field alone
    order.push(n);
  };
  for (const n of byName.keys()) run(n);
  return { results, order };
}

// ---- a source PDF's own calculations (calcLive.ts, formExport.ts) ---------------------------------------------
// The script text of a field's /AA /C (calculate) and /AA /F (format) actions is recognised, never run:
// - AFSimple_Calculate("SUM"|"PRD"|"AVG"|"MIN"|"MAX", new Array("a", ...) | ["a", ...] | "a, b");
// - event.value = <expression>; with + - * / ( ) unary minus, numbers and [this.]getField("a").value;
// - event.value = <expression>; also with AFMakeNumber(x), Number(x), +x and .valueAsString;
// - AFNumber_Format(nDec, sepStyle, negStyle, currStyle, strCurrency, bCurrencyPrepend), and the formats below.
// Anything else gives null: that field is not recalculated / not formatted.

/** An arithmetic expression over field values (`field`: index into the definition's `fields`). */
export type Expr =
  | { k: 'num'; v: number }
  | { k: 'field'; i: number }
  | { k: 'neg'; a: Expr }
  | { k: 'bin'; op: '+' | '-' | '*' | '/'; a: Expr; b: Expr };

/** A token: kind, value (a string's decoded text), and where it is in the script (`s` .. `e`). */
type Tok = { t: 'str' | 'num' | 'id' | 'p'; v: string; s: number; e: number };
/** JavaScript-like tokens; null on anything unexpected (a regex, a template string, an unclosed string). */
function tokens(js: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  while (i < js.length) {
    const ch = js[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '"' || ch === "'") {
      let v = '', j = i + 1;
      for (; j < js.length && js[j] !== ch; j++) {
        if (js[j] === '\n') return null;
        if (js[j] === '\\') { j++; const e = js[j]; v += e === 'n' ? '\n' : e === 't' ? '\t' : e ?? ''; } else v += js[j];
      }
      if (j >= js.length) return null;
      out.push({ t: 'str', v, s: i, e: j + 1 }); i = j + 1; continue;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(js.slice(i));
    if (num) { out.push({ t: 'num', v: num[0], s: i, e: i + num[0].length }); i += num[0].length; continue; }
    const id = /^[A-Za-z_$][\w$]*/.exec(js.slice(i));
    if (id) { out.push({ t: 'id', v: id[0], s: i, e: i + id[0].length }); i += id[0].length; continue; }
    if ('()[],;.=+-*/'.includes(ch)) { out.push({ t: 'p', v: ch, s: i, e: i + 1 }); i++; continue; }
    return null;
  }
  return out;
}

class Reader {
  i = 0;
  readonly ts: Tok[];
  constructor(ts: Tok[]) { this.ts = ts; }
  peek(v?: string, t: Tok['t'] = 'p') { const x = this.ts[this.i]; return x && x.t === t && (v === undefined || x.v === v) ? x : null; }
  take(v?: string, t: Tok['t'] = 'p') { const x = this.peek(v, t); if (x) this.i++; return x; }
  need(v?: string, t: Tok['t'] = 'p') { const x = this.take(v, t); if (!x) throw new Error('syntax'); return x; }
  /** Optional semicolons, then the end. */
  end() { while (this.take(';')); return this.i === this.ts.length; }
}

/** A recognised calculation: AFSimple_Calculate (`op`, `fields` as written, maybe parent names) or an expression
 *  (`expr` over `fields`, terminal names), plus a short description for a tooltip. */
export type SourceCalc = { op: CalcOp; fields: string[]; expr?: undefined; text: string } | { op?: undefined; fields: string[]; expr: Expr; text: string };

const OPS: Record<string, CalcOp> = { SUM: 'sum', PRD: 'product', AVG: 'average', MIN: 'min', MAX: 'max' };
const OP_TEXT: Record<CalcOp, string> = { sum: 'sum', product: 'product', average: 'average', min: 'minimum', max: 'maximum' };

/** Where a recognised calculate script names fields: a string token holding one name, or (`list`) a comma list
 *  string of names (AFMakeArrayFromList). */
interface NameRef { tok: Tok; list: boolean }

/** Recognise the JavaScript of a calculate action, or null. */
export function parseCalcScript(js: string): SourceCalc | null {
  return parseCalc(js)?.calc ?? null;
}

function parseCalc(js: string): { calc: SourceCalc; refs: NameRef[] } | null {
  const ts = tokens(js);
  if (!ts?.length) return null;
  const r = new Reader(ts);
  const refs: NameRef[] = [];
  try {
    if (r.take('AFSimple_Calculate', 'id')) {
      r.need('(');
      const op = OPS[r.need(undefined, 'str').v];
      if (!op) return null;
      r.need(',');
      const fields: string[] = [];
      const name = () => { const t = r.need(undefined, 'str'); refs.push({ tok: t, list: false }); fields.push(t.v); };
      const list = (close: string) => {
        if (r.take(close)) return;
        do name(); while (r.take(','));
        r.need(close);
      };
      if (r.take('new', 'id')) { r.need('Array', 'id'); r.need('('); list(')'); }
      else if (r.take('[')) list(']');
      else { const t = r.need(undefined, 'str'); refs.push({ tok: t, list: true }); fields.push(...t.v.split(/, ?/).filter(Boolean)); }
      r.need(')');
      if (!r.end()) return null;
      return { calc: { op, fields, text: `${OP_TEXT[op]} of ${fields.join(', ')}` }, refs };
    }
    r.need('event', 'id'); r.need('.'); r.need('value', 'id'); r.need('=');
    const fields: string[] = [];
    const ref = (n: string) => { const k = fields.indexOf(n); return k >= 0 ? k : fields.push(n) - 1; };
    const sum = (): Expr => {
      let a = prod();
      for (let o; (o = r.take('+') ?? r.take('-'));) a = { k: 'bin', op: o.v as '+' | '-', a, b: prod() };
      return a;
    };
    const prod = (): Expr => {
      let a = unary();
      for (let o; (o = r.take('*') ?? r.take('/'));) a = { k: 'bin', op: o.v as '*' | '/', a, b: unary() };
      return a;
    };
    // every value is read as a number already, so AFMakeNumber(x), Number(x) and +x are x
    const unary = (): Expr => {
      if (r.take('-')) return { k: 'neg', a: unary() };
      if (r.take('+')) return unary();
      const n = r.take(undefined, 'num');
      if (n) return { k: 'num', v: Number(n.v) };
      if (r.take('(')) { const e = sum(); r.need(')'); return e; }
      if (r.take('AFMakeNumber', 'id') || r.take('Number', 'id')) { r.need('('); const e = sum(); r.need(')'); return e; }
      if (r.take('this', 'id')) r.need('.');
      r.need('getField', 'id'); r.need('(');
      const t = r.need(undefined, 'str');
      refs.push({ tok: t, list: false });
      r.need(')'); r.need('.');
      if (!r.take('value', 'id')) r.need('valueAsString', 'id');
      return { k: 'field', i: ref(t.v) };
    };
    const expr = sum();
    if (!r.end()) return null;
    return { calc: { expr, fields, text: exprText(expr, fields) }, refs };
  } catch { return null; }
}

/** The field a name in a script refers to, after the roots in `renamed` (old root name -> new) got new names: the
 *  name itself, a root, or a name below a root (`root.kid`). Undefined when it does not change. */
function renamedName(n: string, renamed: ReadonlyMap<string, string>): string | undefined {
  const root = n.split('.')[0];
  const to = renamed.get(root);
  return to === undefined ? undefined : to + n.slice(root.length);
}

/** A calculate script with the field names in it renamed (`renamed`: old root name -> new), or null when the
 *  script is not recognised (then it is not touched). The rest of the text stays as it was. */
export function renameInCalcScript(js: string, renamed: ReadonlyMap<string, string>): string | null {
  const p = parseCalc(js);
  if (!p) return null;
  let out = '', at = 0;
  for (const { tok, list } of [...p.refs].sort((x, y) => x.tok.s - y.tok.s)) {
    const next = list
      ? (tok.v.split(/, ?/).some((n) => renamedName(n, renamed) !== undefined) ? tok.v.split(/(, ?)/).map((n, i) => (i % 2 ? n : renamedName(n, renamed) ?? n)).join('') : undefined)
      : renamedName(tok.v, renamed);
    if (next === undefined) continue;
    out += js.slice(at, tok.s) + JSON.stringify(next);
    at = tok.e;
  }
  return out + js.slice(at);
}

/** Does a script that is not recognised mention one of these field names (old root names) as a quoted string? */
export function mentionsField(js: string, names: Iterable<string>): boolean {
  for (const n of names) {
    const q = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`["'](?:[^"'\\n]*, ?)?${q}(?:\\.[^"'\\n]*)?(?:, ?[^"'\\n]*)?["']`).test(js)) return true;
  }
  return false;
}

/** The expression as a person reads it: field names and numbers. */
export function exprText(e: Expr, fields: readonly string[], outer = 0): string {
  const rank = (x: Expr) => (x.k === 'bin' ? (x.op === '+' || x.op === '-' ? 1 : 2) : 3);
  switch (e.k) {
    case 'num': return String(e.v);
    case 'field': return fields[e.i];
    case 'neg': return '-' + exprText(e.a, fields, 3);
    case 'bin': {
      const me = rank(e);
      const s = `${exprText(e.a, fields, me)} ${e.op} ${exprText(e.b, fields, me + 1)}`;
      return me < outer ? `(${s})` : s;
    }
  }
}

/** Evaluate an expression (values by field index; a value that is not a number counts as 0, as for
 *  AFSimple_Calculate). Null when the result is not finite (division by zero). Rounded to 6 decimals. */
export function evalExpr(e: Expr, vals: readonly unknown[]): number | null {
  const ev = (x: Expr): number => {
    switch (x.k) {
      case 'num': return x.v;
      case 'field': return toNumber(vals[x.i]) ?? 0;
      case 'neg': return -ev(x.a);
      case 'bin': {
        const a = ev(x.a), b = ev(x.b);
        return x.op === '+' ? a + b : x.op === '-' ? a - b : x.op === '*' ? a * b : a / b;
      }
    }
  };
  const r = ev(e);
  return Number.isFinite(r) ? Math.round(1e6 * r) / 1e6 : null;
}

/** AFNumber_Format's arguments. */
export interface NumFormat { dec: number; sep: number; neg: number; currency: string; prepend: boolean }

/** Recognise the JavaScript of a format action as AFNumber_Format, or null. */
export function parseNumberFormat(js: string): NumFormat | null {
  const ts = tokens(js);
  if (!ts?.length) return null;
  const r = new Reader(ts);
  try {
    r.need('AFNumber_Format', 'id'); r.need('(');
    const num = () => { const m = r.take('-') ? -1 : 1; return m * Number(r.need(undefined, 'num').v); };
    const dec = num(); r.need(',');
    const sep = num(); r.need(',');
    const neg = num(); r.need(',');
    num(); r.need(','); // currStyle: unused by Acrobat
    const currency = r.need(undefined, 'str').v; r.need(',');
    const b = r.take(undefined, 'id') ?? r.take(undefined, 'num');
    if (!b || !['true', 'false', '0', '1'].includes(b.v)) return null;
    r.need(')');
    if (!r.end()) return null;
    return { dec: Math.max(0, Math.min(20, Math.floor(dec))), sep: Math.max(0, Math.min(4, Math.floor(sep))), neg, currency, prepend: b.v === 'true' || b.v === '1' };
  } catch { return null; }
}

/** A number as AFNumber_Format shows it (pdf.js aform.js + util.printf): separator styles 0 "1,234.56",
 *  1 "1234.56", 2 "1.234,56", 3 "1234,56", 4 "1'234.56"; negative styles 0 minus, 1 red (no sign; the colour is
 *  not kept), 2 parentheses, 3 red parentheses. */
export function formatAF(n: number, f: NumFormat): string {
  const [ts, ds] = [[',', '.'], ['', '.'], ['.', ','], ['', ','], ["'", '.']][f.sep];
  const neg = n < 0 && Number(Math.abs(n).toFixed(f.dec)) !== 0;
  const [int, frac] = Math.abs(n).toFixed(f.dec).split('.');
  const body = int.replace(/\B(?=(\d{3})+(?!\d))/g, ts) + (frac ? ds + frac : '');
  const paren = neg && (f.neg === 2 || f.neg === 3);
  const minus = neg && f.neg === 0 ? '-' : '';
  return f.prepend
    ? `${minus}${paren ? '(' : ''}${f.currency}${body}${paren ? ')' : ''}`
    : `${paren ? '(' : ''}${minus}${body}${f.currency}${paren ? ')' : ''}`;
}

// ---- other recognised format / keystroke / validate scripts (never run: the call is recognised by its text) ----
// /AA /F: AFNumber_Format, AFPercent_Format(nDec, sepStyle[, bPercentPrepend]), AFDate_FormatEx("fmt"),
//   AFDate_Format(n), AFTime_Format(n), AFSpecial_Format(0..3). /AA /K: AFNumber_Keystroke (a numeric field).
// /AA /V: AFRange_Validate(bGreaterThan, nGreaterThan, bLessThan, nLessThan).

/** A recognised display format of a field. */
export type FieldFormat =
  | { k: 'number'; f: NumFormat }
  | { k: 'percent'; dec: number; sep: number; prepend: boolean }
  | { k: 'date'; fmt: string }
  | { k: 'special'; n: 0 | 1 | 2 | 3 };

/** AFDate_Format's and AFTime_Format's numbered presets (pdf.js aform.js). */
export const DATE_PRESETS = ['m/d', 'm/d/yy', 'mm/dd/yy', 'mm/yy', 'd-mmm', 'd-mmm-yy', 'dd-mmm-yy', 'yy-mm-dd', 'mmm-yy', 'mmmm-yy',
  'mmm d, yyyy', 'mmmm d, yyyy', 'm/d/yy h:MM tt', 'm/d/yy HH:MM'];
export const TIME_PRESETS = ['HH:MM', 'h:MM tt', 'HH:MM:ss', 'h:MM:ss tt'];

type Arg = { n: number } | { s: string } | { b: boolean };
/** A single call `fn(args)` of numbers, strings and booleans, with optional semicolons; null otherwise. */
function parseCall(js: string): { fn: string; args: Arg[] } | null {
  const ts = tokens(js);
  if (!ts?.length) return null;
  const r = new Reader(ts);
  try {
    const fn = r.need(undefined, 'id').v;
    r.need('(');
    const args: Arg[] = [];
    if (!r.take(')')) {
      do {
        const m = r.take('-') ? -1 : (r.take('+'), 1);
        const n = r.take(undefined, 'num'), str = !n && m === 1 ? r.take(undefined, 'str') : null;
        const b = !n && !str && m === 1 ? r.take('true', 'id') ?? r.take('false', 'id') : null;
        if (n) args.push({ n: m * Number(n.v) });
        else if (str) args.push({ s: str.v });
        else if (b) args.push({ b: b.v === 'true' });
        else return null;
      } while (r.take(','));
      r.need(')');
    }
    return r.end() ? { fn, args } : null;
  } catch { return null; }
}
const argNum = (a: Arg | undefined) => (a && 'n' in a ? a.n : a && 'b' in a ? Number(a.b) : a && 's' in a ? toNumber(a.s) : null);

/** Recognise the JavaScript of a format action, or null. */
export function parseFormat(js: string): FieldFormat | null {
  const nf = parseNumberFormat(js);
  if (nf) return { k: 'number', f: nf };
  const c = parseCall(js);
  if (!c) return null;
  const [a0, a1, a2] = c.args;
  switch (c.fn) {
    case 'AFPercent_Format': {
      const dec = argNum(a0), sep = argNum(a1);
      if (dec === null || sep === null || dec < 0 || c.args.length > 3) return null;
      return { k: 'percent', dec: Math.min(20, Math.floor(dec)), sep: Math.max(0, Math.min(4, Math.floor(sep))), prepend: !!(a2 && argNum(a2)) };
    }
    case 'AFDate_FormatEx': case 'AFTime_FormatEx':
      return c.args.length === 1 && 's' in a0 && a0.s ? { k: 'date', fmt: a0.s } : null;
    case 'AFDate_Format': case 'AFTime_Format': {
      if (c.args.length !== 1) return null;
      if ('s' in a0 && a0.s && toNumber(a0.s) === null) return { k: 'date', fmt: a0.s };
      const presets = c.fn === 'AFDate_Format' ? DATE_PRESETS : TIME_PRESETS, n = argNum(a0);
      return n !== null && Number.isInteger(n) && presets[n] ? { k: 'date', fmt: presets[n] } : null;
    }
    case 'AFSpecial_Format': {
      const n = argNum(a0);
      return c.args.length === 1 && (n === 0 || n === 1 || n === 2 || n === 3) ? { k: 'special', n } : null;
    }
  }
  return null;
}

/** What a field with this format shows for `v` (a typed text or a calculated number); null when the value cannot
 *  be read in that format (then the field shows it as typed). Empty stays empty. */
export function formatValue(v: unknown, f: FieldFormat): string | null {
  const text = typeof v === 'number' ? formatNumber(v) : typeof v === 'string' ? v : null;
  if (text === null) return null;
  if (!text.trim()) return '';
  switch (f.k) {
    case 'number': { const n = toNumber(v); return n === null ? null : formatAF(n, f.f); }
    case 'percent': {
      const n = toNumber(v);
      if (n === null) return null;
      const body = formatAF(n * 100, { dec: f.dec, sep: f.sep, neg: 0, currency: '', prepend: true });
      return f.prepend ? `%${body}` : `${body}%`;
    }
    case 'date': { const d = parseDate(text, f.fmt); return d ? printDate(f.fmt, d) : null; }
    case 'special': {
      const ds = text.replace(/\D/g, '');
      if (/[^\d\s().+-]/.test(text)) return null;
      const g = (...ns: number[]) => { let i = 0; return ns.map((n) => ds.slice(i, (i += n))); };
      if (f.n === 0) return ds.length === 5 ? ds : null;
      if (f.n === 1) return ds.length === 9 ? g(5, 4).join('-') : null;
      if (f.n === 3) return ds.length === 9 ? g(3, 2, 4).join('-') : null;
      if (ds.length === 10) { const [a, b, c] = g(3, 3, 4); return `(${a}) ${b}-${c}`; }
      return ds.length === 7 ? g(3, 4).join('-') : null;
    }
  }
}

/** A date and time as read from a field. */
export interface DateParts { y: number; m: number; d: number; H: number; M: number; s: number }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const FMT_TOKEN = /yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|HH|H|hh|h|MM|M|ss|s|tt|t/g;

/** Read a typed date (and time) for the format `fmt`: the numbers in the order the format has them (day, month,
 *  year, hours, minutes, seconds), a month written as a name (at least 3 letters) anywhere, am / pm; or an ISO
 *  date (2026-03-05). A two-digit year is 19xx from 50 on, else 20xx (as Acrobat). Parts the format does not
 *  have: day 1, month January, this year, time 0:00. Null when the text is not such a date. */
export function parseDate(text: string, fmt: string, now = new Date()): DateParts | null {
  const out: DateParts = { y: now.getFullYear(), m: 1, d: 1, H: 0, M: 0, s: 0 };
  const iso = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*$/.exec(text);
  let pm: boolean | null = null;
  if (iso) {
    [out.y, out.m, out.d, out.H, out.M, out.s] = iso.slice(1).map((x) => Number(x ?? 0));
  } else {
    const kinds: ('d' | 'm' | 'y' | 'H' | 'M' | 's')[] = [];
    for (const t of fmt.match(FMT_TOKEN) ?? []) {
      const k = ({ h: 'H', H: 'H', y: 'y', m: 'm', d: 'd', M: 'M', s: 's' } as const)[t[0] as 'h'];
      if (!k || t.startsWith('ddd') || kinds.includes(k)) continue;
      kinds.push(k);
    }
    const nums: number[] = [], numLen: number[] = [];
    let month: number | null = null;
    for (const w of text.match(/\d+|[A-Za-z]+|[^\s\dA-Za-z]/g) ?? []) {
      if (/^\d+$/.test(w)) { nums.push(Number(w)); numLen.push(w.length); continue; }
      if (/^[^A-Za-z]$/.test(w)) { if (!'/-.,:'.includes(w)) return null; continue; }
      const lw = w.toLowerCase();
      if (/^(am?|pm?)$/.test(lw)) { pm = lw[0] === 'p'; continue; }
      const mi = lw.length >= 3 ? MONTHS.findIndex((n) => n.toLowerCase().startsWith(lw)) : -1;
      if (mi >= 0 && month === null) { month = mi + 1; continue; }
      if (lw.length >= 3 && DAYS.some((n) => n.toLowerCase().startsWith(lw))) continue;
      return null;
    }
    const numeric = kinds.filter((k) => !(k === 'm' && month !== null));
    const dateKinds = numeric.filter((k) => k === 'd' || k === 'm' || k === 'y').length;
    // the date numbers are needed; a time may be left off (or its seconds)
    if (nums.length < Math.max(1, dateKinds) || nums.length > numeric.length) return null;
    if (month !== null) out.m = month;
    nums.forEach((n, i) => {
      const k = numeric[i];
      if (k === 'y') {
        if (numLen[i] !== 2 && numLen[i] !== 4) { out.y = NaN; return; }
        out.y = numLen[i] === 2 ? (n < 50 ? 2000 + n : 1900 + n) : n;
      } else out[k] = n;
    });
  }
  if (pm !== null) {
    if (out.H < 1 || out.H > 12) return null;
    out.H = (out.H % 12) + (pm ? 12 : 0);
  }
  const dim = new Date(Date.UTC(out.y, out.m, 0)).getUTCDate();
  if (!Number.isInteger(out.y) || out.y < 1 || out.m < 1 || out.m > 12 || out.d < 1 || out.d > dim) return null;
  if (out.H > 23 || out.M > 59 || out.s > 59) return null;
  return out;
}

/** A date as util.printd shows it for `fmt` (d dd ddd dddd m mm mmm mmmm yy yyyy H HH h hh M MM s ss tt). */
export function printDate(fmt: string, p: DateParts): string {
  const z = (n: number) => String(n).padStart(2, '0');
  const h12 = p.H % 12 || 12;
  const wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  const map: Record<string, string> = {
    yyyy: String(p.y).padStart(4, '0'), yy: z(p.y % 100), mmmm: MONTHS[p.m - 1], mmm: MONTHS[p.m - 1].slice(0, 3), mm: z(p.m), m: String(p.m),
    dddd: DAYS[wd], ddd: DAYS[wd].slice(0, 3), dd: z(p.d), d: String(p.d), HH: z(p.H), H: String(p.H), hh: z(h12), h: String(h12),
    MM: z(p.M), M: String(p.M), ss: z(p.s), s: String(p.s), tt: p.H < 12 ? 'am' : 'pm', t: p.H < 12 ? 'a' : 'p',
  };
  return fmt.replace(FMT_TOKEN, (t) => map[t]);
}

/** Is the keystroke script AFNumber_Keystroke (a field for numbers)? */
export const isNumberKeystroke = (js: string) => parseCall(js)?.fn === 'AFNumber_Keystroke';

/** AFRange_Validate's bounds (inclusive); a missing bound is null. */
export interface Range { min: number | null; max: number | null }
/** Recognise AFRange_Validate(bGreaterThan, nGreaterThan, bLessThan, nLessThan), or null. */
export function parseRange(js: string): Range | null {
  const c = parseCall(js);
  if (c?.fn !== 'AFRange_Validate' || c.args.length !== 4) return null;
  const [bg, ng, bl, nl] = c.args.map(argNum);
  if (bg === null || bl === null) return null;
  const r = { min: bg ? ng : null, max: bl ? nl : null };
  return (bg && ng === null) || (bl && nl === null) || (r.min === null && r.max === null) ? null : r;
}

/** The hint for a value outside the range (as Acrobat warns, never blocks), or null when it is fine. Empty and
 *  non-numbers are not checked (AFRange_Validate does not either). */
export function rangeHint(v: unknown, r: Range): string | null {
  if (typeof v === 'string' && !v.trim()) return null;
  const n = toNumber(v);
  if (n === null) return null;
  if ((r.min === null || n >= r.min) && (r.max === null || n <= r.max)) return null;
  const f = (x: number) => formatNumber(x);
  return r.min !== null && r.max !== null ? `Out of range: must be from ${f(r.min)} to ${f(r.max)}`
    : r.min !== null ? `Out of range: must be at least ${f(r.min)}` : `Out of range: must be at most ${f(r.max!)}`;
}

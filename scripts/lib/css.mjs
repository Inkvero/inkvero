// A small CSS reader for the packages' own stylesheets: enough to bundle `@import`s and to check (or apply) that
// every rule is scoped under a component's root class. Not a general CSS parser: it knows comments, strings,
// blocks, at-rules with and without blocks, and plain rules.
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Inline `@import "x.css";` lines (relative paths only), recursively. */
export function bundleCss(file, seen = new Set()) {
  const abs = path.resolve(file);
  if (seen.has(abs)) return '';
  seen.add(abs);
  const src = readFileSync(abs, 'utf8');
  return src.replace(/^@import\s+(?:url\()?['"]([^'"]+)['"]\)?\s*;\s*$/gm, (_, rel) =>
    `/* ${path.basename(rel)} */\n` + bundleCss(path.join(path.dirname(abs), rel), seen).trim() + '\n');
}

/** Split CSS into top-level items: { kind: 'comment' | 'at' | 'rule', prelude, body, text }. */
export function parse(css) {
  const items = [];
  let i = 0;
  const n = css.length;
  while (i < n) {
    while (i < n && /\s/.test(css[i])) i++;
    if (i >= n) break;
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2);
      const j = end < 0 ? n : end + 2;
      items.push({ kind: 'comment', text: css.slice(i, j) });
      i = j;
      continue;
    }
    // prelude up to '{' or ';' (outside strings, comments and parentheses)
    let j = i, depth = 0;
    while (j < n) {
      const c = css[j];
      if (c === '"' || c === "'") { j = skipString(css, j); continue; }
      if (css.startsWith('/*', j)) { const e = css.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue; }
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (depth === 0 && (c === '{' || c === ';')) break;
      j++;
    }
    const prelude = css.slice(i, j).trim();
    if (css[j] === ';' || j >= n) { items.push({ kind: 'at', prelude, body: null }); i = j + 1; continue; }
    const close = matchBrace(css, j);
    const body = css.slice(j + 1, close);
    items.push({ kind: prelude.startsWith('@') ? 'at' : 'rule', prelude, body });
    i = close + 1;
  }
  return items;
}

function skipString(s, i) {
  const q = s[i];
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === q) return j + 1;
  }
  return s.length;
}
function matchBrace(s, open) {
  let depth = 0;
  for (let j = open; j < s.length; j++) {
    const c = s[j];
    if (c === '"' || c === "'") { j = skipString(s, j) - 1; continue; }
    if (s.startsWith('/*', j)) { const e = s.indexOf('*/', j + 2); j = (e < 0 ? s.length : e + 2) - 1; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j;
  }
  throw new Error('unbalanced braces');
}

/** Split a selector list on top-level commas. */
export function splitSelectors(prelude) {
  const out = [];
  let depth = 0, start = 0;
  for (let j = 0; j < prelude.length; j++) {
    const c = prelude[j];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(prelude.slice(start, j).trim()); start = j + 1; }
  }
  out.push(prelude.slice(start).trim());
  return out.filter(Boolean);
}

/** At-rules whose block holds rules (scoped recursively); others (keyframes, font-face) are left alone. */
const GROUPING = /^@(media|supports|container|layer)\b/;

/** Every selector of every rule, with the at-rule context it is in. */
export function selectors(css, ctx = []) {
  const out = [];
  for (const it of parse(css)) {
    if (it.kind === 'rule') for (const sel of splitSelectors(it.prelude)) out.push({ sel, ctx });
    else if (it.kind === 'at' && it.body !== null && GROUPING.test(it.prelude)) out.push(...selectors(it.body, [...ctx, it.prelude]));
  }
  return out;
}

/** Rewrite every selector with `fn(selector) -> selector` (grouping at-rules recursed into). */
export function mapSelectors(css, fn, indent = '') {
  const parts = [];
  for (const it of parse(css)) {
    if (it.kind === 'comment') parts.push(indent + it.text);
    else if (it.kind === 'rule') parts.push(indent + splitSelectors(it.prelude).map(fn).join(',\n' + indent) + ' {' + it.body + '}');
    else if (it.body === null) parts.push(indent + it.prelude + ';');
    else if (GROUPING.test(it.prelude)) parts.push(indent + it.prelude + ' {\n' + mapSelectors(it.body, fn, indent + '  ') + '\n' + indent + '}');
    else parts.push(indent + it.prelude + ' {' + it.body + '}');
  }
  return parts.join('\n');
}

/** The selectors in `css` that do not start with one of the `roots` classes. */
export function unscoped(css, roots) {
  const ok = (sel) => roots.some((r) => sel === r || sel.startsWith(r + ' ') || sel.startsWith(r + '.') || sel.startsWith(r + ':') || sel.startsWith(r + '[') || sel.startsWith(r + '>') || sel.startsWith(r + ' >'));
  return selectors(css).filter(({ sel }) => !ok(sel));
}

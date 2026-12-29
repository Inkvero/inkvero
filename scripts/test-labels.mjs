// Every text the viewer shows or speaks comes from its labels (packages/pdf-viewer/src/labels.ts), never from a
// literal in the components:  node scripts/test-labels.mjs
//
// Parses every .ts and .tsx file of packages/pdf-viewer/src except labels.ts and fails, printing file, line and
// text, on:
//   R1  any JSX text with a non-white-space character (every visible text is an expression);
//   R2  any string or template literal holding a letter, unless it stands in one of these places: an import or export
//       source; a property key; a type; an operand of === or !== or a case; an argument of console.*; a JSX attribute
//       of the closed set below; a style object; or it is a lower-case token (/^[a-z][a-z0-9-]*$/: status kinds,
//       view names, zoom modes, icon names). Also, by callee and argument position, the arguments of platform calls
//       that are never shown: getContext argument 1; matches, closest, querySelector, querySelectorAll argument 1;
//       setData argument 1 (its second argument is data and stays under the rule); window.open arguments 2 and 3;
//       the right side of an assignment to .className; the rootMargin of the options of new IntersectionObserver;
//       and the one CSS colour template, cssColor in doc.ts;
//   R3  any literal at all (conditionals, ||, &&, ?? and + and template parts followed) in a place that is shown or
//       spoken: a JSX child; the attributes title, placeholder, aria-label, aria-description, aria-roledescription,
//       aria-valuetext, alt; an assignment to .title, .textContent or .ariaLabel; setAttribute of those names; the
//       arguments of an Error constructor.
// Before its zero is trusted the rule checks itself: on the sources of the released 0.3.0 (git show v0.3.0:…) it
// must flag every text the viewer had there, and on the current sources with three planted literals (a JSX text, a
// title="…", a template literal in new Error, a sentence as the argument of a call not in R2's list, and a sentence
// as the second argument of setData) it must flag all five. R3 is checked apart from R2, so a literal in a shown or
// spoken place is flagged even where R2 allows it.
import { parseSync } from 'vite';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = 'packages/pdf-viewer/src';
const EXCLUDED = new Set(['labels.ts']);

/** JSX attributes whose values are never shown or spoken. */
const SAFE_ATTRS = new Set(['className', 'key', 'type', 'role', 'inputMode', 'autoComplete', 'rel', 'target',
  'aria-live', 'aria-modal', 'aria-current', 'aria-hidden', 'aria-invalid', 'aria-pressed', 'aria-selected',
  'aria-expanded', 'aria-level']);
/** Attributes and properties whose values are shown or spoken. */
const SHOWN_ATTRS = new Set(['title', 'placeholder', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'alt']);
const SHOWN_PROPS = new Set(['title', 'textContent', 'ariaLabel']);
const TOKEN = /^[a-z][a-z0-9-]*$/;
/** R2's platform calls: method name -> the argument positions (from 0) that are never shown. */
const SAFE_CALL_ARGS = new Map([['getContext', [0]], ['matches', [0]], ['closest', [0]], ['querySelector', [0]],
  ['querySelectorAll', [0]], ['setData', [0]]]);
/** window.open: the target and the features (arguments 2 and 3). */
const WINDOW_OPEN_ARGS = [1, 2];
/** The one CSS colour template: file and the name of the function that holds it. */
const CSS_COLOR = { file: 'doc.ts', name: 'cssColor' };
const LETTER = /\p{L}/u;

const attrName = (n) => (n.name.type === 'JSXNamespacedName' ? `${n.name.namespace.name}:${n.name.name.name}` : n.name.name);
const elementName = (n) => (n?.name?.type === 'JSXIdentifier' ? n.name.name : '');

/** Scan one file's source; returns the flags as { rule, line, text }. */
export function scan(file, src, errorClasses = new Set()) {
  const { program, errors } = parseSync(file, src, { lang: file.endsWith('x') ? 'tsx' : 'ts' });
  if (errors?.length) return [{ rule: 'parse', line: 0, text: errors.map((e) => e.message).join('; ') }];
  const lineOf = (o) => src.slice(0, o).split('\n').length;
  const out = [];
  const flag = (rule, n, text) => out.push({ rule, line: lineOf(n.start), text });

  // classes declared here that extend Error (their constructors count as Error constructors)
  const walkAll = (n, fn) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const x of n) walkAll(x, fn); return; }
    if (typeof n.type === 'string') fn(n);
    for (const k in n) if (k !== 'parent' && k !== 'start' && k !== 'end') walkAll(n[k], fn);
  };
  walkAll(program, (n) => {
    if ((n.type === 'ClassDeclaration' || n.type === 'ClassExpression') && n.id && n.superClass?.type === 'Identifier'
      && (n.superClass.name === 'Error' || errorClasses.has(n.superClass.name))) errorClasses.add(n.id.name);
  });
  const isErrorCtor = (callee) => callee?.type === 'Identifier' && (callee.name === 'Error' || /Error$/.test(callee.name) || errorClasses.has(callee.name));

  // R3: every literal reachable from a shown place, following conditionals, logical operators, + and templates
  const shownLiterals = (n, rule = 'R3') => {
    if (!n) return;
    switch (n.type) {
      case 'Literal':
        if (typeof n.value === 'string' || typeof n.value === 'number' || typeof n.value === 'bigint') flag(rule, n, String(n.value));
        return;
      case 'TemplateLiteral':
        for (const q of n.quasis) if ((q.value.cooked ?? q.value.raw) !== '') flag(rule, q, q.value.cooked ?? q.value.raw);
        for (const e of n.expressions) shownLiterals(e, rule);
        return;
      case 'ConditionalExpression': shownLiterals(n.consequent, rule); shownLiterals(n.alternate, rule); return;
      case 'LogicalExpression': shownLiterals(n.left, rule); shownLiterals(n.right, rule); return;
      case 'BinaryExpression': if (n.operator === '+') { shownLiterals(n.left, rule); shownLiterals(n.right, rule); } return;
      case 'ParenthesizedExpression': case 'TSAsExpression': case 'TSSatisfiesExpression': case 'TSNonNullExpression':
        shownLiterals(n.expression, rule); return;
      case 'JSXExpressionContainer': shownLiterals(n.expression, rule); return;
      default: return;
    }
  };

  // R2: walk with the context of the nearest place that allows a literal
  const visit = (n, ctx) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const x of n) visit(x, ctx); return; }
    switch (n.type) {
      case 'ImportDeclaration': case 'ExportAllDeclaration': case 'ImportExpression':
        visit(n.specifiers, ctx); return; // the source is allowed
      case 'ExportNamedDeclaration': visit(n.declaration, ctx); return;
      case 'TSTypeAnnotation': case 'TSTypeAliasDeclaration': case 'TSInterfaceDeclaration': case 'TSTypeParameterInstantiation':
      case 'TSTypeParameterDeclaration': case 'TSLiteralType': case 'TSTypeReference': case 'TSIndexedAccessType':
        return; // types
      case 'TSAsExpression': case 'TSSatisfiesExpression': visit(n.expression, ctx); return;
      case 'Property':
        if (n.computed) visit(n.key, ctx);
        visit(n.value, ctx); return; // the key is allowed
      case 'MemberExpression':
        visit(n.object, ctx);
        if (n.computed) visit(n.property, { ...ctx, safe: true }); // obj['key']: a property key
        return;
      case 'BinaryExpression':
        if (n.operator === '===' || n.operator === '!==') { visit(n.left, { ...ctx, safe: true }); visit(n.right, { ...ctx, safe: true }); return; }
        break;
      case 'SwitchCase': visit(n.test, { ...ctx, safe: true }); visit(n.consequent, ctx); return;
      case 'CallExpression': {
        const c = n.callee;
        if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.object.name === 'console') { visit(c, ctx); return; }
        if (c.type === 'MemberExpression' && !c.computed && c.property.name === 'setAttribute' && n.arguments[0]?.type === 'Literal' && SHOWN_ATTRS.has(n.arguments[0].value)) {
          shownLiterals(n.arguments[1]);
        }
        const method = c.type === 'MemberExpression' && !c.computed ? c.property.name : '';
        const safeArgs = method === 'open' && c.object.type === 'Identifier' && c.object.name === 'window' ? WINDOW_OPEN_ARGS
          : SAFE_CALL_ARGS.get(method);
        if (safeArgs) {
          visit(c, ctx);
          n.arguments.forEach((a, i) => visit(a, safeArgs.includes(i) ? { ...ctx, safe: true } : ctx));
          return;
        }
        break;
      }
      case 'NewExpression':
        if (isErrorCtor(n.callee)) for (const a of n.arguments) shownLiterals(a);
        if (n.callee.type === 'Identifier' && n.callee.name === 'IntersectionObserver' && n.arguments[1]?.type === 'ObjectExpression') {
          visit(n.arguments[0], ctx);
          for (const q of n.arguments[1].properties) {
            const isMargin = q.type === 'Property' && !q.computed && q.key.type === 'Identifier' && q.key.name === 'rootMargin';
            visit(isMargin ? q.value : q, isMargin ? { ...ctx, safe: true } : ctx);
          }
          visit(n.arguments.slice(2), ctx);
          return;
        }
        break;
      case 'AssignmentExpression':
        if (n.left.type === 'MemberExpression' && !n.left.computed && SHOWN_PROPS.has(n.left.property.name)) shownLiterals(n.right);
        if (n.left.type === 'MemberExpression' && !n.left.computed && n.left.property.name === 'className') {
          visit(n.left, ctx); visit(n.right, { ...ctx, safe: true }); return;
        }
        break;
      case 'VariableDeclarator':
        if (file === CSS_COLOR.file && n.id.type === 'Identifier' && n.id.name === CSS_COLOR.name) { visit(n.init, { ...ctx, cssTemplate: true }); return; }
        break;
      case 'JSXAttribute': {
        const name = attrName(n);
        if (SHOWN_ATTRS.has(name)) shownLiterals(n.value);
        if (name === 'style') { visit(n.value, { ...ctx, safe: true }); return; }
        if (SAFE_ATTRS.has(name) || name.startsWith('data-') || (name === 'name' && ctx.element === 'Icon')) { visit(n.value, { ...ctx, safe: true }); return; }
        visit(n.value, ctx); return;
      }
      case 'JSXOpeningElement': visit(n.attributes, { ...ctx, element: elementName(n) }); return;
      case 'JSXElement': case 'JSXFragment':
        visit(n.openingElement ?? n.openingFragment, ctx);
        for (const ch of n.children) {
          if (ch.type === 'JSXText') { if (/\S/.test(ch.value)) flag('R1', ch, ch.value.trim()); }
          else if (ch.type === 'JSXExpressionContainer') { shownLiterals(ch.expression); visit(ch.expression, ctx); }
          else visit(ch, ctx);
        }
        return;
      case 'Literal':
        if (typeof n.value === 'string' && LETTER.test(n.value) && !ctx.safe && !TOKEN.test(n.value)) flag('R2', n, n.value);
        return;
      case 'TemplateLiteral': {
        const text = n.quasis.map((q) => q.value.cooked ?? q.value.raw).join('${}');
        if (LETTER.test(n.quasis.map((q) => q.value.cooked ?? q.value.raw).join('')) && !ctx.safe && !ctx.cssTemplate) flag('R2', n, text);
        visit(n.expressions, { ...ctx, cssTemplate: false });
        return;
      }
      default: break;
    }
    for (const k in n) if (k !== 'parent' && k !== 'start' && k !== 'end' && k !== 'type') visit(n[k], ctx);
  };
  visit(program, { safe: false, element: '', cssTemplate: false });
  // one flag per place and rule
  const seen = new Set();
  return out.filter((f) => { const k = `${f.rule}:${f.line}:${f.text}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.line - b.line);
}

/** Scan a set of files ({ name: source }); classes extending Error are collected across all of them first. */
export function scanAll(sources) {
  const classes = new Set();
  for (const [f, s] of Object.entries(sources)) scan(f, s, classes); // first pass: collect error classes
  const flags = [];
  for (const [f, s] of Object.entries(sources)) for (const x of scan(f, s, classes)) flags.push({ file: f, ...x });
  return flags;
}

let pass = 0, fail = 0;
const ok = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '\n' + extra : ''}`); if (cond) pass++; else fail++; };
const show = (flags) => flags.map((f) => `    ${SRC}/${f.file}:${f.line}  ${f.rule}  ${JSON.stringify(f.text)}`).join('\n');

const files = readdirSync(path.join(root, SRC)).filter((f) => /\.tsx?$/.test(f) && !EXCLUDED.has(f)).sort();
const current = Object.fromEntries(files.map((f) => [f, readFileSync(path.join(root, SRC, f), 'utf8')]));

// ---- self-check 1: the released 0.3.0 sources, where every text was a literal ------------------------------------
// Each row: a file and a text the viewer showed or spoke at 0.3.0; some flag in that file must hold the text.
// Not listed, because there is no literal to find: document data shown as it is (bookmark titles, comment authors and
// texts, link URLs, the file name) and the comment date, which 0.3.0 formats with toLocaleDateString.
const RELEASED = {
  'PdfViewer.tsx': ['Viewer', 'Hide the sidebar', 'Show the sidebar', 'Sidebar', 'Zoom out (', 'Zoom out', 'Zoom to 100%', '%',
    'Zoom in (', 'Zoom in', 'Fit width (', 'Fit width', 'Print (', 'Print', 'Download (', 'Download', 'Document', 'Opening', '…',
    '" is password-protected.', 'No document.', 'Previous page', 'Go to page', 'Page number', '/', 'Next page', 'Searching…',
    ' of ', 'No matches', 'Search text', 'Search the document (', 'Previous match (Shift+Enter)', 'Previous match',
    'Next match (Enter)', 'Next match', 'Clear search (Esc)', 'Clear search'],
  'PasswordPrompt.tsx': ['Password required', 'is password-protected. Enter its password to open it.', 'Password',
    'That password is not right. Try again.', 'Cancel', 'Open'],
  'Sidebar.tsx': ['Pages', 'Bookmarks', 'Comments', 'Document outline', 'Sidebar view', 'Page ', '1', 'Reading bookmarks…',
    'This document has no bookmarks.', 'Reading comments…', 'Page', 'Search comments', ' comment', ' and mark-ups',
    'No comment matches.', 'This document has no comments.'],
  'Page.tsx': ['Go to the linked place'],
  'doc.ts': ['" is password-protected.', 'Could not read "', 'Note', 'Text box', 'Highlight', 'Underline', 'Strikeout', 'Squiggly',
    'Rectangle', 'Ellipse', 'Line', 'Drawing', 'Polygon', 'Polyline', 'Stamp', 'Insert', 'Attachment', 'Sound'],
};
let released = null;
try {
  released = Object.fromEntries(Object.keys(RELEASED).map((f) => [f, execFileSync('git', ['show', `v0.3.0:${SRC}/${f}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })]));
} catch { released = null; }
if (!released && process.env.CI) {
  ok(false, 'self-check on the 0.3.0 sources', '    the tag v0.3.0 is missing in this checkout (CI: run git fetch --depth 1 origin tag v0.3.0 first)');
} else if (!released) {
  console.log('SKIP  self-check on the 0.3.0 sources (missing: the tag v0.3.0 in this checkout)');
} else {
  const flags = scanAll(released);
  const missed = [];
  for (const [f, texts] of Object.entries(RELEASED)) {
    for (const t of texts) if (!flags.some((x) => x.file === f && (x.text === t || x.text.includes(t)))) missed.push(`${f}: ${JSON.stringify(t)}`);
  }
  ok(missed.length === 0, `self-check: on the 0.3.0 sources every one of ${Object.values(RELEASED).flat().length} texts is flagged (${flags.length} flags)`,
    missed.map((m) => '    missed ' + m).join('\n'));
  for (const rule of ['R1', 'R2', 'R3']) ok(flags.some((x) => x.rule === rule), `self-check: ${rule} flags something on the 0.3.0 sources`);
}

// ---- self-check 2: three literals planted in the current sources -------------------------------------------------
{
  const planted = { ...current };
  const target = 'PdfViewer.tsx';
  let s = planted[target];
  const at = s.lastIndexOf('</header>');
  s = s.slice(0, at) + '<span>Planted words</span><span title="Planted tooltip" />' + s.slice(at);
  s += '\nexport const planted = (n: number): Error => new Error(`Planted ${n} error`);\n';
  s += "export const plantedCall = (x: { send: (t: string) => void }): void => x.send('Planted sentence for a call.');\n";
  s += "export const plantedData = (d: DataTransfer): void => d.setData('text/plain', 'Planted sentence as data.');\n";
  planted[target] = s;
  const flags = scanAll(planted).filter((f) => f.file === target);
  const want = [['R1', 'Planted words'], ['R3', 'Planted tooltip'], ['R3', 'Planted '], ['R2', 'Planted sentence for a call.'],
    ['R2', 'Planted sentence as data.']];
  const missed = want.filter(([r, t]) => !flags.some((f) => f.rule === r && f.text.includes(t)));
  ok(missed.length === 0, 'self-check: a planted JSX text, title="…", template literal in new Error, sentence as the argument of another call and sentence as the data of setData are all flagged',
    missed.map(([r, t]) => `    missed ${r} ${t}`).join('\n'));
}

// ---- the rule on the current sources -----------------------------------------------------------------------------
{
  const flags = scanAll(current);
  ok(flags.length === 0, `no text written as a literal in ${files.length} files of ${SRC} (labels.ts excluded)`, show(flags));
}

console.log(fail ? `${fail} FAILED, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

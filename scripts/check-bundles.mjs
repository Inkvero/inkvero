// Checks the built packages (run `npm run build:packages` first):  node scripts/check-bundles.mjs
//  - the viewer's dist/ has no editor-only code: it imports nothing but react, react/jsx-runtime and pdfjs-dist,
//    its package.json depends on nothing else, and none of the editor's telltale strings appear in it;
//  - neither package imports the private @inkvero/core at run time (it is compiled in);
//  - the sizes of both packages' dist/ (raw and gzip).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };
const kb = (n) => `${(n / 1024).toFixed(1)} kB`;

function dist(pkg) {
  const dir = path.join(root, 'packages', pkg, 'dist');
  try { statSync(dir); } catch { console.error(`packages/${pkg}/dist is missing: run npm run build:packages`); process.exit(2); }
  return readdirSync(dir).map((f) => ({ name: f, text: readFileSync(path.join(dir, f), 'utf8') }));
}
/** Bare module specifiers imported by built JavaScript. */
const importsOf = (files) => new Set(files.filter((f) => f.name.endsWith('.js'))
  .flatMap((f) => [...f.text.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"'.][^"']*)["']|^\s*import\s*["']([^"'.][^"']*)["']|\bimport\(\s*["']([^"'.][^"']*)["']\s*\)/gm)]
    .map((m) => m[1] ?? m[2] ?? m[3])));

// ---- viewer
const viewer = dist('pdf-viewer');
const vImports = [...importsOf(viewer)].sort();
ok(vImports.every((s) => ['react', 'react/jsx-runtime', 'pdfjs-dist'].includes(s)), `viewer imports only react and pdfjs-dist: ${vImports.join(', ')}`);
const vPkg = JSON.parse(readFileSync(path.join(root, 'packages/pdf-viewer/package.json'), 'utf8'));
ok(JSON.stringify(Object.keys(vPkg.dependencies ?? {})) === '["pdfjs-dist"]', `viewer dependencies: ${Object.keys(vPkg.dependencies ?? {}).join(', ')}`);
// strings that only the editor's engines contain (module names, engine entry points, font files)
const TELLTALES = ['pdf-lib', 'tesseract', 'node-forge', 'fontkit', 'LiberationSans', '.ttf', 'buildPdf', 'redactMarks',
  'rewriteAll', 'compressPdf', 'encryptPdf', 'PDFDocument.load', 'traineddata', 'inkvero-recovery'];
const vJs = viewer.filter((f) => f.name.endsWith('.js')).map((f) => f.text).join('\n');
const found = TELLTALES.filter((t) => vJs.includes(t));
ok(found.length === 0, `viewer JavaScript has none of ${TELLTALES.length} editor telltales${found.length ? ': found ' + found.join(', ') : ''}`);

// ---- editor
const editor = dist('pdf-editor');
const eImports = [...importsOf(editor)].sort();
ok(!eImports.some((s) => s.startsWith('@inkvero/')), `editor imports no @inkvero package at run time: ${eImports.join(', ')}`);
ok(!vImports.some((s) => s.startsWith('@inkvero/')), 'viewer imports no @inkvero package at run time');

// ---- sizes
for (const [name, files] of [['@inkvero/pdf-viewer', viewer], ['@inkvero/pdf-editor', editor]]) {
  const js = files.filter((f) => f.name.endsWith('.js')), css = files.filter((f) => f.name.endsWith('.css'));
  const sum = (list) => list.reduce((a, f) => a + Buffer.byteLength(f.text), 0);
  const gz = (list) => list.reduce((a, f) => a + gzipSync(f.text).length, 0);
  console.log(`${name}: JS ${kb(sum(js))} (gzip ${kb(gz(js))}) in ${js.length} file(s), CSS ${kb(sum(css))} (gzip ${kb(gz(css))})`);
}
const fonts = readdirSync(path.join(root, 'packages/pdf-editor/fonts')).reduce((a, f) => a + statSync(path.join(root, 'packages/pdf-editor/fonts', f)).size, 0);
console.log(`@inkvero/pdf-editor fonts/: ${kb(fonts)}`);

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);

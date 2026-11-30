#!/usr/bin/env node
// inkvero-copy-assets <dir> [--no-ocr] [--no-fonts] [--lang eng,deu]
//
// Copies the runtime files of the Inkvero components from their npm packages into <dir>, a folder the host
// application serves (for example public/inkvero/ in a Vite or Next.js app). Pass the folder's URL to the
// component's `assets` prop (the default is "inkvero/" relative to the page).
//
//   <dir>/pdfjs/   pdf.js worker, character maps, standard fonts, image decoders, colour profiles, and pdf.js's
//                  LICENSE (both components)
//   <dir>/fonts/   Liberation fonts and their licence (editor)
//   <dir>/ocr/     tesseract.js worker, LSTM cores and language data, with the licences of tesseract.js and
//                  tesseract.js-core and a note on the language data's licence (editor, OCR)
//
// The editor parts are copied when @inkvero/pdf-editor is installed. OCR language data comes from the optional
// packages @tesseract.js-data/eng and @tesseract.js-data/deu: install the ones you need.
// (The same script ships with @inkvero/pdf-viewer and @inkvero/pdf-editor.)
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const dirArg = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--lang');
if (!dirArg || flag('--help') || flag('-h')) {
  console.log('Usage: inkvero-copy-assets <dir> [--no-ocr] [--no-fonts] [--lang eng,deu]');
  process.exit(dirArg ? 0 : 1);
}
const out = path.resolve(dirArg);
const here = path.dirname(fileURLToPath(import.meta.url));
// Resolve from this package first, then from the folder the command runs in (the host application).
const requires = [createRequire(path.join(here, '..', 'package.json')), createRequire(path.join(process.cwd(), 'package.json'))];
/** The folder of an installed package, or null. */
function pkgDir(name) {
  for (const req of requires) {
    try { return path.dirname(req.resolve(name + '/package.json')); } catch { /* next */ }
  }
  return null;
}
const copy = (from, to) => { mkdirSync(path.dirname(to), { recursive: true }); cpSync(from, to, { recursive: true }); };
const done = [];

// ---- pdf.js
const pdfjs = pkgDir('pdfjs-dist');
if (!pdfjs) { console.error('inkvero-copy-assets: pdfjs-dist is not installed.'); process.exit(1); }
copy(path.join(pdfjs, 'build/pdf.worker.min.mjs'), path.join(out, 'pdfjs/pdf.worker.min.mjs'));
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) copy(path.join(pdfjs, d), path.join(out, 'pdfjs', d));
copy(path.join(pdfjs, 'LICENSE'), path.join(out, 'pdfjs/LICENSE'));
done.push('pdfjs/');

// ---- editor: fonts
const editor = existsSync(path.join(here, '..', 'fonts')) ? path.join(here, '..') : pkgDir('@inkvero/pdf-editor');
if (editor && !flag('--no-fonts')) {
  copy(path.join(editor, 'fonts'), path.join(out, 'fonts'));
  done.push('fonts/');
}

// ---- editor: OCR (tesseract.js worker, its LSTM-only wasm cores, language data)
const tesseract = editor && !flag('--no-ocr') ? pkgDir('tesseract.js') : null;
if (tesseract) {
  const core = pkgDir('tesseract.js-core') ?? (() => {
    try { return path.dirname(createRequire(path.join(tesseract, 'package.json')).resolve('tesseract.js-core/package.json')); } catch { return null; }
  })();
  copy(path.join(tesseract, 'dist/worker.min.js'), path.join(out, 'ocr/worker.min.js'));
  /** The first licence file of a package folder, copied as `ocr/<name>`. */
  const licence = (dir, name) => {
    const f = readdirSync(dir).find((x) => /^LICEN[CS]E(\.md|\.txt)?$/i.test(x));
    if (f) copy(path.join(dir, f), path.join(out, 'ocr', name));
  };
  licence(tesseract, 'LICENSE-tesseract.js.txt');
  if (core) {
    for (const c of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
      copy(path.join(core, `tesseract-core-${c}.wasm.js`), path.join(out, `ocr/core/tesseract-core-${c}.wasm.js`));
    }
    licence(core, 'LICENSE-tesseract.js-core.txt');
  } else console.warn('inkvero-copy-assets: tesseract.js-core not found; OCR will not start.');
  const wanted = (value('--lang') ?? 'eng,deu').split(',').map((s) => s.trim()).filter(Boolean);
  const langs = [];
  for (const l of wanted) {
    const data = pkgDir(`@tesseract.js-data/${l}`);
    if (!data) continue;
    const dir = readdirSync(data).find((d) => d.endsWith('_best_int')) ?? '4.0.0_best_int';
    const file = path.join(data, dir, `${l}.traineddata.gz`);
    if (!existsSync(file)) continue;
    copy(file, path.join(out, `ocr/lang/${l}.traineddata.gz`));
    langs.push(l);
  }
  if (langs.length) {
    writeFileSync(path.join(out, 'ocr/lang/README.txt'), [
      'Tesseract language data (' + langs.join(', ') + '): the tessdata_best models (integer versions), from the',
      'Tesseract OCR project, licensed under the Apache License, Version 2.0 (see ../LICENSE-tesseract.js-core.txt',
      'for the licence text). Packaged for npm as @tesseract.js-data/<language> (MIT License).',
      '',
    ].join('\n'));
  }
  done.push(`ocr/ (${langs.length ? langs.join(', ') : 'no language data: install @tesseract.js-data/eng and/or /deu'})`);
}

console.log(`inkvero-copy-assets: ${done.join(', ')} -> ${path.relative(process.cwd(), out).startsWith('..') ? out : path.relative(process.cwd(), out) || '.'}`);

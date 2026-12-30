// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// The parts the Chromium checks of the viewer share (scripts/search-check.mjs, scripts/sidebar-check.mjs): the
// released build fetched with npm pack, the host page (scripts/search-host/) built against a viewer build, and a
// server that sends every file with the strict policy of scripts/csp-policy.mjs, and the document with places to go to.
import { build } from 'vite';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pdflib from 'pdf-lib';
import { POLICY } from '../csp-policy.mjs';
import { PAGE_H } from '../search-test-documents.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The dist/ folder of the released @inkvero/pdf-viewer `version`, fetched once into `work`. */
export function releasedDist(work, version) {
  const dir = path.join(work, `base-${version}`);
  const dist = path.join(dir, 'package/dist');
  if (!existsSync(path.join(dist, 'index.js'))) {
    mkdirSync(dir, { recursive: true });
    const tgz = execFileSync('npm', ['pack', `@inkvero/pdf-viewer@${version}`, '--pack-destination', dir, '--silent'], { cwd: dir, encoding: 'utf8' }).trim().split('\n').pop();
    execFileSync('tar', ['-xzf', path.join(dir, tgz), '-C', dir]);
  }
  return dist;
}

/** The host page built against the viewer in `dist`, with the runtime files copied; returns its folder. */
export async function hostSite(work, name, dist) {
  const out = path.join(work, 'sites', name);
  await build({
    root: path.join(root, 'scripts/search-host'), base: './', logLevel: 'warn', cacheDir: path.join(work, 'vite-cache', name),
    resolve: {
      alias: [
        { find: /^@inkvero\/pdf-viewer\/style\.css$/, replacement: path.join(dist, 'style.css') },
        { find: /^@inkvero\/pdf-viewer$/, replacement: path.join(dist, 'index.js') },
      ],
      dedupe: ['react', 'react-dom', 'pdfjs-dist'],
    },
    build: { outDir: out, emptyOutDir: true, target: 'esnext', sourcemap: false, chunkSizeWarningLimit: 8000 },
  });
  execFileSync(process.execPath, [path.join(root, 'packages/pdf-viewer/bin/copy-assets.mjs'), path.join(out, 'inkvero'), '--no-ocr'], { stdio: 'ignore' });
  return out;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.json': 'application/json', '.ttf': 'font/ttf', '.otf': 'font/otf', '.bcmap': 'application/octet-stream' };
/** Serves /<site>/... from `sites` and /<site>/docs/... from `work`/docs. */
export function startServer(work, sites) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const [, name, ...rest] = url.pathname.split('/');
    const base = rest[0] === 'docs' ? work : sites[name];
    const file = base && path.join(base, path.normalize(decodeURIComponent(rest.join('/'))).replace(/^(\.\.[/\\])+/, ''));
    let body;
    try { if (!statSync(file).isFile()) throw new Error(); body = readFileSync(file); } catch { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Security-Policy': POLICY }).end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// n50: the pages of d50, with a bookmark, a link on page 1 and a comment, each leading to a place on page 40. The places
// lie in the upper half of the page, so that the page is still the current one when the place is at the top of the
// scroll area at zoom 0.5, and more than one screen below the page's top at zoom 4. Display units (scale 1, from the
// page's top). e50: the same, leading to places low on the last page (END), which the scroll range cannot bring to the
// top of the scroll area.
export const NAV = { page: 40, bookmark: 360, link: PAGE_H - 400, comment: 352 };
export const END = { page: 50, bookmark: PAGE_H - 120, link: PAGE_H - 110, comment: PAGE_H - 130 };

/** Writes `name`.pdf (n50 by default, leading to NAV) next to d50.pdf in `docsDir` (d50.pdf must be there). */
export async function writeNavDocument(docsDir, name = 'n50', to = NAV) {
  const { PDFDocument, PDFName, PDFNull, PDFString } = pdflib;
  const doc = await PDFDocument.load(readFileSync(path.join(docsDir, 'd50.pdf')));
  const ctx = doc.context, pages = doc.getPages(), ref = pages[to.page - 1].ref;
  const xyz = (top) => [ref, PDFName.of('XYZ'), PDFNull, PAGE_H - top, PDFNull];
  const outlines = ctx.nextRef();
  const item = ctx.register(ctx.obj({ Title: PDFString.of(`Page ${to.page}`), Parent: outlines, Dest: xyz(to.bookmark) }));
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  doc.catalog.set(PDFName.of('Outlines'), outlines);
  pages[0].node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [60, 300, 400, 500], Border: [0, 0, 0], Dest: xyz(to.link) }))]));
  pages[to.page - 1].node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, PAGE_H - to.comment - 20, 320, PAGE_H - to.comment], Contents: PDFString.of('A note'), T: PDFString.of('Reader'), Name: 'Note' }))]));
  writeFileSync(path.join(docsDir, `${name}.pdf`), await doc.save({ useObjectStreams: false }));
}

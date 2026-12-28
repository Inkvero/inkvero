// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// Documents with known search hits, for the viewer's search tests. A seeded layout places filler lines made from a
// word list without the letters j, q, x and z, and planted words that each contain one of those letters, so a query
// for a planted word matches exactly the planted copies. Every planted word is drawn as its own line (pdf.js keeps a
// word that stands apart as one text item), at a known page, x, baseline and size. Fixed cases: a word as the first
// and as the last text of the document, an upper-case copy, a phrase with three spaces between its words, a word near
// the right edge of page 2, page 3 turned by /Rotate 90 and (from 4 pages) a page with no text.
//
// The layout is plain data, so the jsdom tests build their fake pdf.js document from the same layout that the
// Chromium and Node checks draw with pdf-lib.
//
//   import { searchLayout, drawSearchDocument, expectedHits, SEARCH_VOCABULARY } from './search-test-documents.mjs';

export const PAGE_W = 595.28, PAGE_H = 841.89;
const LINES = 40, LEAD = 18, SIZE = 10, LEFT = 50;

export const FILLER = ('the of and to in is for on with as by at from that this be are was it an or have not but all '
  + 'one can more also new other some time when there what about which their year your will they most only over such '
  + 'make like after well first back much those still under great since might world being house small found point '
  + 'family group number public second little system school always another country service report office').split(' ');
for (const w of FILLER) if (/[jqxz]/.test(w)) throw new Error(`filler word with j, q, x or z: ${w}`);

/** Planted at random, a few a page. None is part of another, so a query for one never matches a second. */
export const RANDOM_WORDS = ['flux', 'mojo', 'squid', 'lynx', 'oxbow', 'jockey'];
/** On every page that has text. */
export const EVERY_PAGE = 'jinx';
/** Once in the document, near the right edge of page 2 (or page 1 of a one-page document). */
export const ONCE = 'zephyr';
/** Never planted. */
export const NOWHERE = 'kazoo';

/** The query vocabulary of the search tests, by role. */
export const SEARCH_VOCABULARY = {
  once: ONCE,
  everyPage: EVERY_PAGE,
  none: NOWHERE,
  phrase: ' jade \t  quill ',
  upper: 'JINX',
  folded: 'quartz',
  empty: '',
  blank: '   ',
  overCap: 'q'.repeat(1001),
  atCap: 'q'.repeat(1000),
};
/** The longest query the viewer searches (UTF-16 code units). */
export const QUERY_CAP = 1000;

/** A small seeded generator (LCG), the same on every platform. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

/**
 * The layout of a document of `pages` pages: per page `{ rotate, items }`, each item `{ str, x, y, size, planted }`
 * in drawing order (`y` the baseline in PDF space), and `planted`, the planted items in page and drawing order with
 * their `page` (0-based).
 */
export function searchLayout(pages, seed = 1) {
  const r = rng(seed);
  const out = [];
  const planted = [];
  const empty = pages >= 4 ? Math.floor(pages / 2) : -1;
  const turned = pages >= 3 ? 2 : -1;
  const oncePage = pages >= 2 ? 1 : 0;
  for (let p = 0; p < pages; p++) {
    const items = [];
    out.push({ rotate: p === turned ? 90 : 0, items });
    if (p === empty) continue;
    // lines that carry a planted word: fixed ones first, then one for EVERY_PAGE and 0 to 3 random words
    const special = new Map();
    if (p === 0) { special.set(0, 'jigsaw'); special.set(3, 'QUARTZ'); special.set(6, 'jade   quill'); }
    if (p === oncePage) special.set(9, ONCE);
    if (p === pages - 1) special.set(LINES - 1, 'zigzag');
    if (p % 7 === 2) special.set(12, 'quartz');
    const free = () => { for (;;) { const l = 1 + Math.floor(r() * (LINES - 2)); if (!special.has(l)) return l; } };
    special.set(free(), EVERY_PAGE);
    const extra = Math.floor(r() * 4);
    for (let k = 0; k < extra; k++) special.set(free(), RANDOM_WORDS[Math.floor(r() * RANDOM_WORDS.length)]);
    for (let l = 0; l < LINES; l++) {
      const y = PAGE_H - 40 - l * LEAD;
      const word = special.get(l);
      if (word === undefined) {
        const n = 8 + Math.floor(r() * 5);
        const words = [];
        for (let k = 0; k < n; k++) words.push(FILLER[Math.floor(r() * FILLER.length)]);
        items.push({ str: words.join(' '), x: LEFT, y, size: SIZE, planted: false });
        continue;
      }
      const x = word === ONCE ? PAGE_W - 55 : l === 0 || l === LINES - 1 ? LEFT : LEFT + Math.floor(r() * 300);
      const item = { str: word, x, y, size: SIZE, planted: true };
      items.push(item);
      planted.push({ ...item, page: p });
    }
  }
  return { pages: out, planted };
}

/** Draw a layout with pdf-lib (Helvetica). Returns the PDF bytes. */
export async function drawSearchDocument(pdflib, layout) {
  const { PDFDocument, StandardFonts, degrees } = pdflib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const pg of layout.pages) {
    const page = doc.addPage([PAGE_W, PAGE_H]);
    if (pg.rotate) page.setRotation(degrees(pg.rotate));
    for (const it of pg.items) page.drawText(it.str, { x: it.x, y: it.y, size: it.size, font });
  }
  return doc.save({ useObjectStreams: false });
}

const norm = (s) => s.trim().toLocaleLowerCase().replace(/\s+/g, ' ');

/**
 * The hits a query must give on a layout, in order: `{ page, item }` per hit (the planted item it falls on). Empty
 * for a blank query or one longer than QUERY_CAP. Valid for queries that contain one of j, q, x or z (the filler has
 * none, so every match lies inside a planted item).
 */
export function expectedHits(layout, query) {
  if (typeof query !== 'string' || query.length > QUERY_CAP) return [];
  const q = norm(query);
  if (!q) return [];
  if (!/[jqxz]/.test(q)) throw new Error(`expectedHits knows only queries with j, q, x or z: ${query}`);
  const hits = [];
  for (const item of layout.planted) {
    const s = norm(item.str);
    for (let at = s.indexOf(q); at >= 0; at = s.indexOf(q, at + q.length)) hits.push({ page: item.page, item });
  }
  return hits;
}

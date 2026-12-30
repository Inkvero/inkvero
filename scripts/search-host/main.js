// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// The host page of scripts/search-check.mjs. It mounts the viewer (the build under test, aliased by the script) and
// records in window.__rec: every onSearchChange and onZoomChange call, and every write into a live region (the
// region's text after each mutation). A host button outside the viewer runs window.__action when clicked, so that a
// ref call can be made from a button that has focus.
// URL parameters:  file  a document under docs/ (without .pdf), "none" or "notpdf"     toolbar  all | nobox | off
//                  strict  1 to mount the viewer inside React's StrictMode
//                  sidebar  thumbnails | bookmarks | comments to open the sidebar on that view (closed without it)
//                  width  the width of the viewer's container in px (1000 without it); window.__width(px) changes it
import { createElement as h, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PdfViewer } from '@inkvero/pdf-viewer';
import '@inkvero/pdf-viewer/style.css';
import './host.css';

const q = new URLSearchParams(location.search);
const TOOLBARS = { all: true, nobox: ['pages', 'zoom'], off: false };
const frame = document.getElementById('frame');
window.__width = (px) => { frame.style.width = `${px}px`; };
if (q.get('width')) window.__width(Number(q.get('width')));
const rec = (window.__rec = { search: [], searchT: [], zoom: [], writes: [], reads: [], opens: [0], loads: 0, errors: 0 });

// every page text asked from the pdf.js worker, with its time and page (a search that has to read a page not read
// before cannot finish within one render, so its "Searching…" must be written), and the times a new document is given
const post = Worker.prototype.postMessage;
Worker.prototype.postMessage = function postMessage(message, ...rest) {
  if (message?.action === 'GetTextContent') rec.reads.push({ t: performance.now(), page: message.data?.pageIndex });
  return post.call(this, message, ...rest);
};
window.__viewer = null;

// live-region writes: one entry per mutation that leaves a region's text different from before
const last = new WeakMap();
new MutationObserver((ms) => {
  for (const m of ms) {
    const node = m.target.nodeType === 1 ? m.target : m.target.parentElement;
    const region = node?.closest?.('[aria-live]');
    if (!region) continue;
    const text = region.textContent;
    if (last.get(region) === text && m.type !== 'characterData') continue;
    rec.writes.push({ cls: String(region.className), text, same: last.get(region) === text, t: performance.now() });
    last.set(region, text);
  }
}).observe(document.getElementById('root'), { subtree: true, childList: true, characterData: true });

document.getElementById('host-button').addEventListener('click', () => { window.__action?.(); });

const fileOf = (name) => (name === 'none' || !name ? null : name === 'notpdf' ? new TextEncoder().encode('not a PDF\n'.repeat(10)) : `docs/${name}.pdf`);
const root = createRoot(document.getElementById('root'));
const wrap = (el) => (q.get('strict') === '1' ? h(StrictMode, null, el) : el);
const render = (name) => root.render(wrap(h(PdfViewer, {
  ref: (v) => { window.__viewer = v; },
  file: fileOf(name),
  assets: 'inkvero/',
  toolbar: TOOLBARS[q.get('toolbar') ?? 'all'],
  sidebar: ['thumbnails', 'bookmarks', 'comments'].includes(q.get('sidebar')) ? q.get('sidebar') : false,
  onDocumentLoad: () => { rec.loads++; },
  onError: () => { rec.errors++; },
  onSearchChange: (s) => { rec.search.push(s); rec.searchT.push(performance.now()); },
  onZoomChange: (zoom, scale) => rec.zoom.push([zoom, scale]),
})));
let current = q.get('file');
window.__open = (name) => {
  if (name !== current || name === 'notpdf') rec.opens.push(performance.now()); // the same address again is no new document
  current = name;
  render(name);
};
render(current);

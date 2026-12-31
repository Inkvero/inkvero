// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// The host page of scripts/search-check.mjs and scripts/sidebar-check.mjs. It mounts the viewer (the build under test,
// aliased by the script) and records in window.__rec: every onSearchChange, onZoomChange, onPageChange and onSidebarChange call
// (with getSidebar() read inside it), and every write into a live region (the region's text after each mutation). A
// host button outside the viewer runs window.__action when clicked, so that a ref call can be made from a button that
// has focus.
// URL parameters:  file  a document under docs/ (without .pdf), "none" or "notpdf"
//                  toolbar  all | nobox | off | withside (sidebar, pages, zoom) | noside (pages, zoom, search)
//                  strict  1 to mount the viewer inside React's StrictMode
//                  sidebar  true | false | a view | absent (left out); false when not given
//                  state  the sidebarState the host holds, as JSON ("undefined": given as undefined); left out when
//                         not given. The host answers each call while window.__side.ask is true by its policy
//                         (window.__side.policy: accept | ignore | partial, which refuses the comments view | late,
//                         which keeps it in window.__side.late for window.__applyLate()); window.__setSidebarState(x)
//                         sets it (window.__ABSENT: left out)
//                  callback  0 to give no onSidebarChange; explicit  1 to give sidebarState and onSidebarChange as
//                         undefined;  below  1 to place the viewer's lower half below the window's bottom edge
//                  width  the width of the viewer's container in px (1000 without it); window.__width(px) changes it
//                  zoom, page  initialZoom ('fit-page', 'fit-width' or a number) and initialPage; left out when not given
import { createElement as h, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PdfViewer } from '@inkvero/pdf-viewer';
import '@inkvero/pdf-viewer/style.css';
import './host.css';

const q = new URLSearchParams(location.search);
const TOOLBARS = { all: true, nobox: ['pages', 'zoom'], off: false, withside: ['sidebar', 'pages', 'zoom'], noside: ['pages', 'zoom', 'search'] };
const rec = (window.__rec = { search: [], searchT: [], zoom: [], writes: [], reads: [], opens: [0], loads: 0, errors: 0, side: [], sideGets: [], pages: [] });
const ABSENT = (window.__ABSENT = '__absent__');
const sidebarParam = q.get('sidebar');
const sidebar = sidebarParam === null ? false : sidebarParam === 'true' ? true : sidebarParam === 'false' ? false : sidebarParam;
const side = (window.__side = { st: q.has('state') ? (q.get('state') === 'undefined' ? undefined : JSON.parse(q.get('state'))) : ABSENT, policy: 'accept', ask: false, late: [] });
const frame = document.getElementById('frame');
if (q.get('below') === '1') frame.classList.add('below');
window.__width = (px) => { frame.style.width = `${px}px`; };
if (q.get('width')) window.__width(Number(q.get('width')));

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
const onSidebarChange = (s) => {
  rec.side.push(s);
  rec.sideGets.push(window.__viewer.getSidebar());
  if (!side.ask) return;
  if (side.policy === 'accept' || (side.policy === 'partial' && s.view !== 'comments')) window.__setSidebarState(s);
  else if (side.policy === 'late') side.late.push(s);
};
const files = new Map(); // the same address gives the same input (a new array for "notpdf" would be a new document)
const render = (name) => {
  if (!files.has(name)) files.set(name, fileOf(name));
  const props = {
    ref: (v) => { window.__viewer = v; },
    file: files.get(name),
    assets: 'inkvero/',
    toolbar: TOOLBARS[q.get('toolbar') ?? 'all'],
    onDocumentLoad: () => { rec.loads++; },
    onError: () => { rec.errors++; },
    onSearchChange: (s) => { rec.search.push(s); rec.searchT.push(performance.now()); },
    onZoomChange: (zoom, scale) => rec.zoom.push([zoom, scale]),
    onPageChange: (n) => rec.pages.push(n),
  };
  if (sidebar !== ABSENT && sidebarParam !== 'absent') props.sidebar = sidebar;
  if (q.get('callback') !== '0') props.onSidebarChange = onSidebarChange;
  if (q.has('zoom')) props.initialZoom = Number(q.get('zoom')) || q.get('zoom');
  if (q.has('page')) props.initialPage = Number(q.get('page'));
  if (side.st !== ABSENT) props.sidebarState = side.st;
  if (q.get('explicit') === '1') Object.assign(props, { sidebarState: undefined, onSidebarChange: undefined });
  root.render(wrap(h(PdfViewer, props)));
};
let current = q.get('file');
window.__setSidebarState = (x) => { side.st = x; render(current); };
window.__applyLate = () => { for (const s of side.late.splice(0)) window.__setSidebarState(s); };
window.__open = (name) => {
  if (name !== current || name === 'notpdf') rec.opens.push(performance.now()); // the same address again is no new document
  if (name === 'notpdf') files.delete(name);
  current = name;
  render(name);
};
render(current);

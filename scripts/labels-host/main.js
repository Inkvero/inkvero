// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// The host page of scripts/labels-check.mjs. It mounts the viewer with a label set built here (functions cannot
// travel in a URL) and records, from before the viewer mounts, every text and shown attribute ever written under the
// root, every text written into a live region, and every error given to onError, in window.__rec.
// URL parameters:
//   file     url:<path> | abs:<url> | bytes:<doc> (no name) | obj ({}) | notpdf | empty | blobreject
//   name     fileName
//   labels   none | markers | markers2 | de
//   sidebar  off | thumbnails | bookmarks | comments        toolbar  a JSON array of toolbar items
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { PdfViewer } from '@inkvero/pdf-viewer';
import '@inkvero/pdf-viewer/style.css';
import { defaultViewerLabels } from '../../packages/pdf-viewer/src/labels.ts';
import { de } from './de.js';
import './host.css';

const q = new URLSearchParams(location.search);
const KEYS = Object.keys(defaultViewerLabels);
/** Every string value ⟦<tag>:<key>⟧, every function (...a) => '⟦<tag>:<key>|' + a.join('|') + '⟧'. */
const markers = (tag) => Object.fromEntries(KEYS.map((k) => [k, typeof defaultViewerLabels[k] === 'function'
  ? (...a) => `⟦${tag}:${k}|${a.join('|')}⟧` : `⟦${tag}:${k}⟧`]));
const SETS = { none: undefined, markers: markers('k'), markers2: markers('k2'), de };

// ---- the recorder ---------------------------------------------------------------------------------------------
const ATTRS = ['title', 'placeholder', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'alt'];
const rec = (window.__rec = { seen: [], keys: new Set(), live: [], errors: [], loads: [] });
const rootEl = document.getElementById('root');
const inTextLayer = (el) => !!el?.closest?.('.textLayer');
const add = (where, v, el) => {
  if (v == null || !/\S/.test(v) || inTextLayer(el)) return;
  const k = `${where}\u0000${v}\u0000${el?.tagName ?? ''}.${el?.className ?? ''}`;
  if (rec.keys.has(k)) return;
  rec.keys.add(k);
  rec.seen.push({ where, v, tag: el?.tagName?.toLowerCase() ?? '', cls: String(el?.className ?? ''), href: el?.getAttribute?.('href') ?? null, target: el?.getAttribute?.('target') ?? null });
};
const ownText = (el) => Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.data).join('');
const liveOf = (el) => el?.closest?.('[aria-live],[role=status],[role=alert]');
const lastLive = new Map();
const noteLive = (el) => {
  const region = liveOf(el);
  if (!region) return;
  const t = region.textContent;
  if (lastLive.get(region) !== t) { lastLive.set(region, t); if (/\S/.test(t)) rec.live.push(t); }
};
const scan = (n) => {
  if (n.nodeType === 3) { if (n.parentElement) { add('text', ownText(n.parentElement), n.parentElement); noteLive(n.parentElement); } return; }
  if (n.nodeType !== 1) return;
  for (const a of ATTRS) if (n.hasAttribute(a)) add('attr:' + a, n.getAttribute(a), n);
  const own = ownText(n);
  if (/\S/.test(own)) add('text', own, n);
  noteLive(n);
  for (const c of n.children) scan(c);
};
new MutationObserver((ms) => {
  for (const m of ms) {
    if (m.type === 'childList') {
      m.addedNodes.forEach(scan);
      if (m.target.nodeType === 1) { add('text', ownText(m.target), m.target); noteLive(m.target); }
    } else if (m.type === 'characterData') {
      const p = m.target.parentElement;
      if (p) { add('text', ownText(p), p); noteLive(p); }
    } else if (m.type === 'attributes') add('attr:' + m.attributeName, m.target.getAttribute(m.attributeName), m.target);
  }
}).observe(rootEl, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });

// ---- the document -----------------------------------------------------------------------------------------------
async function fileFrom(spec) {
  if (!spec) return undefined;
  const i = spec.indexOf(':');
  const kind = i < 0 ? spec : spec.slice(0, i), arg = i < 0 ? '' : spec.slice(i + 1);
  if (kind === 'url') return arg;
  if (kind === 'abs') return decodeURIComponent(arg);
  if (kind === 'obj') return {};
  if (kind === 'bytes') return new Uint8Array(await (await fetch(`docs/${arg}.pdf`)).arrayBuffer());
  if (kind === 'notpdf') return new TextEncoder().encode('Plain text, not a PDF.\n'.repeat(20));
  if (kind === 'empty') return new Uint8Array(0);
  if (kind === 'blobreject') { const b = new Blob(['x']); b.arrayBuffer = () => Promise.reject('blob read refused'); return b; }
  throw new Error('unknown file: ' + spec);
}
const file = await fileFrom(q.get('file'));
const sidebar = q.get('sidebar') ?? 'thumbnails';
const toolbar = q.get('toolbar') ? JSON.parse(q.get('toolbar')) : true;
const fileName = q.get('name') ?? undefined;

const root = createRoot(rootEl);
const render = (set) => root.render(h(PdfViewer, {
  ref: (v) => { window.__viewer = v; },
  file, fileName, toolbar, sidebar: sidebar === 'off' ? false : sidebar,
  ...(SETS[set] ? { labels: SETS[set] } : {}),
  onDocumentLoad: (info) => rec.loads.push(info),
  onError: (e) => rec.errors.push({
    message: String(e?.message ?? e), name: e?.name, isError: e instanceof Error, code: e?.code ?? null,
    details: e && typeof e === 'object' && 'details' in e ? JSON.parse(JSON.stringify(e.details ?? null)) : undefined,
    detailsKeys: e?.details && typeof e.details === 'object' ? Object.keys(e.details) : null,
    hasCause: !!e && typeof e === 'object' && 'cause' in e,
    cause: e?.cause instanceof Error ? { name: e.cause.name, message: e.cause.message } : e?.cause === undefined ? null : { value: String(e.cause) },
  }),
}));
window.__setLabels = (set) => render(set);
render(q.get('labels') ?? 'none');

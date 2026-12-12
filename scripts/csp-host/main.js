// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// The host page of scripts/csp-check.mjs: the viewer as a host application would mount it, with a handle and every
// callback recorded in window.__check for the driver. URL parameters: doc (a name in docs/), props (a JSON object of
// further viewer props), zoom, sidebar=1.
import { createElement as h, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { PdfViewer } from '@inkvero/pdf-viewer';
import '@inkvero/pdf-viewer/style.css';
import './host.css';

const query = new URLSearchParams(location.search);
const check = (window.__check = { events: [] });
const record = (type, data) => check.events.push({ type, data });
const viewer = (window.__viewer = createRef());
const zoom = query.get('zoom');
const props = query.get('props') ? JSON.parse(query.get('props')) : {};

createRoot(document.getElementById('root')).render(h(PdfViewer, {
  ref: viewer,
  file: `docs/${query.get('doc') || 'truetype'}.pdf`,
  sidebar: query.get('sidebar') === '1' ? 'thumbnails' : false,
  ...(zoom ? { initialZoom: Number.isNaN(Number(zoom)) ? zoom : Number(zoom) } : {}),
  ...props,
  onDocumentLoad: (info) => record('load', info),
  onError: (error) => record('error', String((error && error.message) || error)),
  onPageChange: (page) => record('page', page),
}));

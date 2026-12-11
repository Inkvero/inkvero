// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// The editor as a host application would mount it, for scripts/csp-check.mjs. URL parameters: doc, props.
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { PdfEditor } from '@inkvero/pdf-editor';
import '@inkvero/pdf-editor/style.css';
import './host.css';

const query = new URLSearchParams(location.search);
const check = (window.__check = { events: [] });
const record = (type, data) => check.events.push({ type, data });
const props = query.get('props') ? JSON.parse(query.get('props')) : {};

createRoot(document.getElementById('root')).render(h(PdfEditor, {
  file: `docs/${query.get('doc') || 'truetype'}.pdf`,
  ...props,
  onDocumentLoad: (info) => record('load', info),
  onError: (error) => record('error', String((error && error.message) || error)),
}));

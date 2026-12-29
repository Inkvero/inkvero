// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
//
// The strict content security policy the browser checks serve their host pages with (scripts/csp-check.mjs,
// scripts/labels-check.mjs). In a module of its own: csp-check.mjs runs its check when it is imported.

/** The policy a host that will not relax anything sends. */
export const POLICY = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

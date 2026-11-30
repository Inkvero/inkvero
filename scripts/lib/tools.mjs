// External tools and system files the test scripts use, looked up once. Checks that need something missing are
// skipped with a "SKIP" line naming what is missing (scripts/run-tests.mjs counts those lines), never failed.
import { accessSync, constants, existsSync } from 'node:fs';
import path from 'node:path';

/** The real-world PDFs that ship with bash's documentation (macOS has them; most Linux systems do not).
 *  INKVERO_BASH_DOC points elsewhere (or at an empty folder, to try the skips). */
export const BASH_DOC = process.env.INKVERO_BASH_DOC ?? '/usr/share/doc/bash';
export const bashDoc = (name) => path.join(BASH_DOC, name);

const found = new Map();
/** Absolute path of an executable on PATH, or null. */
export function tool(name) {
  if (found.has(name)) return found.get(name);
  let hit = null;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, name);
    try { accessSync(f, constants.X_OK); hit = f; break; } catch { /* next */ }
  }
  found.set(name, hit);
  return hit;
}

/** Are all these tools on PATH and files present? If not, print one SKIP line for `what` and return false. */
export function needs(what, { tools = [], files = [] } = {}) {
  const missing = [...tools.filter((t) => !tool(t)), ...files.filter((f) => !existsSync(f))];
  if (!missing.length) return true;
  console.log(`SKIP  ${what} (missing: ${missing.join(', ')})`);
  return false;
}

/** Skip a whole script: one SKIP line, then the usual summary with nothing run. */
export function skipScript(what, requirements) {
  if (needs(what, requirements)) return;
  console.log('all passed (0)');
  process.exit(0);
}

/** The tools of Poppler the scripts use. */
export const POPPLER = ['pdftoppm', 'pdftotext'];

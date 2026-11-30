// Runs every Node test script (scripts/test-*.mjs), then the CSS scope check, the copy-assets check and the
// component smoke tests (vitest in each package), and prints a summary.
//   node scripts/run-tests.mjs              everything
//   node scripts/run-tests.mjs export crypt  only test-export.mjs and test-crypt.mjs
//   node scripts/run-tests.mjs --no-smoke   skip the vitest smoke tests
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleCss, unscoped } from './lib/css.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const only = args.filter((a) => !a.startsWith('--'));
const verbose = args.includes('--verbose');

/** Run a command; resolves with its exit code and output. */
function run(cmd, argv, cwd = root) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const env = { ...process.env, NO_COLOR: '1' };
    delete env.FORCE_COLOR;
    const child = spawn(cmd, argv, { cwd, env });
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (verbose) process.stdout.write(d); });
    child.stderr.on('data', (d) => { out += d; if (verbose) process.stderr.write(d); });
    child.on('close', (code) => resolve({ code: code ?? 1, out, ms: Date.now() - t0 }));
  });
}

/** Passed / failed / skipped counts from a test script's output. */
function count(out) {
  const lines = out.split('\n');
  let passed = null, failed = 0;
  for (const l of lines.slice(-6).reverse()) {
    let m;
    if ((m = /all passed \((\d+)\)/.exec(l))) { passed = +m[1]; break; }
    if ((m = /(\d+) passed, (\d+) failed/i.exec(l))) { passed = +m[1]; failed = +m[2]; break; }
    if ((m = /(\d+) failed, (\d+) passed/i.exec(l))) { failed = +m[1]; passed = +m[2]; break; }
  }
  const tagged = (re) => lines.filter((l) => re.test(l)).length;
  if (passed === null) { passed = tagged(/^\s*(PASS|ok)\b/); failed = tagged(/^\s*(FAIL|not ok)\b/); }
  const skipped = tagged(/^\s*SKIP\b/);
  return { passed, failed, skipped };
}

const tests = readdirSync(path.join(root, 'scripts')).filter((f) => /^test-.*\.mjs$/.test(f)).sort()
  .filter((f) => !only.length || only.some((o) => f === `test-${o}.mjs` || f === o));
const rows = [];
for (const f of tests) {
  process.stdout.write(`${f.padEnd(26)} `);
  const r = await run(process.execPath, [path.join('scripts', f)]);
  const c = count(r.out);
  const ok = r.code === 0 && c.failed === 0;
  rows.push({ name: f, ok, ...c, ms: r.ms });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${String(c.passed).padStart(4)} passed${c.failed ? `, ${c.failed} failed` : ''}${c.skipped ? `, ${c.skipped} skipped` : ''}  (${(r.ms / 1000).toFixed(1)} s)`);
  if (!ok && !verbose) console.log(r.out.split('\n').filter((l) => /^\s*FAIL|Error/.test(l)).slice(0, 15).map((l) => '    ' + l).join('\n'));
  if (verbose || process.env.CI) for (const l of r.out.split('\n').filter((x) => /^\s*SKIP\b/.test(x))) console.log('    ' + l.trim());
}

if (!only.length) {
  // every rule of both stylesheets is scoped under the component's root class
  const sheets = [['packages/pdf-editor/src/styles/index.css', ['.inkvero', '.inkvero-editor']], ['packages/pdf-viewer/src/styles/index.css', ['.inkvero', '.inkvero-viewer']]];
  let selectors = 0, bad = 0;
  for (const [f, roots] of sheets) {
    const css = bundleCss(path.join(root, f));
    selectors += css.length;
    const u = unscoped(css, roots);
    bad += u.length;
    for (const b of u.slice(0, 5)) console.log(`    ${f}: unscoped ${b.sel}`);
  }
  rows.push({ name: 'css scope', ok: bad === 0, passed: bad ? 0 : sheets.length, failed: bad, skipped: 0, ms: 0 });
  console.log(`${'css scope'.padEnd(26)} ${bad ? 'FAIL' : 'ok  '} ${sheets.length} stylesheets${bad ? `, ${bad} unscoped selectors` : ''}`);

  // the copy-assets script ships twice (one per package) and must stay the same
  const bins = ['packages/pdf-editor/bin/copy-assets.mjs', 'packages/pdf-viewer/bin/copy-assets.mjs'].map((f) => readFileSync(path.join(root, f), 'utf8'));
  const same = bins[0] === bins[1];
  rows.push({ name: 'copy-assets bins', ok: same, passed: same ? 1 : 0, failed: same ? 0 : 1, skipped: 0, ms: 0 });
  console.log(`${'copy-assets bins'.padEnd(26)} ${same ? 'ok  ' : 'FAIL'} ${same ? 'identical' : 'packages/*/bin/copy-assets.mjs differ'}`);

  if (!args.includes('--no-smoke')) {
    for (const pkg of ['pdf-viewer', 'pdf-editor']) {
      const name = `smoke: ${pkg}`;
      process.stdout.write(`${name.padEnd(26)} `);
      const r = await run(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run'], path.join(root, 'packages', pkg));
      const m = /Tests\s+(?:(\d+) failed \| )?(\d+) passed/.exec(r.out.replace(new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g'), ''));
      const failed = m?.[1] ? +m[1] : r.code ? 1 : 0, passed = m ? +m[2] : 0;
      const ok = r.code === 0;
      rows.push({ name, ok, passed, failed, skipped: 0, ms: r.ms });
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${String(passed).padStart(4)} passed${failed ? `, ${failed} failed` : ''}  (${(r.ms / 1000).toFixed(1)} s)`);
      if (!ok && !verbose) console.log(r.out.split('\n').slice(-40).map((l) => '    ' + l).join('\n'));
    }
  }
}

const failedRows = rows.filter((r) => !r.ok);
const scripts = rows.filter((r) => r.name.startsWith('test-'));
const total = rows.reduce((a, r) => a + r.passed, 0);
const skips = rows.reduce((a, r) => a + r.skipped, 0);
console.log(`\n${scripts.length} test scripts ran, ${scripts.filter((r) => r.ok).length} passed; ${rows.length - scripts.length} other suites; ${total} checks passed; `
  + `${skips} group(s) of checks skipped for a missing tool or file (SKIP lines); `
  + (failedRows.length ? `${failedRows.length} suite(s) FAILED: ${failedRows.map((r) => r.name).join(', ')}` : 'no failures'));
process.exit(failedRows.length ? 1 : 0);

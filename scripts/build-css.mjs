// Bundle a package's stylesheet:  node build-css.mjs <entry.css> <out.css> <root class>...
// Inlines the relative @imports and fails when a rule is not scoped under one of the root classes, so nothing in
// the published style.css can style the host page.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bundleCss, unscoped } from './lib/css.mjs';

const [entry, out, ...roots] = process.argv.slice(2);
if (!entry || !out || !roots.length) {
  console.error('usage: node build-css.mjs <entry.css> <out.css> <root class>...');
  process.exit(2);
}
const css = bundleCss(entry);
const bad = unscoped(css, roots);
if (bad.length) {
  console.error(`${entry}: ${bad.length} selector(s) not scoped under ${roots.join(' / ')}:`);
  for (const b of bad.slice(0, 20)) console.error('  ' + (b.ctx.length ? b.ctx.join(' > ') + ' > ' : '') + b.sel);
  process.exit(1);
}
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, css);
console.log(`${out}: ${(css.length / 1024).toFixed(1)} kB`);

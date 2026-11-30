// The visible line a triple-click selects (packages/core/src/textLine.ts, used by TextLayer.tsx), in Node:
//   node scripts/test-textline.mjs
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { bashDoc } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { lineRange, spanBox, COLUMN_GAP } = await import('../packages/core/src/textLine.ts');

let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL', msg, extra); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, `${JSON.stringify(a)} != ${JSON.stringify(b)}`);

// items as pdf.js gives them: transform [a b c d e f], width along the baseline, height = size
const item = (str, x, y, width, size = 10, angle = 0) => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return { str, transform: [size * c, size * s, -size * s, size * c, x, y], width, height: size };
};
const B = (items) => items.map(spanBox);

// a line in three items (a bold word in the middle), a space item, the next line, and a second column
const L = B([
  item('A line with a ', 72, 700, 60), item('bold', 132, 700, 20), item(' ', 152, 700, 2.5), item('word in it', 154.5, 700, 45),
  item('The next line', 72, 688, 55),
  item('Other column', 72 + 60 + 20 + 2.5 + 45 + 30, 700, 50), // 30 pt after: 3 sizes, a column gap
]);
eq(lineRange(L, 0), [0, 3], 'first item: the whole line, not the next one or the other column');
eq(lineRange(L, 1), [0, 3], 'the bold word: the whole line');
eq(lineRange(L, 3), [0, 3], 'last item: the whole line');
eq(lineRange(L, 4), [4, 4], 'a line of one item');
eq(lineRange(L, 5), [5, 5], 'the other column on the same baseline is a line of its own');
eq(lineRange(L, 2), [2, 2], 'a white-space item alone stays alone');
// a gap just under / over COLUMN_GAP x size
const G = (gap) => B([item('left', 0, 0, 20), item('right', 20 + gap, 0, 20)]);
eq(lineRange(G(COLUMN_GAP * 10 - 0.1), 0), [0, 1], 'gap under the column gap joins');
eq(lineRange(G(COLUMN_GAP * 10 + 0.1), 0), [0, 0], 'gap over the column gap separates');
// a raised footnote mark (baseline 3 pt up, smaller) belongs to the line; a line 6 pt below does not
const R = B([item('text', 0, 0, 20), item('1', 20.5, 3, 3, 6), item('more', 24, 0, 20), item('below', 0, -6, 20)]);
eq(lineRange(R, 0), [0, 2], 'a raised mark within half a size is on the line');
eq(lineRange(R, 3), [3, 3], 'a baseline more than half a size away is another line');
// items out of order in the content stream: the range covers all of them
const O = B([item('end', 60, 0, 20), item('start', 0, 0, 25), item('middle', 30, 0, 25)]);
eq(lineRange(O, 2), [0, 2], 'out-of-order items: first to last in item order');
// rotated text (90 degrees): the same rule in the item's own frame
const V = B([item('up ', 100, 0, 15, 10, Math.PI / 2), item('the page', 100, 16, 40, 10, Math.PI / 2), item('next', 112, 0, 20, 10, Math.PI / 2)]);
eq(lineRange(V, 0), [0, 1], 'rotated: along its own baseline');
eq(lineRange(V, 2), [2, 2], 'rotated: the next line apart');
// a long item covering a short one after it, then one that follows the long item
const C = B([item('long long long', 0, 0, 80), item('x', 10, 0, 5), item('after', 82, 0, 20)]);
eq(lineRange(C, 1), [0, 2], 'from an item under a longer one: the chain reaches past it');

// a real document: article.pdf page 1, the line with a bold word (several items)
const ARTICLE = bashDoc('article.pdf');
if (existsSync(ARTICLE)) {
  const pdfjs = await import(pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(ARTICLE)), standardFontDataUrl: path.join(root, 'node_modules/pdfjs-dist/standard_fonts') + '/' }).promise;
  const tc = await (await doc.getPage(1)).getTextContent({ includeMarkedContent: true, disableNormalization: true });
  const items = tc.items.filter((it) => 'str' in it);
  const boxes = items.map(spanBox);
  const hit = items.findIndex((it) => it.str.includes('described later in this article'));
  ok(hit >= 0, 'article.pdf p1: the item is there');
  if (hit >= 0) {
    const [a, b] = lineRange(boxes, hit);
    const text = items.slice(a, b + 1).map((it) => it.str).join('');
    ok(b > a, 'article.pdf p1: the line is more than the one item', text);
    ok(text.includes(items[hit].str) && text.length > items[hit].str.length, 'article.pdf p1: it includes the item and more', text);
    // every item of the range sits on the item's baseline
    ok(items.slice(a, b + 1).every((it) => !it.str.trim() || Math.abs(it.transform[5] - items[hit].transform[5]) < 0.5 * items[hit].height), 'article.pdf p1: one baseline', text);
    // nothing on that baseline next to the range (within a column gap) is left out
    const left = boxes.filter((x, i) => (i < a || i > b) && !x.blank && Math.abs(x.p - boxes[hit].p) < 0.5 * x.size);
    const s0 = Math.min(...boxes.slice(a, b + 1).filter((x) => !x.blank).map((x) => x.s0)), s1 = Math.max(...boxes.slice(a, b + 1).map((x) => x.s1));
    ok(left.every((x) => x.s1 <= s0 - COLUMN_GAP * x.size || x.s0 >= s1 + COLUMN_GAP * x.size), 'article.pdf p1: no piece of the line left out');
    console.log('article.pdf p1 line:', JSON.stringify(text));
  }
} else console.log('SKIP  real-document checks (missing: article.pdf)');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

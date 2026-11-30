// Bookmark tree operations (packages/pdf-editor/src/outline.ts) in Node:  node scripts/test-outline.mjs
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.endsWith('?url')) return { url: 'data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(legacyWorker)), shortCircuit: true };
    if (spec === 'pdfjs-dist') return { url: legacy, shortCircuit: true };
    if (spec.startsWith('.') && !path.extname(spec) && ctx.parentURL?.endsWith('.ts')) {
      const f = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec + '.ts');
      if (existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

const o = await import('../packages/pdf-editor/src/outline.ts');
const store = await import('../packages/pdf-editor/src/store.ts');

let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL', msg, extra); } };
const J = JSON.stringify;
/** Compact view: [id, page?, kids?] with '*' after an open node's id. */
const view = (ns) => ns.map((n) => [n.id + (n.open ? '*' : ''), n.page, ...(n.children.length ? [view(n.children)] : [])]);

// ---- materialise -----------------------------------------------------------------------------
const sn = (key, page, children = [], extra = {}) => ({ key, title: 'T' + key, page, bold: false, italic: false, open: false, gone: false, link: false, children, ...extra });
const derived = {
  edited: false, headings: true, count: 7,
  sections: [
    { src: 0, name: 'a.pdf', nodes: [
      sn('0/0', 'p1', [sn('0/0/0', 'p2', [], { bold: true }), sn('0/0/1', null, [], { gone: true })], { open: true }),
      sn('0/1', null, [], { link: true, italic: true }),
      sn('0/2', 'p3', [sn('0/2/0', 'p3')]), // closed in the file
    ] },
    { src: 1, name: 'b.pdf', nodes: [sn('1/0', 'p4')] },
  ],
};
{
  const m = o.materialise(derived);
  ok(J(view(m.nodes)) === J([['0/0*', 'p1', [['0/0/0', 'p2'], ['0/0/1', null]]], ['0/1', null], ['0/2', 'p3', [['0/2/0', 'p3']]], ['1/0', 'p4']]),
    'materialise: sections concatenated without headings, ids = keys, gone page -> null, open as in the file', J(view(m.nodes)));
  ok(m.lost === 1, 'materialise: counts the web links / actions it drops', String(m.lost));
  ok(m.nodes[0].children[0].bold === true && m.nodes[1].italic === true && !('bold' in m.nodes[1]) && m.nodes[0].title === 'T0/0', 'materialise: title, bold, italic kept (absent when false)');
  const m2 = o.materialise(derived, (n) => (n.key === '0/2' ? true : n.key === '0/0' ? false : n.open));
  ok(!m2.nodes[0].open && m2.nodes[2].open === true, 'materialise: the open state as shown (panel toggles) wins');
  ok(!('open' in o.materialise({ ...derived, sections: [{ src: 0, name: '', nodes: [sn('x', 'p1', [], { open: true })] }] }).nodes[0]), 'materialise: a childless node is not marked open');
}
{
  // web links / actions and colours survive: url, a reference to the file's own item, /C
  const orig = { src: 0, path: [1], title: 'T0/1' };
  const web = sn('0/1', null, [], { link: true, url: 'https://x.test/', orig, color: [1, 0, 0] });
  const act = sn('0/2', null, [], { link: true, orig: { src: 0, path: [2], title: 'T0/2' } });
  const m = o.materialise({ ...derived, sections: [{ src: 0, name: '', nodes: [web, act, sn('0/3', 'p1', [], { color: [0, 0, 0.5] })] }] });
  ok(m.lost === 0, 'materialise: a link or action with url / orig is not lost', String(m.lost));
  ok(m.nodes[0].url === 'https://x.test/' && J(m.nodes[0].orig) === J(orig) && J(m.nodes[0].color) === J([1, 0, 0]) && m.nodes[0].page === null, 'materialise: url, orig and colour kept');
  ok(!('url' in m.nodes[1]) && m.nodes[1].orig.path[0] === 2 && J(m.nodes[2].color) === J([0, 0, 0.5]) && !('orig' in m.nodes[2]), 'materialise: an action keeps only its reference; a page bookmark its colour');
  const t = o.shownOf(m.nodes, new Set(['p1']));
  const [a, b, c] = t.sections[0].nodes;
  ok(a.link && b.link && !c.link && a.url === 'https://x.test/' && J(c.color) === J([0, 0, 0.5]), 'shownOf: an edited link / action shows as a link, colour passed on');
}

// ---- shown tree of an edited outline -----------------------------------------------------------
{
  const nodes = [{ id: 'a', title: 'A', page: 'p1', open: true, children: [{ id: 'b', title: 'B', page: 'gone', children: [] }] }, { id: 'c', title: 'C', page: null, children: [] }];
  const t = o.shownOf(nodes, new Set(['p1']));
  const [a, c] = t.sections[0].nodes;
  ok(t.edited && !t.headings && t.count === 3, 'shownOf: one section, no heading, count of all nodes');
  ok(a.key === 'a' && a.page === 'p1' && a.open && !a.gone, 'shownOf: live node');
  ok(a.children[0].page === null && a.children[0].gone, 'shownOf: node on a deleted page is gone (greyed), no page to go to');
  ok(c.page === null && !c.gone, 'shownOf: title-only node is not "gone"');
  ok(o.shownOf([], new Set()).sections.length === 0, 'shownOf: empty outline');
}

// ---- operations ------------------------------------------------------------------------------
const N = (id, page = 'p', children = [], extra = {}) => ({ id, title: id.toUpperCase(), page, children, ...extra });
const tree = () => [N('a', 'p1', [N('a1'), N('a2', 'p', [N('a2x')]), N('a3')]), N('b'), N('c')];
{
  const t = tree();
  ok(J(o.pathOf(t, 'a2x')) === '[0,1,0]' && o.pathOf(t, 'zz') === null && o.findNode(t, 'a3').id === 'a3', 'pathOf / findNode');

  // add
  const n = N('new', 'p9');
  ok(J(view(o.addNode(t, 'a1', n))[0][2].map((x) => x[0])) === J(['a1', 'new', 'a2', 'a3']), 'add: after the selected node, as its sibling');
  ok(J(view(o.addNode(t, null, n)).map((x) => x[0])) === J(['a', 'b', 'c', 'new']), 'add: nothing selected: at the end');
  ok(J(view(o.addNode(t, 'nope', n)).map((x) => x[0])) === J(['a', 'b', 'c', 'new']), 'add: unknown id: at the end');
  ok(J(t) === J(tree()), 'operations do not mutate their input');

  // rename
  const r = o.renameNode(t, 'a2x', '  New   title ');
  ok(o.findNode(r, 'a2x').title === 'New title' && r[1] === t[1], 'rename: whitespace collapsed; untouched branches shared');
  ok(o.renameNode(t, 'a2x', '   ') === t && o.renameNode(t, 'a2x', 'A2X') === t && o.renameNode(t, 'zz', 'x') === t, 'rename: blank, same title or unknown id: no change (same array)');

  // delete with children
  const d = o.removeNode(t, 'a2');
  ok(J(view(d)[0][2].map((x) => x[0])) === J(['a1', 'a3']) && !o.findNode(d, 'a2x'), 'delete: the node and its children go');
  ok(J(view(o.removeNode(t, 'a')).map((x) => x[0])) === J(['b', 'c']), 'delete: a top-level parent with its subtree');
  ok(o.removeNode(t, 'zz') === t, 'delete: unknown id: no change');

  // indent / outdent
  const i1 = o.indentNode(t, 'b');
  ok(J(view(i1)) === J([['a*', 'p1', [['a1', 'p'], ['a2', 'p', [['a2x', 'p']]], ['a3', 'p'], ['b', 'p']]], ['c', 'p']]), 'indent: becomes the last child of its previous sibling, which opens', J(view(i1)));
  ok(o.indentNode(t, 'a') === t && o.indentNode(t, 'a1') === t, 'indent: first among its siblings: no change');
  const i2 = o.indentNode(t, 'a3');
  ok(J(view(i2)[0][2][1]) === J(['a2*', 'p', [['a2x', 'p'], ['a3', 'p']]]), 'indent: inside a nested list');
  const u1 = o.outdentNode(t, 'a2');
  ok(J(view(u1)) === J([['a', 'p1', [['a1', 'p'], ['a3', 'p']]], ['a2', 'p', [['a2x', 'p']]], ['b', 'p'], ['c', 'p']]), 'outdent: becomes the next sibling of its parent, with its own children; later siblings stay', J(view(u1)));
  ok(o.outdentNode(t, 'b') === t, 'outdent: top level: no change');
  const only = [N('p', 'p', [N('k')], { open: true })];
  const u2 = o.outdentNode(only, 'k');
  ok(J(view(u2)) === J([['p', 'p'], ['k', 'p']]) && !('open' in u2[0]), 'outdent: the last child: the parent is no longer marked open');
  ok(J(o.outdentNode(o.indentNode(t, 'b'), 'b')) === J([{ ...t[0], open: true }, t[1], t[2]]), 'indent then outdent: back in place');

  // move
  ok(J(view(o.moveNode(t, 'c', -1)).map((x) => x[0])) === J(['a', 'c', 'b']), 'move up among siblings');
  ok(J(view(o.moveNode(t, 'a1', 1))[0][2].map((x) => x[0])) === J(['a2', 'a1', 'a3']), 'move down inside a nested list');
  ok(o.moveNode(t, 'a', -1) === t && o.moveNode(t, 'c', 1) === t && o.moveNode(t, 'a3', 1) === t, 'move past either end: no change');
  ok(J(view(o.moveNode(t, 'c', -5)).map((x) => x[0])) === J(['c', 'a', 'b']), 'move: clamped');

  // retarget / open
  const g = o.retargetNode(t, 'a2x', 'p7');
  ok(o.findNode(g, 'a2x').page === 'p7' && o.retargetNode(t, 'a2x', 'p') === t, 'retarget: new page; same page: no change');
  ok(o.findNode(o.retargetNode(t, 'b', null), 'b').page === null, 'retarget to null: a title only');
  const op = o.setOpenNode(t, 'a', true);
  ok(op[0].open === true && o.setOpenNode(op, 'a', true) === op && !('open' in o.setOpenNode(op, 'a', false)[0]), 'setOpen');
}

// ---- drag and drop: moveNodeTo ------------------------------------------------------------------
{
  const t = tree();
  const top = (ns) => J(ns.map((n) => n.id));
  const kids = (ns, id) => J(o.findNode(ns, id).children.map((n) => n.id));
  ok(top(o.moveNodeTo(t, 'c', 'a', 'before')) === J(['c', 'a', 'b']), 'moveNodeTo: before an earlier node');
  ok(top(o.moveNodeTo(t, 'a', 'c', 'after')) === J(['b', 'c', 'a']), 'moveNodeTo: after a later node');
  ok(top(o.moveNodeTo(t, 'a', 'c', 'before')) === J(['b', 'a', 'c']), 'moveNodeTo: before a later node (index after removal)');
  const into = o.moveNodeTo(t, 'c', 'b', 'into');
  ok(top(into) === J(['a', 'b']) && kids(into, 'b') === J(['c']) && o.findNode(into, 'b').open === true, 'moveNodeTo: into a node, which opens');
  ok(kids(o.moveNodeTo(t, 'b', 'a', 'into'), 'a') === J(['a1', 'a2', 'a3', 'b']), 'moveNodeTo: into = last child');
  const out = o.moveNodeTo(t, 'a2x', 'c', 'after');
  ok(top(out) === J(['a', 'b', 'c', 'a2x']) && kids(out, 'a2') === '[]' && !('open' in o.findNode(out, 'a2')), 'moveNodeTo: out to the top level');
  const open2 = [N('p', 'p', [N('k')], { open: true }), N('q')];
  ok(!('open' in o.findNode(o.moveNodeTo(open2, 'k', 'q', 'after'), 'p')), 'moveNodeTo: a parent left empty loses its open mark');
  const sub = o.moveNodeTo(t, 'a', 'c', 'into');
  ok(top(sub) === J(['b', 'c']) && kids(sub, 'a') === J(['a1', 'a2', 'a3']) && kids(sub, 'a2') === J(['a2x']), 'moveNodeTo: the whole subtree moves');
  ok(kids(o.moveNodeTo(t, 'a3', 'a1', 'before'), 'a') === J(['a3', 'a1', 'a2']), 'moveNodeTo: among deeper siblings');
  ok(o.moveNodeTo(t, 'a', 'a', 'into') === t && o.moveNodeTo(t, 'a', 'a', 'before') === t, 'moveNodeTo: not onto itself');
  ok(['before', 'after', 'into'].every((p) => o.moveNodeTo(t, 'a', 'a2', p) === t && o.moveNodeTo(t, 'a', 'a2x', p) === t), 'moveNodeTo: never into its own descendants');
  ok(o.moveNodeTo(t, 'zz', 'a', 'into') === t && o.moveNodeTo(t, 'a', 'zz', 'into') === t, 'moveNodeTo: unknown ids');
  ok(o.moveNodeTo(t, 'a', 'b', 'before') === t && o.moveNodeTo(t, 'b', 'a', 'after') === t && o.moveNodeTo(t, 'a3', 'a', 'into') === t && o.moveNodeTo(t, 'a2x', 'a2', 'into') === t,
    'moveNodeTo: a drop that changes nothing returns the same array (no undo step)');
  ok(J(t) === J(tree()), 'moveNodeTo does not mutate its input');
  store.resetDoc({ pages: [{ id: 'p1', src: 0, index: 0, rot: 0, crop: null }], objs: [], forms: {} }, 'd.pdf');
  ok(o.editOutline(() => o.materialise(derived), (ns) => o.moveNodeTo(ns, '1/0', '0/1', 'into')) >= 0 && o.findNode(store.getState().doc.outline, '0/1').children[0].id === '1/0', 'a drag is an outline edit (also across files)');
  store.undo();
  ok(store.getState().doc.outline === undefined, 'a drag is one undo step');
}

// ---- store glue: one undo step per edit, materialising on the first ------------------------------
{
  store.resetDoc({ pages: [{ id: 'p1', src: 0, index: 0, rot: 0, crop: null }], objs: [], forms: {} }, 't.pdf');
  let materialised = 0;
  const shown = () => { materialised++; return o.materialise(derived); };
  ok(o.editOutline(shown, (ns) => ns) === -1 && !store.getState().doc.outline && !store.canUndo(), 'editOutline: an edit that changes nothing materialises nothing, no undo step');
  const lost = o.editOutline(shown, (ns) => o.renameNode(ns, '0/1', 'Web'));
  ok(lost === 1 && materialised === 2 && o.findNode(store.getState().doc.outline, '0/1').title === 'Web', 'editOutline: the first edit materialises the shown tree and applies the edit; reports what was lost');
  const after1 = store.getState().doc.outline;
  ok(o.editOutline(shown, (ns) => o.removeNode(ns, '0/0')) === 0 && materialised === 2, 'editOutline: later edits work on doc.outline (no second materialise)');
  ok(!o.findNode(store.getState().doc.outline, '0/0/0'), 'editOutline: delete with children applied');
  store.undo();
  ok(store.getState().doc.outline === after1, 'undo: back to the outline before the delete');
  store.undo();
  ok(store.getState().doc.outline === undefined, 'undo: back to the derived outline (doc.outline absent)');
  store.redo(); store.redo();
  ok(!o.findNode(store.getState().doc.outline, '0/0'), 'redo: both edits again');
  // open state: changes the document (for the export) but is no undo step
  const before = store.getState().doc.outline;
  o.setOutlineOpen('0/2', true);
  ok(store.getState().doc.outline[0].id === '0/1' && o.findNode(store.getState().doc.outline, '0/2').open === true, 'setOutlineOpen: stored in doc.outline');
  store.undo();
  ok(store.getState().doc.outline !== before && o.findNode(store.getState().doc.outline, '0/0'), 'setOutlineOpen made no undo step of its own (undo went to the step before the delete)');
}

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

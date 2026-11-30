// Autosave (packages/pdf-editor/src/autosave.ts) in Node:  node scripts/test-autosave.mjs
// Pure helpers, then several tabs (each its own module instances) over an in-memory IndexedDB stand-in.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
// A module URL may carry `?tab=X`: its relative imports then carry it too, so each "tab" below has its own
// instance of autosave.ts, store.ts, pdf.ts... (its own document and recovery state) over one shared IndexedDB.
const assets = path.join(root, 'node_modules/pdfjs-dist') + '/';
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.endsWith('?url')) return { url: 'data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(legacyWorker)), shortCircuit: true };
    if (spec === 'pdfjs-dist') return { url: legacy, shortCircuit: true };
    const parent = ctx.parentURL ? new URL(ctx.parentURL) : null;
    if (spec.startsWith('.') && !path.extname(spec) && parent?.pathname.endsWith('.ts')) {
      const f = path.resolve(path.dirname(fileURLToPath(parent.href.split('?')[0])), spec + '.ts');
      if (existsSync(f)) return { url: pathToFileURL(f).href + parent.search, shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    const r = next(url, ctx);
    if (new URL(url).pathname.endsWith('/src/host.ts')) return { ...r, source: String(r.source).replace('resolveAssets();', `resolveAssets(${JSON.stringify({ pdfjs: assets, pdfjsWorker: legacyWorker })});`) };
    return r;
  },
});

const { contentKey, usedSources, remapSources, compactSources, relativeTime, pickOrphans, MAX_ORPHANS } = await import('../packages/pdf-editor/src/autosave.ts');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log('FAIL', msg); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

// content key
const a = new Uint8Array([1, 2, 3]), b = new Uint8Array([1, 2, 4]);
ok((await contentKey(a)) === (await contentKey(new Uint8Array([1, 2, 3]))), 'same bytes, same key');
ok((await contentKey(a)) !== (await contentKey(b)), 'different bytes, different key');
ok((await contentKey(new Uint8Array(0))).startsWith('0-'), 'key starts with the length');

const page = (id, src) => ({ id, src, index: 0, rot: 0, crop: null });
const obj = (id, extra = {}) => ({ id, page: 'p', type: 'text', x: 0, y: 0, w: 1, h: 1, rot: 0, color: '#000', fill: '', stroke: 1, font: 'Helvetica', size: 12, bold: false, italic: false, ...extra });
const doc = {
  pages: [page('a', 4), page('b', 1), page('c', 4)],
  objs: [obj('o1'), obj('o2', { pf: { src: 7, key: 'g_d0_f1', asc: 0.9 } }), obj('o3', { src: 'data:image/png;base64,3:x' })],
  forms: { '1:name': 'x', '4:a:b': true, 'weird': 'k' },
};
eq(usedSources(doc), [1, 4, 7], 'used sources');
const frozen = JSON.stringify(doc);
const m = remapSources(doc, new Map([[1, 10], [4, 11], [7, 12]]));
eq(m.pages.map((p) => p.src), [11, 10, 11], 'pages remapped');
eq(m.objs[1].pf.src, 12, 'pdf font source remapped');
eq(m.objs[2].src, 'data:image/png;base64,3:x', 'image data untouched');
eq(Object.keys(m.forms).sort(), ['10:name', '11:a:b', 'weird'], 'form keys remapped, colon in field name kept');
ok(m.forms['11:a:b'] === true && m.forms['10:name'] === 'x', 'form values kept');
ok(JSON.stringify(doc) === frozen, 'input not modified');
ok(m.objs[0] === doc.objs[0], 'objects without a source are shared, not copied');
eq(remapSources(doc, new Map()), doc, 'empty map is identity');
const c = compactSources(doc);
eq(c.used, [1, 4, 7], 'compact: used');
eq(c.doc.pages.map((p) => p.src), [1, 0, 1], 'compact: pages');
eq(c.doc.objs[1].pf.src, 2, 'compact: font source');
eq(Object.keys(c.doc.forms).sort(), ['0:name', '1:a:b', 'weird'], 'compact: forms');
// round trip: compact then shift as a restore into a non-empty registry (3 sources already there)
const back = remapSources(c.doc, new Map([[0, 3], [1, 4], [2, 5]]));
eq(back.pages.map((p) => p.src), [4, 3, 4], 'restore with offset');

const now = 1e12;
eq(relativeTime(now - 5e3, now), 'just now', 'time: now');
eq(relativeTime(now - 3 * 60e3, now), '3 minutes ago', 'time: minutes');
eq(relativeTime(now - 3600e3, now), 'an hour ago', 'time: hour');
eq(relativeTime(now - 50 * 3600e3, now), '2 days ago', 'time: days');

// fields without a source index (the edited bookmark outline) survive remapping and compacting
{
  const outline = [{ id: 'a', title: 'One', page: doc.pages[0].id, children: [{ id: 'b', title: 'Two', page: null, children: [] }] }];
  const withOutline = { ...doc, outline };
  ok(remapSources(withOutline, new Map([[1, 10]])).outline === outline, 'remapSources keeps doc.outline');
  ok(compactSources(withOutline).doc.outline === outline, 'compactSources keeps doc.outline');
  ok(!('outline' in remapSources(doc, new Map())), 'no outline is not invented');
}
// ---- which copies are offered (pure) ----------------------------------------------
{
  const ms = [{ tab: 'a', savedAt: 1 }, { tab: 'b', savedAt: 5 }, { tab: 'me', savedAt: 9 }, { tab: 'c', savedAt: 3 }, { tab: 'd', savedAt: 7 }];
  const r = pickOrphans(ms, 'me', new Set(['d']), 2);
  eq(r.offer.map((m) => m.tab), ['b', 'c'], 'orphans: gone tabs only, newest first, capped');
  eq(r.drop.map((m) => m.tab), ['a'], 'orphans: the older rest is dropped; the live tab is not touched');
  ok(MAX_ORPHANS === 5, 'at most 5 copies of closed tabs are kept');
}

// ---- several tabs over one IndexedDB (a small in-memory stand-in) -----------------
/** Enough of IndexedDB for autosave.ts: versions and upgrade, transactions that commit once no request is pending
 *  (after a task), get / getKey / put / delete / clear / getAllKeys, structured clones, abort with rollback, and a
 *  byte quota (a put past it fails with QuotaExceededError and aborts its transaction). */
class FakeIDB {
  constructor() { this.dbs = new Map(); this.quota = Infinity; }
  size() {
    let n = 0;
    for (const db of this.dbs.values()) for (const st of db.stores.values()) for (const v of st.values()) n += JSON.stringify(v, (k, x) => (x instanceof Uint8Array ? 'x'.repeat(x.byteLength) : x)).length;
    return n;
  }
  open(name, version) {
    const r = { result: null, error: null, transaction: null };
    setTimeout(() => {
      let db = this.dbs.get(name);
      if (!db) this.dbs.set(name, db = { version: 0, stores: new Map(), conns: new Set() });
      if (version < db.version) { r.error = Object.assign(new Error('VersionError'), { name: 'VersionError' }); r.onerror?.(); return; }
      const conn = this.conn(db);
      r.result = conn;
      const finish = () => { db.conns.add(conn); r.onsuccess?.(); };
      if (version === db.version) { finish(); return; }
      for (const c of db.conns) c.onversionchange?.();
      const oldVersion = db.version;
      const t = this.tx(db, [...db.stores.keys()], 'versionchange', conn);
      r.transaction = t;
      t.oncomplete = () => { db.version = version; r.transaction = null; finish(); };
      r.onupgradeneeded?.({ oldVersion, newVersion: version });
      t.objectStoreNames = null;
    }, 0);
    return r;
  }
  conn(db) {
    const self = this;
    return {
      closed: false, onversionchange: null,
      get objectStoreNames() { return [...db.stores.keys()]; },
      createObjectStore(n) { db.stores.set(n, new Map()); },
      transaction(names, mode) {
        if (this.closed) throw Object.assign(new Error('closed'), { name: 'InvalidStateError' });
        return self.tx(db, [].concat(names), mode, this);
      },
      close() { this.closed = true; db.conns.delete(this); },
    };
  }
  tx(db, names, mode, conn) {
    const fake = this;
    const snap = new Map([...db.stores].map(([k, v]) => [k, new Map(v)]));
    let pending = 0, finished = false;
    const t = {
      error: null, oncomplete: null, onerror: null, onabort: null, db: conn,
      objectStore(n) {
        const st = () => db.stores.get(n);
        if (!st()) throw new Error('no store ' + n);
        const request = (fn) => {
          const r = { result: undefined, error: null };
          pending++;
          setTimeout(() => {
            pending--;
            if (finished) return;
            try { r.result = fn(); r.onsuccess?.({ target: r }); } catch (e) {
              r.error = e; r.onerror?.({ target: r });
              t.error = e; t.onerror?.(); abort();
              return;
            }
            check();
          }, 0);
          return r;
        };
        const write = () => { if (mode === 'readonly') throw Object.assign(new Error('readonly'), { name: 'ReadOnlyError' }); };
        return {
          get: (k) => request(() => structuredClone(st().get(k))),
          getKey: (k) => request(() => (st().has(k) ? k : undefined)),
          getAllKeys: () => request(() => [...st().keys()].sort()),
          put: (v, k) => { write(); return request(() => {
            const c = structuredClone(v), before = st().get(k);
            st().set(k, c);
            if (fake.size() > fake.quota) { if (before === undefined) st().delete(k); else st().set(k, before); throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' }); }
            return k;
          }); },
          delete: (k) => { write(); return request(() => { st().delete(k); }); },
          clear: () => { write(); return request(() => { st().clear(); }); },
        };
      },
      abort() { if (finished) throw Object.assign(new Error('finished'), { name: 'InvalidStateError' }); abort(); },
    };
    const abort = () => {
      if (finished) return;
      finished = true;
      for (const [k, v] of snap) if (names.includes(k) && db.stores.has(k)) db.stores.set(k, v);
      setTimeout(() => t.onabort?.(), 0);
    };
    const check = () => setTimeout(() => { if (!finished && pending === 0) { finished = true; t.oncomplete?.(); } }, 0);
    check();
    return t;
  }
}

// Web Locks: each tab's lock is held until the test "closes" the tab
const held = [];
const locks = {
  request(name, cb) { held.push(name); return Promise.resolve().then(cb); },
  async query() { return { held: held.map((name) => ({ name })) }; },
};
Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
const pagehide = [];
globalThis.window = {
  addEventListener(type, fn) { if (type === 'pagehide') pagehide.push(fn); },
  confirm: () => true,
};
globalThis.document = { addEventListener() {}, visibilityState: 'visible', getElementById: () => null };

const { PDFDocument } = await import('pdf-lib');
async function pdfBytes(text) {
  const d = await PDFDocument.create();
  d.addPage([200, 200]).drawText(text, { x: 20, y: 100, size: 12 });
  return new Uint8Array(await d.save());
}
const BYTES = { one: await pdfBytes('one'), two: await pdfBytes('two'), big: await pdfBytes('x'.repeat(2000)) };

let tabNo = 0;
/** A new tab: its own modules, started like PdfEditor does (startAutosave). `close()` lets its lock go, as a closed tab's does. */
async function openTab() {
  const q = `?tab=${++tabNo}`;
  const A = await import('../packages/pdf-editor/src/autosave.ts' + q);
  const store = await import('../packages/pdf-editor/src/store.ts' + q);
  const pdf = await import('../packages/pdf-editor/src/pdf.ts' + q);
  const notices = [];
  A.setAutosaveNotify((m) => notices.push(m));
  const before = held.length, hi = pagehide.length;
  A.startAutosave();
  await new Promise((r) => setTimeout(r, 0));
  const lock = held[before], flush = pagehide[hi];
  return {
    A, store, pdf, notices,
    close() { held.splice(held.indexOf(lock), 1); },
    /** Open a document of these PDFs (one page each) and change it; the copy is written at once (as on hide). */
    async edit(name, ...keys) {
      const srcs = [];
      for (const k of keys) srcs.push(await pdf.addSource(BYTES[k].slice(), k + '.pdf'));
      store.resetDoc({ pages: srcs.map((src, i) => ({ id: `${name}${i}`, src, index: 0, rot: 0, crop: null })), objs: [], forms: {} }, name);
      store.setUI({ dirty: true });
      flush();
      await A.autosaveIdle();
    },
    async clean() { store.setUI({ dirty: false }); await A.autosaveIdle(); },
    /** wait for the startup look at copies left by closed tabs (it waits up to ~2 s for a live tab's lock) */
    async scanned() { for (let i = 0; i < 40 && !A.getAutosaveStatus().scanned; i++) await new Promise((r) => setTimeout(r, 100)); await A.autosaveIdle(); },
  };
}
const dbOf = (idb) => idb.dbs.get('inkvero-recovery');
const keysOf = (idb, store) => [...(dbOf(idb)?.stores.get(store)?.keys() ?? [])].sort();
const metaTabs = (idb) => keysOf(idb, 'copies').filter((k) => k.startsWith('meta:')).map((k) => dbOf(idb).stores.get('copies').get(k).name).sort();

{
  const idb = globalThis.indexedDB = new FakeIDB();
  const A = await openTab(), B = await openTab();
  await A.edit('alpha.pdf', 'one');
  await B.edit('beta.pdf', 'one', 'two');
  eq(metaTabs(idb), ['alpha.pdf', 'beta.pdf'], 'two tabs: each keeps its own copy');
  eq(keysOf(idb, 'copies').length, 4, 'two tabs: a meta and a doc record each');
  eq(keysOf(idb, 'sources').length, 2, 'two tabs: a PDF both use is stored once');
  ok(A.notices.length === 0 && B.notices.length === 0, 'two tabs: no notices');
  // a tab whose document becomes clean deletes only its own copy; a PDF the other copy uses stays
  await A.clean();
  eq(metaTabs(idb), ['beta.pdf'], 'clean: only that tab\'s copy goes');
  eq(keysOf(idb, 'sources').length, 2, 'clean: the shared PDF stays for the other copy');
  await A.edit('alpha.pdf', 'one');
  // A closes: a third tab offers A's copy only (B is still open)
  A.close();
  const C = await openTab();
  await C.scanned();
  const st = C.A.getAutosaveStatus();
  eq(st.offers.map((o) => o.name), ['alpha.pdf'], 'third tab: only the closed tab\'s copy is offered');
  // discard removes only that copy
  await C.A.discardRecovered();
  eq(metaTabs(idb), ['beta.pdf'], 'discard: only the offered copy goes; the open tab\'s copy is untouched');
  eq(keysOf(idb, 'sources').length, 2, 'discard: PDFs the other copy uses stay');
  eq(C.A.getAutosaveStatus().offers.length, 0, 'discard: nothing more offered');
  // B closes: a fourth tab restores B's copy, which becomes its own
  B.close();
  const D = await openTab();
  await D.scanned();
  eq(D.A.getAutosaveStatus().offers.map((o) => o.name), ['beta.pdf'], 'fourth tab: B\'s copy offered');
  await D.A.restoreRecovered();
  const ds = D.store.getState();
  ok(ds.ui.name === 'beta.pdf' && ds.ui.dirty && ds.doc.pages.length === 2, 'restore: the document is back, unsaved', JSON.stringify([ds.ui.name, ds.ui.dirty, ds.doc.pages.length]));
  eq(D.A.getAutosaveStatus().offers.length, 0, 'restore: no offer left');
  eq(metaTabs(idb), ['beta.pdf'], 'restore: one copy, now the restoring tab\'s');
  const owner = dbOf(idb).stores.get('copies').get(keysOf(idb, 'copies').find((k) => k.startsWith('meta:'))).tab;
  ok(held.includes('inkvero-tab-' + owner), 'restore: the copy belongs to a tab that is open (the restoring one)');
  // C (open) and D (open): a new tab offers nothing
  const E = await openTab();
  await E.scanned();
  eq(E.A.getAutosaveStatus().offers.length, 0, 'copies of open tabs are never offered');
  eq(metaTabs(idb), ['beta.pdf'], '...nor touched');
  for (const t of [C, D, E]) t.close();
}

// the previous layout: one slot (`meta`, `doc`) at database version 1, offered once and restorable
{
  const idb = globalThis.indexedDB = new FakeIDB();
  const key = await contentKey(BYTES.one);
  const st = new Map([['meta', { v: 1, savedAt: Date.now() - 60e3, name: 'old.pdf', tab: 'oldtab' }],
    ['doc', { doc: { pages: [{ id: 'o0', src: 0, index: 0, rot: 0, crop: null }], objs: [], forms: {} }, srcKeys: [key], zoom: 1, cur: 0 }]]);
  idb.dbs.set('inkvero-recovery', { version: 1, conns: new Set(), stores: new Map([['copies', st], ['sources', new Map([[key, { name: 'one.pdf', bytes: BYTES.one.slice() }]])]]) });
  const T = await openTab();
  await T.scanned();
  eq(T.A.getAutosaveStatus().offers.map((o) => o.name), ['old.pdf'], 'old layout: its copy is offered');
  ok(dbOf(idb).version === 2 && !keysOf(idb, 'copies').includes('meta') && keysOf(idb, 'copies').includes('meta:oldtab'), 'old layout: migrated to the per-tab keys', JSON.stringify(keysOf(idb, 'copies')));
  await T.A.restoreRecovered();
  ok(T.store.getState().ui.name === 'old.pdf' && T.store.getState().doc.pages.length === 1, 'old layout: restored');
  const U = await openTab();
  await U.scanned();
  eq(U.A.getAutosaveStatus().offers.length, 0, 'old layout: offered once (the restoring tab owns it; it is still open)');
  // broken old slot: discarded cleanly
  const idb2 = globalThis.indexedDB = new FakeIDB();
  idb2.dbs.set('inkvero-recovery', { version: 1, conns: new Set(), stores: new Map([['copies', new Map([['meta', { v: 1, savedAt: 1, name: 'x', tab: 't' }]])], ['sources', new Map([['k', { name: 'k', bytes: new Uint8Array(3) }]])]]) });
  const V = await openTab();
  await V.scanned();
  ok(V.A.getAutosaveStatus().offers.length === 0 && keysOf(idb2, 'copies').length === 0 && keysOf(idb2, 'sources').length === 0, 'old layout without its document: discarded');
  T.close(); U.close(); V.close();
}

// the cap: copies of 7 closed tabs; 5 newest offered (stepping through them), the 2 oldest deleted
{
  const idb = globalThis.indexedDB = new FakeIDB();
  const tabs = [];
  for (let i = 0; i < 7; i++) { const t = await openTab(); await t.edit(`doc${i}.pdf`, i % 2 ? 'one' : 'two'); tabs.push(t); await new Promise((r) => setTimeout(r, 5)); }
  const live = await openTab();
  await live.edit('live.pdf', 'big');
  for (const t of tabs) t.close();
  const T = await openTab();
  await T.scanned();
  const st = T.A.getAutosaveStatus();
  eq(st.offers.map((o) => o.name), ['doc6.pdf', 'doc5.pdf', 'doc4.pdf', 'doc3.pdf', 'doc2.pdf'], 'cap: the 5 newest copies offered, newest first');
  eq(metaTabs(idb), ['doc2.pdf', 'doc3.pdf', 'doc4.pdf', 'doc5.pdf', 'doc6.pdf', 'live.pdf'], 'cap: the older ones deleted; the open tab\'s copy kept');
  T.A.nextRecovered(); T.A.nextRecovered();
  eq(T.A.getAutosaveStatus().at, 2, '"more": steps to the next copy');
  await T.A.discardRecovered();
  eq(T.A.getAutosaveStatus().offers.map((o) => o.name), ['doc6.pdf', 'doc5.pdf', 'doc3.pdf', 'doc2.pdf'], 'discard: only the shown copy goes');
  eq(T.A.getAutosaveStatus().at, 2, 'discard: the next one is shown');
  ok(!metaTabs(idb).includes('doc4.pdf') && metaTabs(idb).length === 5, 'discard: removed from the database');
  T.close(); live.close();
}

// storage full: the copy is not written, the tab says so once, other copies are untouched
{
  const idb = globalThis.indexedDB = new FakeIDB();
  const A = await openTab(), B = await openTab();
  await A.edit('small.pdf', 'one');
  idb.quota = idb.size() + 500;
  const warn = console.warn;
  console.warn = () => {}; // (the expected "does not fit" warning)
  await B.edit('large.pdf', 'big');
  console.warn = warn;
  eq(metaTabs(idb), ['small.pdf'], 'full: the copy that does not fit is not written; the other stays');
  ok(keysOf(idb, 'sources').length === 1, 'full: no partial PDF left behind');
  eq(B.notices, [B.A.FULL_MESSAGE], 'full: the tab says so');
  ok(/storage is full/.test(B.A.FULL_MESSAGE) && A.notices.length === 0, 'full: only that tab, with the message');
  await B.edit('large2.pdf', 'big', 'two');
  eq(B.notices.length, 1, 'full: said once only');
  ok(!B.A.getAutosaveStatus().unavailable, 'full: not reported as "unavailable"');
  idb.quota = Infinity;
  A.close(); B.close();
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

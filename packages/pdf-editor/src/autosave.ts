// Local recovery copies: while a document has unsaved changes, a copy of it is kept in IndexedDB so that a
// closed or reloaded tab does not lose the work. Everything here fails soft: a broken or full database
// never interrupts editing.
//
// Rules (see also README "Recovery copy"):
//  - one copy PER TAB, keyed by the tab's id (records `meta:<tab>` and `doc:<tab>` in `copies`); a tab writes and
//    deletes only its own. The PDFs they are built from are shared between copies by content key (`sources`) and
//    deleted when no copy refers to them any more (in the same transaction that writes or deletes a copy);
//  - written: ~1 s after the last document change while `ui.dirty`, and at once when the page is hidden;
//  - deleted: when the document becomes clean (opened, created, downloaded); a copy left by a closed tab on Discard;
//  - offered: at startup, the copies whose tab is gone (its Web Lock is no longer held), newest first, one at a
//    time on the banner (Restore / Discard; "N more" steps through them). A copy of a tab that is still open is
//    never offered or touched. At most MAX_ORPHANS copies of closed tabs are kept: older ones go at startup;
//  - when the browser's storage is full a copy is not written, and the tab says so once (notify);
//  - the single copy of the previous layout (keys `meta` and `doc`) becomes the copy of its tab on upgrade.
import { useSyncExternalStore } from 'react';
import { addSource, sources, type Source } from './pdf';
import { getState, resetDoc, setUI, subscribe } from './store';
import type { DocState, Obj } from './types';
import { annotSources, migrateAnnotKeys, remapAnnotKeys } from './annots';

// ---- pure helpers (tested in Node: scripts/test-autosave.mjs) ----------------
/** Stable key for a source's bytes: length plus SHA-256, e.g. `1234-ab12...`. */
export async function contentKey(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  let hex = '';
  for (const b of new Uint8Array(d)) hex += b.toString(16).padStart(2, '0');
  return `${bytes.byteLength}-${hex}`;
}

const FORM_KEY = /^(\d+):([\s\S]*)$/;

/** Indices of the sources a document needs: its pages, its form values and fonts borrowed by text objects. */
export function usedSources(doc: DocState): number[] {
  const used = new Set<number>();
  for (const p of doc.pages) used.add(p.src);
  for (const o of doc.objs) if (o.pf) used.add(o.pf.src);
  for (const k of Object.keys(doc.forms)) { const m = FORM_KEY.exec(k); if (m) used.add(Number(m[1])); }
  for (const s of annotSources(doc.annots)) used.add(s);
  return [...used].sort((a, b) => a - b);
}

/** Rewrite every source index in a document through `map` (old index -> new index; an index that is not in
 *  the map is left as it is). References: PageRec.src, Obj.pf.src, and the `${src}:${name}` keys of `forms`.
 *  Returns a new document; the input is not modified. */
export function remapSources(doc: DocState, map: ReadonlyMap<number, number>): DocState {
  const to = (i: number) => map.get(i) ?? i;
  const forms: DocState['forms'] = {};
  for (const [k, v] of Object.entries(doc.forms)) {
    const m = FORM_KEY.exec(k);
    forms[m ? `${to(Number(m[1]))}:${m[2]}` : k] = v;
  }
  const pages = doc.pages.map((p) => ({ ...p, src: to(p.src) }));
  return {
    ...doc, // fields that carry no source index (e.g. the edited bookmark outline) pass through
    pages,
    objs: doc.objs.map((o): Obj => (o.pf ? { ...o, pf: { ...o.pf, src: to(o.pf.src) } } : o)),
    forms,
    // keyed by page id; keys of the old form `${src}:${index}:${id}` (older copies) become page keys (annots.ts)
    ...(doc.annots && { annots: migrateAnnotKeys(remapAnnotKeys(doc.annots, to), pages) }),
  };
}

/** Renumber the used sources 0..n-1 in order. `used[i]` is the old index of new source i. */
export function compactSources(doc: DocState): { doc: DocState; used: number[] } {
  const used = usedSources(doc);
  return { doc: remapSources(doc, new Map(used.map((old, i) => [old, i]))), used };
}

/** "just now", "3 minutes ago", "2 hours ago", "5 days ago". */
export function relativeTime(then: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? 'a minute ago' : `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? 'an hour ago' : `${h} hours ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'a day ago' : `${d} days ago`;
}

/** At most this many copies left by closed tabs are kept; older ones are deleted at startup. */
export const MAX_ORPHANS = 5;

/** The copies to offer: those of other tabs that are gone, newest first, at most `cap`; `drop`: the older rest. */
export function pickOrphans<M extends { tab: string; savedAt: number }>(metas: readonly M[], self: string, live: ReadonlySet<string>, cap = MAX_ORPHANS): { offer: M[]; drop: M[] } {
  const gone = metas.filter((m) => m.tab !== self && !live.has(m.tab)).sort((a, b) => b.savedAt - a.savedAt);
  return { offer: gone.slice(0, cap), drop: gone.slice(cap) };
}

// ---- IndexedDB ---------------------------------------------------------------
interface Meta { v: 2; savedAt: number; name: string; tab: string; srcKeys: string[] }
interface Copy { doc: DocState; srcKeys: string[]; zoom: number; cur: number }
interface StoredSource { name: string; bytes: Uint8Array; encrypted?: Source['encrypted'] } // `encrypted` absent in older copies

const DB = 'inkvero-recovery';
const metaKey = (t: string) => 'meta:' + t, docKey = (t: string) => 'doc:' + t;
const isMeta = (m: unknown): m is Meta => !!m && (m as Meta).v === 2 && typeof (m as Meta).savedAt === 'number' &&
  typeof (m as Meta).tab === 'string' && Array.isArray((m as Meta).srcKeys);
let dbPromise: Promise<IDBDatabase> | null = null;
const openDb = () => dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
  if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is not available')); return; }
  // version 2: one copy per tab. A tab of the previous version that is still open is told to close the database
  // (versionchange) and cannot open it again, so it never writes the old layout over the new one.
  const r = indexedDB.open(DB, 2);
  r.onupgradeneeded = (ev) => {
    const db = r.result, t = r.transaction!;
    if (ev.oldVersion < 1) { db.createObjectStore('sources'); db.createObjectStore('copies'); return; }
    // version 1: one slot (`meta`, `doc`): it becomes the copy of the tab that wrote it, offered as any other
    const ses = t.objectStore('copies');
    const gm = ses.get('meta'), gd = ses.get('doc');
    gd.onsuccess = () => {
      const m = gm.result as { v?: number; savedAt?: number; name?: string; tab?: string } | undefined, d = gd.result as Copy | undefined;
      ses.delete('meta'); ses.delete('doc');
      if (m?.v === 1 && typeof m.savedAt === 'number' && typeof m.tab === 'string' && Array.isArray(d?.srcKeys)) {
        ses.put({ v: 2, savedAt: m.savedAt, name: String(m.name ?? ''), tab: m.tab, srcKeys: d.srcKeys } satisfies Meta, metaKey(m.tab));
        ses.put(d, docKey(m.tab));
      } else t.objectStore('sources').clear();
    };
  };
  r.onsuccess = () => {
    r.result.onversionchange = () => { r.result.close(); dbPromise = null; };
    resolve(r.result);
  };
  r.onerror = () => reject(r.error ?? new Error('Could not open the recovery database'));
  r.onblocked = () => reject(new Error('Recovery database is blocked'));
}).catch((e) => { dbPromise = null; throw e; });

/** Run `fn` inside one transaction; resolves with its result once the transaction has committed. */
async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => Promise<T>): Promise<T> {
  const db = await openDb();
  const t = db.transaction(stores, mode);
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error ?? new Error('Transaction failed'));
    t.onabort = () => reject(t.error ?? new Error('Transaction aborted'));
  });
  done.catch(() => {}); // reported through the result below
  let out: T;
  try { out = await fn(t); } catch (e) { try { t.abort(); } catch { /* already finished */ } throw e; }
  await done;
  return out;
}
const req = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error ?? new Error('Request failed'));
});

/** Every copy's meta record (inside a transaction on `copies`). */
async function metasIn(t: IDBTransaction): Promise<Meta[]> {
  const ses = t.objectStore('copies'), out: Meta[] = [];
  for (const k of await req(ses.getAllKeys())) {
    if (typeof k !== 'string' || !k.startsWith('meta:')) continue;
    const m = await req<unknown>(ses.get(k));
    if (isMeta(m)) out.push(m);
  }
  return out;
}
/** Delete the sources no copy refers to (inside a read-write transaction on both stores). */
async function collect(t: IDBTransaction) {
  const keep = new Set((await metasIn(t)).flatMap((m) => m.srcKeys)), store = t.objectStore('sources');
  for (const k of await req(store.getAllKeys())) if (!keep.has(String(k))) store.delete(k);
}
/** Delete the copy of tab `id` and the sources only it used. */
const removeCopy = (id: string) => tx(['copies', 'sources'], 'readwrite', async (t) => {
  const ses = t.objectStore('copies');
  await req(ses.delete(metaKey(id)));
  await req(ses.delete(docKey(id)));
  await collect(t);
});

// ---- status shown by Recover.tsx -----------------------------------------------
export interface Offer { tab: string; name: string; savedAt: number }
/** `offers`: copies left by closed tabs, newest first; the banner shows `offers[at]`. `scanned`: the look for them
 *  at startup is done. */
export interface AutosaveStatus { offers: Offer[]; at: number; restoring: boolean; error: string; unavailable: boolean; scanned: boolean }
let status: AutosaveStatus = { offers: [], at: 0, restoring: false, error: '', unavailable: false, scanned: false };
const listeners = new Set<() => void>();
const setStatus = (patch: Partial<AutosaveStatus>) => { status = { ...status, ...patch }; listeners.forEach((l) => l()); };
const currentStatus = () => status;
export const useAutosaveStatus = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, currentStatus, currentStatus);
export const getAutosaveStatus = () => status;
export const dismissUnavailable = () => setStatus({ unavailable: false });
/** Show the next copy on the banner (after the last: the first again). */
export const nextRecovered = () => { if (status.offers.length > 1) setStatus({ at: (status.at + 1) % status.offers.length, error: '' }); };
const dropOffer = (id: string) => {
  const offers = status.offers.filter((o) => o.tab !== id);
  setStatus({ offers, at: Math.min(status.at, Math.max(0, offers.length - 1)) });
};

// ---- state -----------------------------------------------------------------------
const tab = Math.random().toString(36).slice(2) + Date.now().toString(36);
const lockName = (id: string) => 'inkvero-tab-' + id;
let chain: Promise<unknown> = Promise.resolve(); // all database work of this tab, one step at a time
const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
};
/** Resolves when the database work queued so far is done (tests). */
export const autosaveIdle = () => chain.then(() => {});
let haveCopy = false;      // this tab has written a copy that is still in the database
let everSaved = false;
let warned = false;
let fullNoted = false;     // the user was told this tab's copy does not fit
let failUntil = 0;
let lastDoc: DocState | null = null, lastDirty = false;
let written: { doc: DocState; zoom: number; cur: number } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
export const FULL_MESSAGE = 'Unsaved changes in this tab are not being kept for recovery: the browser’s storage is full';
let notifyFn = (message: string) => { void import('./actions').then((m) => m.notify(message)).catch(() => {}); };
/** Replace the notice channel (tests: actions.ts needs the whole app). */
export const setAutosaveNotify = (fn: (message: string) => void) => { notifyFn = fn; };

function failed(e: unknown, quiet = false) {
  if (!warned) { warned = true; console.warn('Inkvero: recovery copy unavailable.', e); }
  if (!everSaved && !quiet) setStatus({ unavailable: true });
}
const isQuota = (e: unknown) => !!e && typeof e === 'object' && ((e as Error).name === 'QuotaExceededError' || /quota/i.test((e as Error).message ?? ''));

/** The tabs (of `ids`) that are still open: their lock is held. Without Web Locks every other tab counts as closed. */
async function liveTabs(ids: string[]): Promise<Set<string>> {
  try {
    if (!navigator.locks?.query) return new Set();
    const held = new Set((await navigator.locks.query()).held?.map((l) => l.name));
    return new Set(ids.filter((id) => held.has(lockName(id))));
  } catch { return new Set(); }
}

const keyCache = new WeakMap<Source, Promise<string>>();
const keyOf = (s: Source) => { let k = keyCache.get(s); if (!k) keyCache.set(s, k = contentKey(s.bytes).then((c) => c + (s.encrypted ? '-' + s.encrypted : ''))); return k; }; // the marker is part of the key: same bytes, different marker, different record
/** A view onto a bigger buffer would be cloned whole; copy it to its own buffer first. */
const exact = (b: Uint8Array) => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b : b.slice());
const stored = (s: Source): StoredSource => ({ name: s.name, bytes: exact(s.bytes), ...(s.encrypted && { encrypted: s.encrypted }) });

/** Write this tab's copy of the current document (if it still needs one) or delete it (if it is clean). */
function save(force = false) {
  return enqueue(async () => {
    const { doc, ui } = getState();
    if (!ui.name) return;
    try {
      if (!ui.dirty) {
        if (haveCopy) { await removeCopy(tab); haveCopy = false; written = null; }
        return;
      }
      if (!force && Date.now() < failUntil) return;
      const cur = Math.max(0, doc.pages.findIndex((p) => p.id === ui.cur));
      if (written && written.doc === doc && written.zoom === ui.zoom && written.cur === cur) return;
      const { doc: packed, used } = compactSources(doc);
      const srcKeys = await Promise.all(used.map((i) => keyOf(sources[i])));
      // the PDFs first, one transaction each (they may be large); a copy of another tab may have them already
      for (let i = 0; i < used.length; i++) {
        await tx(['sources'], 'readwrite', async (t) => {
          const store = t.objectStore('sources');
          if ((await req(store.getKey(srcKeys[i]))) === undefined) await req(store.put(stored(sources[used[i]]), srcKeys[i]));
        });
      }
      const meta: Meta = { v: 2, savedAt: Date.now(), name: ui.name, tab, srcKeys };
      await tx(['copies', 'sources'], 'readwrite', async (t) => {
        // another tab dropping a copy may have collected a PDF written above before this copy referred to it
        const store = t.objectStore('sources');
        for (let i = 0; i < used.length; i++) {
          if ((await req(store.getKey(srcKeys[i]))) === undefined) await req(store.put(stored(sources[used[i]]), srcKeys[i]));
        }
        const ses = t.objectStore('copies');
        await req(ses.put({ doc: packed, srcKeys, zoom: ui.zoom, cur } satisfies Copy, docKey(tab)));
        await req(ses.put(meta, metaKey(tab)));
        await collect(t);
      });
      haveCopy = everSaved = true;
      written = { doc, zoom: ui.zoom, cur };
    } catch (e) {
      failUntil = Date.now() + 30_000;
      if (isQuota(e)) {
        if (!warned) { warned = true; console.warn('Inkvero: recovery copy does not fit.', e); }
        if (!fullNoted) { fullNoted = true; notifyFn(FULL_MESSAGE); }
      } else failed(e);
    }
  });
}

function onChange() {
  const { doc, ui } = getState();
  if (!ui.name) { lastDoc = doc; lastDirty = false; return; }
  const changed = doc !== lastDoc || ui.dirty !== lastDirty;
  lastDoc = doc; lastDirty = ui.dirty;
  if (!changed) return; // zoom, selection, tool...: nothing to save
  clearTimeout(timer);
  if (!ui.dirty) { void save(); return; }
  timer = setTimeout(() => void save(), 1000);
}
function flush() {
  clearTimeout(timer);
  if (getState().ui.dirty) void save(true);
}

/** Look for copies left by tabs that are gone; offer them (newest first) and delete those beyond MAX_ORPHANS. */
async function scan() {
  const others = async () => (await enqueue(() => tx(['copies'], 'readonly', metasIn))).filter((m) => m.tab !== tab);
  let metas = await others();
  // After a reload the old page's lock may take a moment to go away.
  for (let i = 0; i < 3 && (await liveTabs(metas.map((m) => m.tab))).size; i++) {
    await new Promise((r) => setTimeout(r, 600));
    metas = await others();
  }
  const { offer, drop } = pickOrphans(metas, tab, await liveTabs(metas.map((m) => m.tab)));
  for (const m of drop) await enqueue(() => removeCopy(m.tab));
  setStatus({ offers: offer.map(({ tab: id, name, savedAt }) => ({ tab: id, name, savedAt })), at: 0 });
}

let started = false;
/** Call once at startup, before the first render. */
export function startAutosave() {
  if (started) return;
  started = true;
  try {
    navigator.locks?.request(lockName(tab), () => new Promise<void>(() => {})).catch(() => {}); // held until the tab closes
  } catch { /* no Web Locks: every other tab then counts as closed */ }
  subscribe(onChange);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);
  void scan().catch((e) => failed(e, true)).finally(() => setStatus({ scanned: true }));
}

// ---- restore and discard -----------------------------------------------------------
/** Delete the copy shown on the banner (only that one). */
export async function discardRecovered() {
  const o = status.offers[status.at];
  if (!o || status.restoring) return;
  dropOffer(o.tab);
  setStatus({ error: '' });
  await enqueue(async () => { try { await removeCopy(o.tab); } catch (e) { failed(e, true); } });
}

/** Load the copy shown on the banner. The registry is append-only, so the recovered sources are appended and every
 *  source index in the document is shifted to where they landed (identity when the registry was empty). The copy
 *  then becomes this tab's own (its records move to this tab's key, replacing any copy this tab had). */
export async function restoreRecovered() {
  const offer = status.offers[status.at];
  if (!offer || status.restoring || getState().ui.busy) return;
  const cur = getState();
  if (cur.ui.name && cur.ui.dirty && !window.confirm('Restore the recovered document? Unsaved changes to the current document will be lost.')) return;
  setStatus({ restoring: true, error: '' });
  setUI({ busy: 'Restoring…' });
  try {
    const data = await enqueue(() => tx(['copies', 'sources'], 'readonly', async (t) => {
      const ses = await req<Copy | undefined>(t.objectStore('copies').get(docKey(offer.tab)));
      if (!ses) return null;
      const srcs: StoredSource[] = [];
      for (const k of ses.srcKeys) {
        const s = await req<StoredSource | undefined>(t.objectStore('sources').get(k));
        if (!s) throw new Error('The recovery copy is incomplete.');
        srcs.push(s);
      }
      return { ses, srcs };
    }));
    if (!data) {
      // another tab restored or discarded it meanwhile
      dropOffer(offer.tab);
      setStatus({ restoring: false, error: '' });
      setUI({ busy: '' });
      return;
    }
    const map = new Map<number, number>();
    for (let i = 0; i < data.srcs.length; i++) {
      const s = data.srcs[i];
      const index = await addSource(new Uint8Array(s.bytes), s.name, undefined, s.encrypted === 'password' || s.encrypted === 'restrictions' ? s.encrypted : undefined);
      keyCache.set(sources[index], Promise.resolve(data.ses.srcKeys[i]));
      map.set(i, index);
    }
    const doc = remapSources(data.ses.doc, map);
    resetDoc(doc, offer.name);
    const page = doc.pages[Math.min(data.ses.cur, doc.pages.length - 1)];
    setUI({ dirty: true, zoom: data.ses.zoom, cur: page?.id ?? null });
    // the copy becomes this tab's: moved in one step, so it is never without an owner or lost in between
    await enqueue(() => tx(['copies', 'sources'], 'readwrite', async (t) => {
      const ses = t.objectStore('copies');
      const m = await req<unknown>(ses.get(metaKey(offer.tab))), d = await req<Copy | undefined>(ses.get(docKey(offer.tab)));
      if (!isMeta(m) || !d) return;
      await req(ses.put({ ...m, tab }, metaKey(tab)));
      await req(ses.put(d, docKey(tab)));
      await req(ses.delete(metaKey(offer.tab)));
      await req(ses.delete(docKey(offer.tab)));
      await collect(t);
    })).catch((e) => failed(e, true));
    lastDoc = null; written = null; haveCopy = true; // this tab's copy is now that one: refreshed or cleared from here on
    dropOffer(offer.tab);
    setStatus({ restoring: false });
    onChange();
    setTimeout(() => { if (page) document.getElementById('page-' + page.id)?.scrollIntoView({ block: 'start' }); }, 50);
  } catch (e) {
    console.warn('Inkvero: restore failed.', e);
    setStatus({ restoring: false, error: 'Could not restore the recovered document. The copy is kept; you can try again or discard it.' });
  } finally {
    setUI({ busy: '' });
  }
}

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { scrollToPage } from '../actions';
import {
  useOutline, pagesKey, materialise, editOutline, setOutlineOpen, pathOf, nodeAt,
  addNode, renameNode, removeNode, indentNode, outdentNode, moveNode, moveNodeTo, retargetNode,
  type DropPos, type ShownNode, type OutlineTree,
} from '../outline';
import { getState, uid, useStore } from '../store';
import type { OutlineNode } from '../types';
import { Comments } from './Comments';
import { Icon, type IconName } from '@inkvero/core/Icon';
import { Thumbs } from './Thumbs';

type View = 'pages' | 'marks' | 'comments';

/** The sidebar below the tools: a switch between page thumbnails, bookmarks and comments. The choice lives here only. */
export function SidePanel() {
  const [view, setView] = useState<View>('pages');
  const tree = useOutline();
  const none = tree.count === 0;
  return (
    <>
      <div className="ui-side-switch trio" role="tablist" aria-label="Sidebar view">
        <button role="tab" aria-selected={view === 'pages'} onClick={() => setView('pages')} title="Page thumbnails">
          <Icon name="pages" size={15} /><span>Pages</span>
        </button>
        <button
          role="tab" aria-selected={view === 'marks'} className={none ? 'dim' : undefined} onClick={() => setView('marks')}
          title={none ? 'This document has no bookmarks' : `${tree.count} ${tree.count === 1 ? 'bookmark' : 'bookmarks'}`}
        >
          <Icon name="bookmarks" size={15} /><span>Bookmarks</span>{!none && <small>{tree.count}</small>}
        </button>
        <button role="tab" aria-selected={view === 'comments'} onClick={() => setView('comments')} title="Comments and mark-up">
          <Icon name="note" size={15} /><span>Comments</span>
        </button>
      </div>
      {/* Thumbnails stay mounted while hidden, so switching back does not repaint them or lose the scroll position. */}
      <div className="ui-side-pane" hidden={view !== 'pages'}><Thumbs /></div>
      {view === 'marks' && <Outline tree={tree} />}
      {view === 'comments' && <Comments />}
    </>
  );
}

interface Row { node: ShownNode; level: number; parent: string | null }
type Entry = { heading: string } | Row;
/** Where a dragged bookmark would go, and the row (and level) that shows the insertion line or the highlight. */
interface Drop { target: string; pos: DropPos; row: string; mark: DropPos; level: number }
const DRAG_PX = 4;        // pointer travel before a press becomes a drag
const EDGE_PX = 24;       // this near the top or bottom of the list, a drag scrolls it

const flatten = (nodes: ShownNode[], out: ShownNode[] = []) => {
  for (const n of nodes) { out.push(n); flatten(n.children, out); }
  return out;
};

function Btn({ icon, label, on }: { icon: IconName; label: string; on: (() => unknown) | null }) {
  return (
    <button type="button" title={label} aria-label={label} disabled={!on} onClick={on ? () => { on(); } : undefined}>
      <Icon name={icon} size={15} />
    </button>
  );
}

function Outline({ tree }: { tree: OutlineTree }) {
  const key = useStore((s) => pagesKey(s.doc.pages));
  const cur = useStore((s) => s.ui.cur);
  /** Open/closed choices made by the user while the outline is derived; anything not in here follows the file
   *  (`open`), else closed. Once edited, the open state is part of the outline itself. */
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [focus, setFocus] = useState<string | null>(null);
  /** The bookmark whose title is being edited (its input holds the text). */
  const [renamingKey, setRenaming] = useState<string | null>(null);
  // The notice belongs to the document it was raised for: opening another one must not show it.
  const docName = useStore((st) => st.ui.name);
  const [noteFor, setNoteFor] = useState<{ doc: string; text: string } | null>(null);
  const note = noteFor && noteFor.doc === docName ? noteFor.text : '';
  const setNote = (text: string) => setNoteFor(text ? { doc: getState().ui.name, text } : null);
  /** The bookmark last clicked: it is the highlighted one while its page stays current. */
  const [picked, setPicked] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  /** The press that may become (or is) a drag; `y`, `x`: where the pointer is now. */
  const drag = useRef<{ id: string; pointer: number; sx: number; sy: number; x: number; y: number; on: boolean; off: boolean } | null>(null);
  /** Set by a drag, so the click that may follow it does not navigate. */
  const dragged = useRef(false);
  const list = useRef<HTMLUListElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const isOpen = (n: ShownNode) => (tree.edited ? n.open : toggled[n.key] ?? n.open);

  /** The bookmark for the current page: of those at or before it, the one that is furthest on (first of equals). */
  const furthest = useMemo(() => {
    const pos = new Map(key ? key.split(' ').map((e, i) => [e.split('.')[0], i] as const) : []);
    const at = cur ? pos.get(cur) : undefined;
    if (at === undefined) return null;
    let best: string | null = null, bestAt = -1;
    for (const s of tree.sections) {
      for (const n of flatten(s.nodes)) {
        const p = n.page ? pos.get(n.page) : undefined;
        if (p !== undefined && p <= at && p > bestAt) { best = n.key; bestAt = p; }
      }
    }
    return best;
  }, [tree, key, cur]);
  // A clicked bookmark wins over that (several may point at one page) until another page becomes current.
  const pickedNode = picked ? tree.sections.flatMap((s) => flatten(s.nodes)).find((n) => n.key === picked) : undefined;
  if (picked && pickedNode?.page !== cur) setPicked(null);
  const here = pickedNode && pickedNode.page === cur ? pickedNode.key : furthest;

  // Visible entries: headings and the rows whose ancestors are all open.
  const entries = useMemo(() => {
    const out: Entry[] = [];
    const walk = (nodes: ShownNode[], level: number, parent: string | null) => {
      for (const node of nodes) {
        out.push({ node, level, parent });
        if (node.children.length && (tree.edited ? node.open : toggled[node.key] ?? node.open)) walk(node.children, level + 1, node.key);
      }
    };
    for (const s of tree.sections) {
      if (tree.headings) out.push({ heading: s.name });
      walk(s.nodes, 0, null);
    }
    return out;
  }, [tree, toggled]);
  const rows = entries.filter((e): e is Row => 'node' in e);
  const tabbable = rows.find((r) => r.node.key === focus) ?? rows.find((r) => r.node.key === here) ?? rows[0];
  /** The bookmark the toolbar acts on: the focused row, when it is still shown. */
  const sel = rows.find((r) => r.node.key === focus) ?? null;
  /** The tree as it would be edited (the edited outline itself, or what the first edit would materialise). */
  const editable = useMemo(() => (tree.edited ? getState().doc.outline ?? [] : materialise(tree).nodes), [tree]);
  const selPath = sel ? pathOf(editable, sel.node.key) : null;
  const siblings = selPath ? (selPath.length > 1 ? nodeAt(editable, selPath.slice(0, -1)).children : editable) : [];
  const at = selPath ? selPath[selPath.length - 1] : -1;

  useEffect(() => {
    list.current?.querySelector('.cur')?.scrollIntoView({ block: 'nearest' });
  }, [here]);
  // a bookmark that went away (undo, delete) is not being renamed any more
  const renaming = renamingKey && rows.some((r) => r.node.key === renamingKey) ? renamingKey : null;

  const go = (n: ShownNode) => { if (n.page) { setPicked(n.key); scrollToPage(n.page); } }; // sets the current page
  const toggle = (n: ShownNode, open = !isOpen(n)) => {
    if (tree.edited) setOutlineOpen(n.key, open);
    else setToggled((t) => ({ ...t, [n.key]: open }));
  };
  const moveTo = (k: string) => {
    setFocus(k);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(k)}"]`)?.focus());
  };
  /** One edit = one undo step; the first edit materialises the derived tree (with the open state as shown). */
  const edit = (fn: (nodes: OutlineNode[]) => OutlineNode[]) => {
    const lost = editOutline(() => materialise(tree, isOpen), fn);
    if (lost > 0) {
      setNote(`${lost} ${lost === 1 ? 'bookmark that opened a web address or ran an action now only shows its title' : 'bookmarks that opened a web address or ran an action now only show their title'}.`);
    }
    return lost >= 0;
  };
  const curPage = () => {
    const { doc, ui } = getState();
    const i = doc.pages.findIndex((p) => p.id === ui.cur);
    return i < 0 ? null : { id: doc.pages[i].id, num: i + 1 };
  };

  const add = () => {
    const p = curPage();
    if (!p) return;
    const node: OutlineNode = { id: uid(), title: `Page ${p.num}`, page: p.id, children: [] };
    if (edit((ns) => addNode(ns, sel?.node.key ?? null, node))) { setFocus(node.id); setRenaming(node.id); }
  };
  const startRename = (n: ShownNode) => { setFocus(n.key); setRenaming(n.key); };
  /** Leave the title input: commit its text unless Esc marked it cancelled. Runs once per input (on blur, which
   *  Enter and Esc cause by moving the focus back to the row). */
  const endRename = (k: string, input: HTMLInputElement) => {
    if (input.dataset.done) return;
    input.dataset.done = '1';
    setRenaming(null);
    if (!input.dataset.cancel) edit((ns) => renameNode(ns, k, input.value));
  };
  const remove = (r: Row) => {
    // focus goes to the next row that is not inside it, else the one before
    const i = rows.indexOf(r);
    const next = rows.slice(i + 1).find((x) => x.level <= r.level) ?? rows[i - 1] ?? null;
    if (edit((ns) => removeNode(ns, r.node.key))) {
      if (next) moveTo(next.node.key);
      else { setFocus(null); requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()); }
    }
  };
  const retarget = (r: Row) => { const p = curPage(); if (p && edit((ns) => retargetNode(ns, r.node.key, p.id))) moveTo(r.node.key); };
  const indent = (r: Row) => edit((ns) => indentNode(ns, r.node.key)) && (moveTo(r.node.key), true);
  const outdent = (r: Row) => edit((ns) => outdentNode(ns, r.node.key)) && (moveTo(r.node.key), true);
  const shift = (r: Row, d: number) => edit((ns) => moveNode(ns, r.node.key, d)) && (moveTo(r.node.key), true);

  // ---- drag to reorder (pointer events; the list takes the capture once the press has become a drag)
  /** What a drop at (x,y) would do: the top and bottom quarter of a row put the bookmark before or after it, the
   *  middle makes it its last child; below the last row it goes to the end of the top level. Null: nowhere. */
  const dropAt = (id: string, x: number, y: number): Drop | null => {
    const ul = list.current;
    if (!ul) return null;
    const box = ul.getBoundingClientRect();
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    let d: Drop | null = null;
    const li = document.elementFromPoint(x, y)?.closest<HTMLElement>('li[data-key]');
    const row = li && ul.contains(li) ? rows.find((r) => r.node.key === li.dataset.key) : undefined;
    if (li && row) {
      const r = li.getBoundingClientRect(), t = (y - r.top) / r.height;
      const mark: DropPos = t < 0.25 ? 'before' : t > 0.75 ? 'after' : 'into';
      const k = row.node.key, kids = row.node.children;
      // "after" an open parent is drawn between it and its first child, so that is where it goes
      d = mark === 'after' && kids.length && isOpen(row.node)
        ? { target: kids[0].key, pos: 'before', row: k, mark, level: row.level + 1 }
        : { target: k, pos: mark, row: k, mark, level: row.level };
    } else {
      const last = ul.lastElementChild?.getBoundingClientRect(), end = editable[editable.length - 1];
      if (last && end && y > last.bottom) d = { target: end.id, pos: 'after', row: rows[rows.length - 1].node.key, mark: 'after', level: 0 };
    }
    return d && moveNodeTo(editable, id, d.target, d.pos) !== editable ? d : null; // only where it would move
  };
  const showDrop = (d: Drop | null) =>
    setDrop((p) => (p?.target === d?.target && p?.pos === d?.pos && p?.row === d?.row && p?.mark === d?.mark ? p : d));
  const endDrag = () => { drag.current = null; setDragId(null); setDrop(null); };
  const onPointerDown = (e: ReactPointerEvent<HTMLUListElement>) => {
    dragged.current = false;
    const el = e.target as HTMLElement;
    const id = el.closest<HTMLElement>('li[data-key]')?.dataset.key;
    // touch drags scroll the list
    if (!id || renaming || e.button !== 0 || e.pointerType === 'touch' || el.closest('.twisty, input')) return;
    drag.current = { id, pointer: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, on: false, off: false };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLUListElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId || d.off) return;
    if (!(e.buttons & 1)) { endDrag(); return; } // released somewhere that did not tell us
    d.x = e.clientX; d.y = e.clientY;
    if (!d.on) {
      if (Math.hypot(d.x - d.sx, d.y - d.sy) <= DRAG_PX) return;
      d.on = dragged.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragId(d.id);
    }
    showDrop(dropAt(d.id, d.x, d.y));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLUListElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const to = d.on && !d.off ? dropAt(d.id, e.clientX, e.clientY) : null;
    endDrag();
    if (to && edit((ns) => moveNodeTo(ns, d.id, to.target, to.pos))) moveTo(d.id); // one undo step
  };
  // While dragging: Esc cancels (the press stays captured until the button is released), and the list scrolls when
  // the pointer is near its edge. `latest` keeps the timer on the current render's rows.
  const latest = useRef({ dropAt, showDrop });
  useEffect(() => { latest.current = { dropAt, showDrop }; });
  useEffect(() => {
    if (!dragId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current) return;
      e.preventDefault(); e.stopPropagation();
      drag.current.off = true;
      setDragId(null); setDrop(null);
    };
    const timer = window.setInterval(() => {
      const d = drag.current, ul = list.current;
      if (!d?.on || d.off || !ul) return;
      const r = ul.getBoundingClientRect();
      const by = d.y < r.top + EDGE_PX ? -8 : d.y > r.bottom - EDGE_PX ? 8 : 0;
      if (!by || d.x < r.left || d.x > r.right) return;
      ul.scrollTop += by;
      latest.current.showDrop(latest.current.dropAt(d.id, d.x, d.y));
    }, 40);
    window.addEventListener('keydown', onKey, true);
    return () => { clearInterval(timer); window.removeEventListener('keydown', onKey, true); };
  }, [dragId]);

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (renaming) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-key]');
    const i = rows.findIndex((r) => r.node.key === el?.dataset.key);
    if (i < 0 || e.ctrlKey || e.metaKey) return;
    const row = rows[i], { node, parent } = row;
    const kids = node.children.length > 0;
    let handled = true;
    if (e.altKey) {
      if (e.key === 'ArrowUp') shift(row, -1);
      else if (e.key === 'ArrowDown') shift(row, 1);
      else handled = false;
    } else if (e.key === 'Tab') handled = e.shiftKey ? outdent(row) : indent(row); // cannot move: Tab leaves the tree
    else if (e.key === 'ArrowDown') moveTo(rows[Math.min(rows.length - 1, i + 1)].node.key);
    else if (e.key === 'ArrowUp') moveTo(rows[Math.max(0, i - 1)].node.key);
    else if (e.key === 'Home') moveTo(rows[0].node.key);
    else if (e.key === 'End') moveTo(rows[rows.length - 1].node.key);
    else if (e.key === 'ArrowRight') { if (kids && !isOpen(node)) toggle(node, true); else if (kids) moveTo(rows[i + 1].node.key); }
    else if (e.key === 'ArrowLeft') { if (kids && isOpen(node)) toggle(node, false); else if (parent) moveTo(parent); }
    else if (e.key === 'Enter' || e.key === ' ') { if (node.page) go(node); else if (kids) toggle(node); }
    else if (e.key === 'F2') startRename(node);
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(row);
    else handled = false;
    if (handled) e.preventDefault();
  };

  const toolbar = (
    <div className="ui-outline-bar" ref={bar} role="toolbar" aria-label="Edit bookmarks">
      <Btn icon="bookmarkAdd" label="Add a bookmark for the current page" on={cur ? add : null} />
      <Btn icon="rename" label="Rename (F2, or double-click)" on={sel ? () => startRename(sel.node) : null} />
      <Btn icon="target" label="Set to the current page" on={sel && cur && sel.node.page !== cur ? () => retarget(sel) : null} />
      <Btn icon="outdent" label="Outdent (Shift+Tab)" on={sel && selPath && selPath.length > 1 ? () => outdent(sel) : null} />
      <Btn icon="indent" label="Indent (Tab)" on={sel && at > 0 ? () => indent(sel) : null} />
      <Btn icon="moveUp" label="Move up (Alt+Up)" on={sel && at > 0 ? () => shift(sel, -1) : null} />
      <Btn icon="moveDown" label="Move down (Alt+Down)" on={sel && at >= 0 && at < siblings.length - 1 ? () => shift(sel, 1) : null} />
      <Btn icon="trash" label={sel?.node.children.length ? 'Delete, with the bookmarks under it (Delete)' : 'Delete (Delete)'} on={sel ? () => remove(sel) : null} />
    </div>
  );
  const noteBar = note && (
    <p className="ui-outline-note" role="status">
      <span>{note}</span>
      <button type="button" title="Dismiss" aria-label="Dismiss" onClick={() => setNote('')}><Icon name="close" size={12} /></button>
    </p>
  );

  if (!tree.count) {
    return (
      <>
        {toolbar}{noteBar}
        <p className="ui-outline-empty">
          This document has no bookmarks.{cur ? ' Add one for the current page with the first button above.' : ''}
        </p>
      </>
    );
  }

  return (
    <>
      {toolbar}{noteBar}
      <ul
        className={dragId ? 'ui-outline dragging' : 'ui-outline'} ref={list} role="tree" aria-label="Bookmarks" onKeyDown={onKeyDown}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={endDrag}
        onLostPointerCapture={(e) => { if (e.target === e.currentTarget && drag.current?.on) endDrag(); }}
      >
        {entries.map((e) => {
          if ('heading' in e) return <li key={'h' + e.heading + entries.indexOf(e)} role="presentation" className="ui-outline-head" title={e.heading}>{e.heading}</li>;
          const { node, level } = e;
          const kids = node.children.length > 0, open = kids && isOpen(node);
          const off = !node.page;
          const editing = renaming === node.key;
          const why = node.gone ? '\nThis page has been deleted' : node.link ? `\n${node.url ? `Opens ${node.url}` : 'Opens a file or runs an action'} (kept in the downloaded file)` : off ? '\nNo page to go to' : '';
          return (
            <li
              key={node.key} role="treeitem" data-key={node.key} aria-level={level + 1}
              aria-expanded={kids ? open : undefined} aria-current={node.key === here ? 'location' : undefined}
              aria-selected={node.key === sel?.node.key} aria-disabled={off || undefined} tabIndex={node === tabbable?.node ? 0 : -1}
              className={['ui-outline-item', node.key === here ? 'cur' : '', off ? 'off' : '', node.key === sel?.node.key ? 'sel' : '', node.bold ? 'bold' : '', node.italic ? 'italic' : '',
                node.key === dragId ? 'dragged' : '', drop?.row === node.key ? 'drop-' + drop.mark : ''].join(' ')}
              style={{ paddingLeft: 4 + level * 14, ...(drop?.row === node.key ? { ['--drop-x' as string]: `${4 + drop.level * 14}px` } : null) }}
              title={`${node.title}${why}`}
              onClick={() => { if (editing || dragged.current) return; setFocus(node.key); if (node.page) go(node); else if (kids) toggle(node); }}
              onDoubleClick={(ev) => { if (!editing && !(ev.target as HTMLElement).closest('.twisty')) startRename(node); }}
            >
              <span
                className={kids ? 'twisty' : 'twisty none'} aria-hidden
                onClick={(ev) => { if (kids) { ev.stopPropagation(); setFocus(node.key); toggle(node); } }}
                onDoubleClick={(ev) => ev.stopPropagation()}
              >{kids && <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />}</span>
              {editing ? (
                <input
                  className="ui-outline-rename" aria-label="Bookmark title" defaultValue={node.title} autoFocus
                  onFocus={(ev) => ev.currentTarget.select()}
                  onMouseDown={(ev) => ev.stopPropagation()}
                  onBlur={(ev) => endRename(node.key, ev.currentTarget)}
                  onClick={(ev) => ev.stopPropagation()}
                  onKeyDown={(ev) => {
                    ev.stopPropagation();
                    if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
                    ev.preventDefault();
                    if (ev.key === 'Escape') ev.currentTarget.dataset.cancel = '1';
                    endRename(node.key, ev.currentTarget);
                    moveTo(node.key);
                  }}
                />
              ) : <span className="label">{node.title}</span>}
              {node.link && !editing && <Icon name="link" size={12} />}
            </li>
          );
        })}
      </ul>
    </>
  );
}

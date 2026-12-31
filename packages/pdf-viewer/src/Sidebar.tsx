import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import { Icon, type IconName } from '@inkvero/core/Icon';
import type { SidebarView } from './api';
import type { ResolvedLabels } from './labels';
import { loadBookmarks, pageComments, type Bookmark, type Comment, type PDFDocumentProxy } from './doc';
import { Thumb } from './Page';

export interface SidebarProps {
  pdf: PDFDocumentProxy;
  sizes: { w: number; h: number }[];
  current: number;
  view: SidebarView;
  onView: (v: SidebarView) => void;
  /** Go to a page (0-based), optionally to a position on it (scale-1 display space) and flash a box there. */
  onGo: (page: number, top?: number | null, flash?: Comment['box']) => void;
  /** The sidebar or its pane is being removed while it holds the focus (the same function on every render). */
  onFocusLost: () => void;
  labels: ResolvedLabels;
}

// Says when the part is removed while the focus is inside it (the cleanup runs before it leaves the page; the ref
// is read then, as the part's element can change while it is shown). `lost` must not change.
function useFocusLost(el: RefObject<HTMLElement | null>, lost: () => void) {
  useLayoutEffect(() => () => { if (el.current?.contains(document.activeElement)) lost(); }, [el, lost]);
}

const VIEWS: [SidebarView, 'pages' | 'bookmarks' | 'comments', IconName][] = [
  ['thumbnails', 'pages', 'pages'],
  ['bookmarks', 'bookmarks', 'bookmarks'],
  ['comments', 'comments', 'note'],
];

export function Sidebar({ pdf, sizes, current, view, onView, onGo, onFocusLost, labels }: SidebarProps): JSX.Element {
  const aside = useRef<HTMLElement>(null);
  useFocusLost(aside, onFocusLost);
  return (
    <aside className="ui-sidebar" aria-label={labels.sidebarRegion} ref={aside}>
      <div className="ui-side-switch trio" role="tablist" aria-label={labels.sidebarViews}>
        {VIEWS.map(([v, label, icon]) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => onView(v)}>
            <Icon name={icon} size={16} /><span>{labels[label]}</span>
          </button>
        ))}
      </div>
      {view === 'thumbnails' && <Thumbnails pdf={pdf} sizes={sizes} current={current} onGo={onGo} onFocusLost={onFocusLost} labels={labels} />}
      {view === 'bookmarks' && <Bookmarks pdf={pdf} current={current} onGo={onGo} onFocusLost={onFocusLost} labels={labels} />}
      {view === 'comments' && <Comments pdf={pdf} onGo={onGo} onFocusLost={onFocusLost} labels={labels} />}
    </aside>
  );
}

function Thumbnails({ pdf, sizes, current, onGo, onFocusLost, labels }: Pick<SidebarProps, 'pdf' | 'sizes' | 'current' | 'onGo' | 'onFocusLost' | 'labels'>) {
  const list = useRef<HTMLUListElement>(null);
  useFocusLost(list, onFocusLost);
  // keep the current page's thumbnail in view, as scrollIntoView({ block: 'nearest' }) would, but scrolling the list
  // alone (never the page around the viewer)
  useEffect(() => {
    const ul = list.current, li = ul?.querySelector(`[data-index="${current}"]`);
    if (!ul || !li) return;
    const r = li.getBoundingClientRect(), top = r.top - ul.getBoundingClientRect().top - ul.clientTop;
    if (top < 0) ul.scrollTop += top;
    else if (top + r.height > ul.clientHeight) ul.scrollTop += top + r.height - ul.clientHeight;
  }, [current]);
  return (
    <ul className="ui-thumbs" ref={list} aria-label={labels.pages}>
      {sizes.map((s, i) => (
        <li key={i} className={'ui-thumb' + (i === current ? ' active' : '')} data-index={i}>
          <div
            className="ui-thumb-body" role="button" tabIndex={0} aria-label={labels.thumbnail(i + 1)} aria-current={i === current ? 'page' : undefined}
            onClick={() => onGo(i)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onGo(i); } }}
          >
            <Thumb pdf={pdf} index={i} w={s.w} h={s.h} width={120} />
            <span>{labels.thumbnailNumber(i + 1)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Bookmarks({ pdf, current, onGo, onFocusLost, labels }: Pick<SidebarProps, 'pdf' | 'current' | 'onGo' | 'onFocusLost' | 'labels'>) {
  const pane = useRef<HTMLElement>(null);
  useFocusLost(pane, onFocusLost);
  const [items, setItems] = useState<Bookmark[] | null>(null);
  const [open, setOpen] = useState<Set<Bookmark>>(new Set());
  useEffect(() => {
    let dead = false;
    loadBookmarks(pdf).then((b) => { if (!dead) setItems(b); }, () => { if (!dead) setItems([]); });
    return () => { dead = true; };
  }, [pdf]);
  if (!items) return <p className="ui-outline-empty" ref={pane as RefObject<HTMLParagraphElement>}>{labels.readingBookmarks}</p>;
  if (!items.length) return <p className="ui-outline-empty" ref={pane as RefObject<HTMLParagraphElement>}>{labels.noBookmarks}</p>;
  const toggle = (b: Bookmark) => setOpen((s) => { const n = new Set(s); if (n.has(b)) n.delete(b); else n.add(b); return n; });
  const rows: JSX.Element[] = [];
  const walk = (list: Bookmark[], level: number) => {
    for (const b of list) {
      const kids = b.items.length > 0, expanded = open.has(b);
      rows.push(
        <li
          key={rows.length} role="treeitem" aria-level={level + 1} aria-expanded={kids ? expanded : undefined} tabIndex={0}
          className={['ui-outline-item', b.page === current ? 'cur' : '', b.page === null && !b.url ? 'off' : '', b.bold ? 'bold' : '', b.italic ? 'italic' : ''].join(' ')}
          style={{ paddingLeft: 4 + level * 14 }}
          title={b.title}
          onClick={() => {
            if (b.page !== null) onGo(b.page, b.top);
            else if (b.url) window.open(b.url, '_blank', 'noopener,noreferrer');
            else if (kids) toggle(b);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget as HTMLElement).click(); }
            else if (e.key === 'ArrowRight' && kids && !expanded) { e.preventDefault(); toggle(b); }
            else if (e.key === 'ArrowLeft' && kids && expanded) { e.preventDefault(); toggle(b); }
          }}
        >
          <span className={kids ? 'twisty' : 'twisty none'} aria-hidden onClick={(e) => { e.stopPropagation(); toggle(b); }}>
            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
          </span>
          <span className="label">{b.title}</span>
        </li>,
      );
      if (kids && expanded) walk(b.items, level + 1);
    }
  };
  walk(items, 0);
  return <ul className="ui-outline" role="tree" aria-label={labels.bookmarks} ref={pane as RefObject<HTMLUListElement>}>{rows}</ul>;
}

function Comments({ pdf, onGo, onFocusLost, labels }: Pick<SidebarProps, 'pdf' | 'onGo' | 'onFocusLost' | 'labels'>) {
  const pane = useRef<HTMLElement>(null);
  useFocusLost(pane, onFocusLost);
  const [all, setAll] = useState<Comment[] | null>(null);
  const [query, setQuery] = useState('');
  useEffect(() => {
    let dead = false;
    (async () => {
      const out: Comment[] = [];
      for (let i = 1; i <= pdf.numPages && !dead; i++) out.push(...await pageComments(await pdf.getPage(i)).catch(() => []));
      if (!dead) setAll(out);
    })();
    return () => { dead = true; };
  }, [pdf]);
  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!all || !q) return all;
    const hit = (c: Comment): boolean => [c.text, c.author, labels[c.label]].some((s) => s.toLocaleLowerCase().includes(q)) || c.replies.some(hit);
    return all.filter(hit);
  }, [all, query, labels]);
  if (!all) return <p className="ui-comments-empty" ref={pane as RefObject<HTMLParagraphElement>}>{labels.readingComments}</p>;
  const rows: JSX.Element[] = [];
  let page = -1;
  const add = (c: Comment, depth: number) => {
    const kind = labels[c.label];
    const date = c.time === null ? '' : labels.commentDate(c.time);
    rows.push(
      <li
        key={c.id + ':' + depth + ':' + rows.length} className={'ui-comment' + (depth ? ' reply' : '')} tabIndex={0}
        style={depth ? { marginLeft: 8 + depth * 14 } : undefined}
        onClick={() => onGo(c.page, c.box.y, c.box)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onGo(c.page, c.box.y, c.box); } }}
      >
        <span className="chip" aria-hidden style={c.color ? { borderColor: c.color, background: `color-mix(in srgb, ${c.color} 24%, #fff)` } : undefined} />
        <span className="main">
          <span className="head"><b>{c.author || kind}</b><small>{[c.author ? kind : '', date].filter(Boolean).join(' · ')}</small></span>
          <span className={'text' + (c.text ? '' : ' marked')}>{c.text || kind}</span>
        </span>
      </li>,
    );
    for (const r of c.replies) add(r, depth + 1);
  };
  for (const c of shown ?? []) {
    if (c.page !== page) { page = c.page; rows.push(<li key={'h' + page} role="presentation" className="ui-comments-head">{labels.commentsPage(page + 1)}</li>); }
    add(c, 0);
  }
  return (
    <div className="ui-side-pane ui-comments" ref={pane as RefObject<HTMLDivElement>}>
      <div className="ui-comments-bar">
        <input type="search" placeholder={labels.searchComments} aria-label={labels.searchComments} value={query} onChange={(e) => setQuery(e.target.value)} />
        <p>{all.length ? labels.commentCount(all.length) : null}</p>
      </div>
      {rows.length
        ? <ul className="ui-comments-list" aria-label={labels.comments}>{rows}</ul>
        : <p className="ui-comments-empty">{all.length ? labels.noCommentMatches : labels.noComments}</p>}
    </div>
  );
}

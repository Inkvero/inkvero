import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  addReply, annotFrame, annotKindName, annotText, canEditText, canReply, convertAnnot, convertKind, deleteAnnot, isDeleted,
  pageAnnots, pageNumIn, parseKey, saveAuthor, savedAuthor, setAnnotText,
} from '../annots';
import type { SrcAnnot } from '../annots';
import { useStore } from '../store';
import type { PageRec } from '../types';
import { Icon } from '@inkvero/core/Icon';
import { portalTarget } from '../host';

/** What a text popover is for: its title, the text it starts with, and what to do with the result. */
export interface TextAsk {
  title: string;
  initial: string;
  /** a reply: the author name is asked the first time (per browser) */
  reply?: boolean;
  /** the committed text (only when it was changed, or for a reply when not empty) */
  done: (text: string) => void;
}

/** A small multi-line editor beside `anchor`: Enter (or leaving it) commits, Shift+Enter is a new line, Esc
 *  cancels. Rendered into the body, so a scrolling toolbar or list does not clip it. */
export function TextPopover({ ask, anchor, close }: { ask: TextAsk; anchor: HTMLElement | null; close: (refocus: boolean) => void }) {
  const [text, setText] = useState(ask.initial);
  const [author, setAuthor] = useState(() => (ask.reply && savedAuthor() === null ? 'Me' : null));
  const box = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const finished = useRef(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 8, top: 8 });
  useLayoutEffect(() => {
    const r = anchor?.getBoundingClientRect(), w = box.current?.offsetWidth ?? 300, h = box.current?.offsetHeight ?? 120;
    if (!r) return;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left));
    const top = r.bottom + 4 + h > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4;
    setPos({ left, top });
  }, [anchor]);
  useEffect(() => { area.current?.focus(); area.current?.select(); }, []);
  const finish = (commit: boolean, refocus = true) => {
    if (finished.current) return;
    finished.current = true;
    if (commit) {
      if (author !== null) saveAuthor(author);
      if (ask.reply ? text.trim() : text !== ask.initial) ask.done(text);
    }
    close(refocus);
  };
  return createPortal(
    <div
      ref={box} className="ui-annot-pop" role="dialog" aria-label={ask.title} style={pos}
      // (a portal: React events would bubble to the list row or toolbar it was opened from)
      onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
        else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); finish(true); }
      }}
      onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node | null)) finish(true, false); }}
    >
      <b>{ask.title}</b>
      {author !== null && (
        <label>Your name <input className="ui-input" value={author} maxLength={80} onChange={(e) => setAuthor(e.target.value)} /></label>
      )}
      <textarea ref={area} className="ui-input" rows={3} value={text} aria-label={ask.title} onChange={(e) => setText(e.target.value)} />
      <small>Enter saves · Shift+Enter new line · Esc cancels</small>
    </div>,
    portalTarget(),
  );
}

/** A button that opens a text popover. */
export function AskButton({ ask, className, title, children, disabled }: { ask: TextAsk; className?: string; title?: string; children: React.ReactNode; disabled?: boolean }) {
  const [open, setOpen] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <button type="button" className={className} title={title} disabled={disabled} aria-expanded={!!open}
        onClick={(e) => { e.stopPropagation(); setOpen(e.currentTarget); }}>{children}</button>
      {open && <TextPopover ask={ask} anchor={open} close={(back) => { if (back) open.focus({ preventScroll: true }); setOpen(null); }} />}
    </>
  );
}

/** The annotation a key names, placed on page `rec` (null while loading, or when it is not there). */
function useAnnot(rec: PageRec | undefined, key: string | null): SrcAnnot | null {
  const [a, setA] = useState<SrcAnnot | null>(null);
  useEffect(() => {
    if (!rec || !key) return; // (the stale value is not shown: see below)
    let dead = false;
    pageAnnots(rec).then((l) => { if (!dead) setA(l.find((x) => x.key === key) ?? null); }, () => { if (!dead) setA(null); });
    return () => { dead = true; };
  }, [rec, key]);
  return rec && a && a.key === key ? a : null;
}

/** The page a selected annotation is shown on (its key names it). */
function pageOf(key: string | null, pages: readonly PageRec[]): PageRec | undefined {
  const p = key ? parseKey(key) : null;
  return p ? pages.find((r) => r.id === p.page) : undefined;
}

/** Selection frame of the selected source annotation, on page `rec` (PageView). */
export function AnnotFrame({ rec }: { rec: PageRec }) {
  const key = useStore((s) => s.ui.annot);
  const mine = !!key && parseKey(key)?.page === rec.id;
  const deleted = useStore((s) => !!key && !!s.doc.annots?.[key]?.deleted);
  const a = useAnnot(mine ? rec : undefined, mine ? key : null);
  if (!a || deleted) return null;
  // on a deskewed page pdf.js draws it turned with the content: so is the frame
  const { box: b, rot } = annotFrame(a, rec);
  return <div className="sel-box thin annot-sel" style={{ left: b.x, top: b.y, width: b.w, height: b.h, transform: rot ? `rotate(${rot}deg)` : undefined }} />;
}

/** Properties bar for a selected source annotation: its kind, comment and author, Delete and Make editable. */
export function AnnotBar({ annotKey }: { annotKey: string }) {
  const pages = useStore((s) => s.doc.pages);
  const marks = useStore((s) => s.doc.annots);
  const rec = pageOf(annotKey, pages);
  const a = useAnnot(rec, annotKey);
  const [busy, setBusy] = useState(false);
  if (!rec) return null;
  const kind = a && convertKind(a, (i) => pageNumIn(pages, rec.src, i));
  const gone = a ? isDeleted(marks, a) : false;
  const text = a && annotText(marks, a).trim();
  const editable = !!a && !gone && canEditText(a);
  const replies = (a && marks?.[a.key]?.replies?.length) || 0;
  const convert = async () => {
    if (!a || busy) return;
    setBusy(true);
    try { await convertAnnot(rec, a.key); } catch (e) { console.error('converting the annotation failed', e); } finally { setBusy(false); }
  };
  return (
    <div className="ui-props" role="toolbar" aria-label="Annotation">
      <strong>{a ? annotKindName(a.subtype) : 'Annotation'}</strong>
      <span className="ui-muted">in the document</span>
      {a && editable ? (
        <AskButton className="ui-btn ui-annot-text" title={text ? `${text}\n\nClick to edit the comment` : 'Add a comment'}
          ask={{ title: 'Comment', initial: annotText(marks, a), done: (t) => setAnnotText(a.key, t, a.contents) }}>
          <Icon name="rename" size={14} />
          <span style={{ maxWidth: '36ch', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text ? `“${text}”` : 'Add comment'}</span>
        </AskButton>
      ) : text ? (
        <span className="ui-annot-text" style={{ maxWidth: '36ch', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          title={a?.subtype === 'FreeText' ? `${text}\n\nIts text is what it shows: use Make editable to change it` : text}>“{text}”</span>
      ) : null}
      {a?.author && <span className="ui-muted">— {a.author}</span>}
      {replies > 0 && <span className="ui-muted">{replies === 1 ? '1 reply' : `${replies} replies`}</span>}
      <div className="ui-props-actions">
        {a && canReply(a) && (
          <AskButton className="ui-btn" disabled={gone} title="Answer this comment (listed in the Comments panel)"
            ask={{ title: 'Reply', initial: '', reply: true, done: (t) => { addReply(a.key, t); } }}>Reply</AskButton>
        )}
        {kind && (
          <button className="ui-btn" disabled={busy || gone} title="Turn it into an object you can move, restyle and edit"
            onClick={() => void convert()}>Make editable</button>
        )}
        <button className="ui-btn danger" title="Delete it from the document (Del)" disabled={gone}
          onClick={() => deleteAnnot(annotKey)}><Icon name="trash" /> Delete</button>
      </div>
    </div>
  );
}

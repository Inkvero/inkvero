import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { drawsSomething, rangeError, rangePages, sameSetting, setDecorPart, TOKENS } from '../decor';
import { applyDecor, closeDecor, draftOf, pickWatermarkImage, removeDecor, setDecorDraft } from '../decorActions';
import { FONT_NAMES } from '../fonts';
import { formatPageRanges } from '../ranges';
import { useStore } from '../store';
import type { FontName, HeaderFooter, Watermark } from '../types';
import { Icon } from '@inkvero/core/Icon';

/** The "Header & footer" and "Watermark" panels. The draft lives in `ui.decorEdit`, which the pages show as it is
 *  edited; nothing is shown while neither panel is open. */
export function Decor() {
  const which = useStore((s) => s.ui.decorEdit?.which);
  const has = useStore((s) => s.doc.pages.length > 0);
  // an undo or redo under an open panel starts its draft again from the document's setting
  const applied = useStore((s) => (s.ui.decorEdit ? s.doc.decor?.[s.ui.decorEdit.which] : undefined));
  const seen = useRef({ which, applied });
  useEffect(() => {
    const was = seen.current;
    seen.current = { which, applied };
    if (which && was.which === which && was.applied !== applied) setDecorDraft(draftOf(which));
  }, [which, applied]);
  if (!which || !has) return null;
  return which === 'hf' ? <HeaderFooterPanel /> : <WatermarkPanel />;
}

const NAMES: Record<string, string> = { '{page}': 'Page', '{pages}': 'Pages', '{date}': 'Date', '{file}': 'File' };
const TIPS: Record<string, string> = {
  '{page}': 'This page’s number', '{pages}': 'The last page number', '{date}': 'Today’s date (YYYY-MM-DD)', '{file}': 'The document’s name',
};
const COLUMNS = ['left', 'centre', 'right'];

function HeaderFooterPanel() {
  const draft = useStore((s) => (s.ui.decorEdit?.which === 'hf' ? s.ui.decorEdit.draft : null));
  const exists = useStore((s) => !!s.doc.decor?.hf);
  const count = useStore((s) => s.doc.pages.length);
  const boxes = useRef<(HTMLInputElement | null)[]>([]); // top left, centre, right, then bottom
  const last = useRef<number | null>(null);              // the box a token goes into
  const caret = useRef<[number, number] | null>(null);   // box and position to put the cursor back to
  useEffect(() => { boxes.current[4]?.focus(); }, []);
  useLayoutEffect(() => {
    const c = caret.current;
    if (!c) return;
    caret.current = null;
    boxes.current[c[0]]?.focus();
    boxes.current[c[0]]?.setSelectionRange(c[1], c[1]);
  }, [draft]);
  if (!draft) return null;

  const set = (patch: Partial<HeaderFooter>) => setDecorDraft({ which: 'hf', draft: { ...draft, ...patch } });
  const texts = [...draft.top, ...draft.bottom];
  const setText = (i: number, v: string) => {
    const row = i < 3 ? 'top' : 'bottom';
    const next: [string, string, string] = [...draft[row]];
    next[i % 3] = v;
    set({ [row]: next });
  };
  const insert = (token: string) => {
    const i = last.current ?? 4;
    const el = boxes.current[i], v = texts[i];
    // a box that never had the cursor gets the token at its end
    const a = last.current === null ? v.length : el?.selectionStart ?? v.length;
    const b = last.current === null ? v.length : el?.selectionEnd ?? v.length;
    last.current = i;
    caret.current = [i, a + token.length];
    setText(i, v.slice(0, a) + token + v.slice(b));
  };

  const bad = rangeError(draft.range, count);
  const pages = bad ? [] : rangePages(draft.range, count);
  const shown = draft.skipFirst ? pages.slice(1) : pages;
  const status = bad ?? (!drawsSomething(draft)
    ? exists ? 'All boxes are empty: Apply removes the header and footer.' : 'Type text into any of the six boxes, or use a preset.'
    : !shown.length ? 'The only page of the range is skipped: nothing is shown.'
      : `On ${describe(shown, count)}, numbered ${draft.start + pages.length - shown.length} to ${draft.start + pages.length - 1}.`);

  return (
    <Frame title="Header & footer" which="hf" bad={bad !== null} status={status}>
      <div className="ui-decor-row" role="group" aria-label="Insert into the text box last used">
        <span className="ui-muted">Insert</span>
        {TOKENS.map((t) => (
          <button key={t} className="ui-btn outline" title={`${TIPS[t]}: ${t}`} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(t)}>{NAMES[t]}</button>
        ))}
      </div>
      <div className="ui-decor-slots">
        {(['Header', 'Footer'] as const).map((label, row) => [
          <span key={label} className="ui-muted">{label}</span>,
          ...COLUMNS.map((col, c) => {
            const i = row * 3 + c;
            return (
              <input
                key={label + col} ref={(el) => { boxes.current[i] = el; }} className="ui-input" type="text" autoComplete="off"
                aria-label={`${label} ${col}`} placeholder={col[0].toUpperCase() + col.slice(1)}
                value={texts[i]} onFocus={() => { last.current = i; }} onChange={(e) => setText(i, e.target.value)}
              />
            );
          }),
        ])}
      </div>
      <div className="ui-decor-row">
        <span className="ui-muted">Presets</span>
        <button className="ui-btn outline" title="Bottom centre: {page}" onClick={() => set({ bottom: [draft.bottom[0], '{page}', draft.bottom[2]] })}>Page numbers</button>
        <button className="ui-btn outline" title="Bottom centre: Page {page} of {pages}" onClick={() => set({ bottom: [draft.bottom[0], 'Page {page} of {pages}', draft.bottom[2]] })}>Page X of Y</button>
      </div>
      <Style font={draft.font} size={draft.size} color={draft.color} bold={draft.bold} italic={draft.italic} onChange={set} />
      <div className="ui-decor-row">
        <Num label="Margin" title="Distance from the page edge, in points" value={draft.margin} min={0} max={500} onChange={(margin) => set({ margin })} />
        <Num label="Start at" title="The number of the first page in the range" value={draft.start} min={0} max={1000000} whole onChange={(start) => set({ start })} />
      </div>
      <Range value={draft.range} count={count} bad={bad !== null} onChange={(range) => set({ range })} />
      <div className="ui-decor-row">
        <Check label="Skip the first page" title="A title page: the first page of the range shows no header or footer, but is counted" value={draft.skipFirst} onChange={(skipFirst) => set({ skipFirst })} />
        <Check label="Different on even pages (mirrored)" title="For double-sided printing: on even pages the left and right texts change places" value={draft.mirror} onChange={(mirror) => set({ mirror })} />
      </div>
    </Frame>
  );
}

function WatermarkPanel() {
  const draft = useStore((s) => (s.ui.decorEdit?.which === 'wm' ? s.ui.decorEdit.draft : null));
  const exists = useStore((s) => !!s.doc.decor?.wm);
  const count = useStore((s) => s.doc.pages.length);
  const input = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState(''); // why the picked file could not be used
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  if (!draft) return null;
  const set = (patch: Partial<Watermark>) => { setProblem(''); setDecorDraft({ which: 'wm', draft: { ...draft, ...patch } }); };
  const pick = (f: File | undefined) => {
    if (!f) return;
    setProblem('');
    pickWatermarkImage(f).catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
  };
  const image = draft.image;
  const bad = rangeError(draft.range, count);
  const status = bad ?? (problem || (!drawsSomething(draft)
    ? exists ? 'No text: Apply removes the watermark.' : 'Type the text of the watermark, or use a picture.'
    : `On ${describe(rangePages(draft.range, count), count)}, across the middle of the page.${
      draft.behind ? ' A page’s own background (scans, many exports) hides it in the saved file.' : ''}`));
  const percent = Math.round(draft.opacity * 100);

  return (
    <Frame title="Watermark" which="wm" bad={bad !== null || problem !== ''} status={status} blocked={bad !== null}>
      <div className="ui-decor-row">
        {image && <img className="ui-decor-picture" src={image.src} alt={`Watermark picture, ${image.w} × ${image.h} pixels`} />}
        <button className="ui-btn outline" title="A PNG or JPEG picture instead of text" onClick={() => file.current?.click()}>{image ? 'Change picture…' : 'Use a picture…'}</button>
        {image && <button className="ui-btn outline" onClick={() => set({ image: undefined })}>Use text</button>}
        <input
          ref={file} type="file" accept="image/png,image/jpeg" hidden aria-label="Watermark picture file"
          onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }}
        />
      </div>
      {image ? (
        <label className="ui-decor-row" title="Width of the picture, as a share of the page width">
          <span className="ui-muted">Size</span>
          <input type="range" min={5} max={100} step={5} value={image.width} onChange={(e) => set({ image: { ...image, width: Number(e.target.value) } })} />
          <output>{image.width}%</output>
        </label>
      ) : (
        <>
          <label className="ui-labelled grow">
            <span>Text</span>
            <input ref={input} className="ui-input" type="text" autoComplete="off" value={draft.text} onChange={(e) => set({ text: e.target.value })} />
          </label>
          <Style font={draft.font} size={draft.size} color={draft.color} bold={draft.bold} italic={draft.italic} onChange={set} />
        </>
      )}
      <label className="ui-decor-row">
        <span className="ui-muted">Opacity</span>
        <input type="range" min={5} max={100} step={5} value={percent} onChange={(e) => set({ opacity: Number(e.target.value) / 100 })} />
        <output>{percent}%</output>
      </label>
      <div className="ui-decor-row">
        <Num label="Angle" title="Degrees, counter-clockwise: 45 rises to the right, 0 is level" value={draft.angle} min={-180} max={180} onChange={(angle) => set({ angle })} />
        <span className="ui-muted">degrees counter-clockwise</span>
      </div>
      <label className="ui-labelled">
        <span>Layer</span>
        <select className="ui-input" value={draft.behind ? 'behind' : 'front'} onChange={(e) => set({ behind: e.target.value === 'behind' })}>
          <option value="front">In front of the page content</option>
          <option value="behind">Behind the page content</option>
        </select>
      </label>
      <Range value={draft.range} count={count} bad={bad !== null} onChange={(range) => set({ range })} />
    </Frame>
  );
}

function describe(pages: number[], count: number) {
  if (pages.length === count) return count === 1 ? 'the page' : `all ${count} pages`;
  return `${pages.length === 1 ? 'page' : 'pages'} ${formatPageRanges(pages).replace(/,/g, ', ')}`;
}

/** `bad`: the status line reports a problem. `blocked`: that problem keeps Apply from working (default: `bad`). */
function Frame({ title, which, bad, blocked = bad, status, children }: {
  title: string; which: 'hf' | 'wm'; bad: boolean; blocked?: boolean; status: string; children: ReactNode;
}) {
  const busy = useStore((s) => s.ui.busy !== '');
  const exists = useStore((s) => !!s.doc.decor?.[which]);
  // Apply is offered when the document would change (a draft without text removes an existing setting)
  const changes = useStore((s) => {
    const e = s.ui.decorEdit;
    return !!e && !sameSetting(setDecorPart(s.doc.decor, e.which, e.draft)?.[e.which], s.doc.decor?.[e.which]);
  });
  const can = !blocked && changes && !busy;
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDecor(); }
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement && e.target.type === 'text') {
      e.preventDefault(); if (can) applyDecor();
    }
  };
  return (
    <div className="ui-decor" role="dialog" aria-label={title} onKeyDown={keys}>
      <header>
        <span>{title}</span>
        <button className="ui-btn icon small" title="Close (Esc)" aria-label="Close" onClick={closeDecor}><Icon name="close" size={14} /></button>
      </header>
      {children}
      <p role="status" className={bad ? 'bad' : undefined}>{status}</p>
      <div className="ui-decor-actions">
        <button className="ui-btn primary" disabled={!can} onClick={applyDecor}>Apply</button>
        <button className="ui-btn outline" onClick={closeDecor}>Cancel</button>
        {exists && <button className="ui-btn outline danger" disabled={busy} onClick={removeDecor}>Remove</button>}
      </div>
    </div>
  );
}

function Style({ font, size, color, bold = false, italic = false, onChange }: {
  font: FontName; size: number; color: string; bold?: boolean; italic?: boolean;
  onChange: (patch: { font?: FontName; size?: number; color?: string; bold?: boolean; italic?: boolean }) => void;
}) {
  return (
    <div className="ui-decor-row">
      <label className="ui-labelled">
        <span>Font</span>
        <select className="ui-input" value={font} onChange={(e) => onChange({ font: e.target.value as FontName })}>
          {FONT_NAMES.map((f) => <option key={f}>{f}</option>)}
        </select>
      </label>
      <Num label="Size" title="Font size in points" value={size} min={4} max={500} onChange={(v) => onChange({ size: v })} />
      <label className="ui-labelled">
        <span>Colour</span>
        <input className="ui-color" type="color" value={color} onChange={(e) => onChange({ color: e.target.value })} />
      </label>
      <div className="ui-segment">
        <button className="ui-btn icon" title="Bold" aria-label="Bold" aria-pressed={bold} onClick={() => onChange({ bold: !bold })}><Icon name="bold" /></button>
        <button className="ui-btn icon" title="Italic" aria-label="Italic" aria-pressed={italic} onClick={() => onChange({ italic: !italic })}><Icon name="italic" /></button>
      </div>
    </div>
  );
}

function Check({ label, title, value = false, onChange }: { label: string; title: string; value?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="ui-decor-check" title={title}>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** Number input that applies only in-range values while typing and restores the real value on blur. */
function Num({ label, title, value, min, max, whole, onChange }: {
  label: string; title: string; value: number; min: number; max: number; whole?: boolean; onChange: (v: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <label className="ui-labelled" title={title}>
      <span>{label}</span>
      <input
        className="ui-input ui-number" type="number" min={min} max={max} step={1} value={typed ?? String(value)}
        onChange={(e) => {
          setTyped(e.target.value);
          const n = e.target.valueAsNumber;
          if (n >= min && n <= max && (!whole || Number.isInteger(n))) onChange(n);
        }}
        onBlur={() => setTyped(null)}
      />
    </label>
  );
}

function Range({ value, count, bad, onChange }: { value: string; count: number; bad: boolean; onChange: (v: string) => void }) {
  return (
    <label className="ui-labelled grow">
      <span>Pages</span>
      <input
        className="ui-input" type="text" autoComplete="off" spellCheck={false} aria-invalid={bad}
        placeholder={`All ${count} (or e.g. ${count > 2 ? '2-' : '1'})`}
        value={value} onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

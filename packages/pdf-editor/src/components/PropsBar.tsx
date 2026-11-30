import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { baseStyle, type Align } from '../geom';
import {
  alignSelection, byPage, commonStyle, deleteObj, deleteObjs, distributeSelection, duplicateObj, duplicateObjs, hasStyle, minStroke,
  reorderObj, reorderObjs, setToolDefaults, styleObj, styleObjs,
} from '../ops';
import { checkpoint, getState, selection, setDoc, updateObj, useStore } from '../store';
import type { FieldKind, FontName, Glyph, Obj, ObjType, Tool } from '../types';
import { FONT_NAMES, isStandard, isWinAnsi, knownFace } from '../fonts';
import { TEXT_LINE } from '../types';
import { Icon, type IconName } from '@inkvero/core/Icon';
import { MOD } from './labels';
import { AnnotBar } from './AnnotUI';
import { RedactApply } from './Redact';
import { CalcControl } from './CalcControl';
import { setTouchPrefs } from '../touch';
import { useCoarse, useTouchPrefs } from '../touchUI';

const NAMES: Record<ObjType, string> = {
  text: 'Text', image: 'Image', link: 'Link', field: 'Form field', freehand: 'Freehand', whiteout: 'Whiteout',
  line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Ellipse', check: 'Check mark', note: 'Sticky note',
  highlight: 'Highlight', underline: 'Underline', strike: 'Strikeout', redact: 'Redaction mark', caret: 'Insert here',
};
const KINDS: [FieldKind, string][] = [
  ['text', 'Text'], ['multiline', 'Multiline text'], ['checkbox', 'Checkbox'],
  ['radio', 'Radio button'], ['dropdown', 'Dropdown'], ['list', 'List box'],
];
const GLYPH_NAMES: [Glyph, string][] = [['check', 'Check'], ['cross', 'Cross'], ['dot', 'Dot'], ['caret', 'Caret']];

export function PropsBar() {
  const obj = useStore((s) => s.doc.objs.find((o) => o.id === s.ui.sel));
  const tool = useStore((s) => s.ui.tool);
  const defaults = useStore((s) => s.ui.defaults);
  const many = useStore((s) => s.ui.sels.length);
  const annot = useStore((s) => s.ui.annot); // a selected source annotation (annots.ts)
  const message = useHintMessage(tool);

  if (many > 1) return <GroupBar count={many} />;
  if (annot && !obj) return <AnnotBar key={annot} annotKey={annot} />;
  if (obj) {
    return (
      <div className="ui-props" role="toolbar" aria-label="Object properties">
        <strong>{NAMES[obj.type]}</strong>
        <Controls key={obj.id} value={obj} id={obj.id} change={(patch) => styleObj(obj.id, patch)} />
        {obj.type === 'redact' && <RedactApply />}
        <div className="ui-props-actions">
          <SeveralToggle />
          <button className="ui-btn icon" title={`Duplicate (${MOD}D)`} aria-label="Duplicate" onClick={() => duplicateObj(obj.id)}><Icon name="duplicate" /></button>
          <button className="ui-btn icon" title="Bring to front" aria-label="Bring to front" onClick={() => reorderObj(obj.id, 'front')}><Icon name="front" /></button>
          <button className="ui-btn icon" title="Send to back" aria-label="Send to back" onClick={() => reorderObj(obj.id, 'back')}><Icon name="back" /></button>
          <button className="ui-btn icon danger" title="Delete (Del)" aria-label="Delete" onClick={() => deleteObj(obj.id)}><Icon name="trash" /></button>
        </div>
      </div>
    );
  }
  if (tool !== 'select' && tool !== 'crop' && tool !== 'deskew' && tool !== 'image' && tool !== 'edittext') {
    return (
      <div className="ui-props" role="toolbar" aria-label="Tool settings">
        <strong>{NAMES[tool]}</strong>
        <Controls key={tool} value={{ ...baseStyle(tool), ...defaults[tool] }} change={(patch) => setToolDefaults(tool, patch)} />
        {tool === 'redact' && <RedactApply />}
      </div>
    );
  }
  return (
    <div className="ui-props">
      {message
        ? <span className="ui-props-message" role="status"><Icon name="alert" size={15} />{message}</span>
        : <span className="ui-muted">{hint(tool)}</span>}
      <div className="ui-props-actions"><SeveralToggle /><ParagraphToggle /></div>
    </div>
  );
}

/** A short message for the hint line, sent by the page (`inkvero:hint` window event, detail = text): shown for a
 *  few seconds, or until the tool changes. */
function useHintMessage(tool: Tool): string {
  const [msg, setMsg] = useState<{ text: string; tool: Tool } | null>(null);
  useEffect(() => {
    let timer = 0;
    const on = (e: Event) => {
      const text = String((e as CustomEvent).detail ?? '');
      clearTimeout(timer);
      setMsg(text ? { text, tool: getTool() } : null);
      timer = window.setTimeout(() => setMsg(null), 5000);
    };
    window.addEventListener('inkvero:hint', on);
    return () => { clearTimeout(timer); window.removeEventListener('inkvero:hint', on); };
  }, []);
  return msg && msg.tool === tool ? msg.text : '';
}
const getTool = () => getState().ui.tool;

/** Touch screens (any coarse pointer), Select tool: the touch way of Shift-click and Shift-drag (touch.ts `several`). */
function SeveralToggle() {
  const coarse = useCoarse();
  const { several } = useTouchPrefs();
  const tool = useStore((s) => s.ui.tool);
  if (!coarse || (tool !== 'select' && tool !== 'image')) return null;
  return (
    <button className="ui-btn toggle" aria-pressed={several} onClick={() => setTouchPrefs({ several: !several })}
      title="Select several: a tap adds an object to the selection or takes it out, a drag on the page selects what it covers">
      <Icon name="several" /><span>Select several</span>
    </button>
  );
}

/** Touch screens, Edit text tool: the touch way of Alt-click (the whole paragraph, touch.ts `paragraph`). */
function ParagraphToggle() {
  const coarse = useCoarse();
  const { paragraph } = useTouchPrefs();
  const tool = useStore((s) => s.ui.tool);
  if (!coarse || tool !== 'edittext') return null;
  return (
    <button className="ui-btn toggle" aria-pressed={paragraph} onClick={() => setTouchPrefs({ paragraph: !paragraph })}
      title="Take the whole paragraph (as Alt-click does)">Whole paragraph</button>
  );
}

const ALIGN: [Align, string, IconName][] = [
  ['left', 'Align left', 'alignLeft'], ['center', 'Align centres horizontally', 'alignCenter'], ['right', 'Align right', 'alignRight'],
  ['top', 'Align top', 'alignTop'], ['middle', 'Align middles vertically', 'alignMiddle'], ['bottom', 'Align bottom', 'alignBottom'],
];

/** Several objects selected (possibly on several pages): the style controls that some member has (a change applies
 *  to every member that has the property, one undo step, not remembered as a tool default), alignment
 *  (distribution within one page only), order, duplicate, delete. A control whose members disagree shows a neutral "mixed" state. */
function GroupBar({ count }: { count: number }) {
  const ids = () => selection();
  const all = useStore((s) => s.doc.objs);
  const sels = useStore((s) => s.ui.sels);
  const objs = useMemo(() => { const set = new Set(sels); return all.filter((o) => set.has(o.id)); }, [all, sels]);
  const pages = byPage(objs).size;
  const has = (k: Parameters<typeof hasStyle>[1]) => objs.some((o) => hasStyle(o.type, k));
  const allText = objs.length > 0 && objs.every((o) => o.type === 'text');
  const change = (patch: Parameters<typeof styleObjs>[1]) => styleObjs(ids(), patch);
  const color = commonStyle(objs, 'color'), fill = commonStyle(objs, 'fill'), stroke = commonStyle(objs, 'stroke');
  const font = commonStyle(objs, 'font'), size = commonStyle(objs, 'size');
  const bold = objs.every((o) => o.bold), italic = objs.every((o) => o.italic);
  const noFillable = objs.filter((o) => o.type === 'rect' || o.type === 'ellipse');
  const strokeMin = Math.min(...objs.filter((o) => hasStyle(o.type, 'stroke')).map((o) => minStroke(o.type)));
  const across = pages > 1 ? `The selection spans ${pages} pages: distributing and resizing work within one page` : '';
  return (
    <div className="ui-props" role="toolbar" aria-label="Selected objects">
      <strong title={across || undefined}>{count} objects{pages > 1 ? ` · ${pages} pages` : ''}</strong>
      {allText && (
        <>
          <Labelled label="Font">
            <select className="ui-input" value={font ?? ''} onChange={(e) => e.target.value && change({ font: e.target.value as FontName })}>
              {font === undefined && <option value="" disabled>Mixed</option>}
              {FONT_NAMES.map((f) => <option key={f}>{f}</option>)}
            </select>
          </Labelled>
          <MixedNumber label="Size" value={size} min={4} max={200} step={1} onChange={(v) => change({ size: v })} />
          <div className="ui-segment">
            <button className="ui-btn icon" title={bold ? 'Bold (all)' : 'Bold'} aria-label="Bold" aria-pressed={bold} onClick={() => change({ bold: !bold })}><Icon name="bold" /></button>
            <button className="ui-btn icon" title={italic ? 'Italic (all)' : 'Italic'} aria-label="Italic" aria-pressed={italic} onClick={() => change({ italic: !italic })}><Icon name="italic" /></button>
          </div>
        </>
      )}
      {has('color') && <MixedColor label="Colour" value={color} onChange={(v) => change({ color: v })} />}
      {has('stroke') && <MixedNumber label="Width" value={stroke} min={strokeMin} max={50} step={0.5} onChange={(v) => change({ stroke: v })} />}
      {has('fill') && (
        <>
          <MixedColor label="Fill" value={fill === '' ? '#ffffff' : fill} empty={fill === ''} onChange={(v) => change({ fill: v })} />
          {noFillable.length > 0 && (
            <button className="ui-btn toggle" title="Toggle the fill of the rectangles and ellipses" aria-pressed={noFillable.every((o) => !o.fill)}
              onClick={() => change({ fill: noFillable.every((o) => !o.fill) ? '#ffffff' : '' })}>No fill</button>
          )}
        </>
      )}
      <div className="ui-segment" role="group" aria-label="Align">
        {ALIGN.map(([how, label, icon]) => (
          <button key={how} className="ui-btn icon" title={pages > 1 ? `${label} (same position on each page)` : label} aria-label={label} onClick={() => alignSelection(how)}><Icon name={icon} /></button>
        ))}
      </div>
      <div className="ui-segment" role="group" aria-label="Distribute">
        <button className="ui-btn icon" title={across || 'Distribute horizontally (equal gaps)'} aria-label="Distribute horizontally" disabled={count < 3 || pages > 1}
          onClick={() => distributeSelection('x')}><Icon name="distributeH" /></button>
        <button className="ui-btn icon" title={across || 'Distribute vertically (equal gaps)'} aria-label="Distribute vertically" disabled={count < 3 || pages > 1}
          onClick={() => distributeSelection('y')}><Icon name="distributeV" /></button>
      </div>
      <div className="ui-props-actions">
        <SeveralToggle />
        <button className="ui-btn icon" title={`Duplicate (${MOD}D)`} aria-label="Duplicate" onClick={() => duplicateObjs(ids())}><Icon name="duplicate" /></button>
        <button className="ui-btn icon" title="Bring to front" aria-label="Bring to front" onClick={() => reorderObjs(ids(), 'front')}><Icon name="front" /></button>
        <button className="ui-btn icon" title="Send to back" aria-label="Send to back" onClick={() => reorderObjs(ids(), 'back')}><Icon name="back" /></button>
        <button className="ui-btn icon danger" title="Delete (Del)" aria-label="Delete" onClick={() => deleteObjs(ids())}><Icon name="trash" /></button>
      </div>
    </div>
  );
}

/** Colour input for the group bar: `undefined` = the members differ (striped swatch until a colour is picked). */
function MixedColor({ label, value, empty, onChange }: { label: string; value: string | undefined; empty?: boolean; onChange: (v: string) => void }) {
  return (
    <Labelled label={label}>
      <input className={'ui-color' + (value === undefined ? ' mixed' : empty ? ' empty' : '')} type="color"
        title={value === undefined ? `${label}: mixed` : `${label} colour`} value={value ?? '#888888'} onChange={(e) => onChange(e.target.value)} />
    </Labelled>
  );
}
/** Number input for the group bar: `undefined` = the members differ (empty, "mixed" placeholder). */
function MixedNumber({ label, value, min, max, step, onChange }: {
  label: string; value: number | undefined; min: number; max: number; step: number; onChange: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Labelled label={label}>
      <input
        className={'ui-input ui-number' + (value === undefined ? ' mixed' : '')} type="number" min={min} max={max} step={step}
        placeholder={value === undefined ? 'mixed' : undefined}
        value={draft ?? (value === undefined ? '' : String(+value.toFixed(2)))}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = e.target.valueAsNumber;
          if (n >= min && n <= max) onChange(n);
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={doneOnEnter}
      />
    </Labelled>
  );
}

const hint = (tool: Tool) =>
  tool === 'edittext' ? "Click a line of the document's text to edit it. Hold Alt to take the whole paragraph."
    : tool === 'crop' ? 'Drag over the part of a page you want to keep. Press Esc to cancel.'
    : tool === 'deskew' ? 'Straighten a tilted page: check the preview, adjust the angle if needed, then Apply. Press Esc to cancel.'
    : 'Select an object to edit it, or pick a tool from the palette.';

type Style = Omit<Obj, 'id' | 'page' | 'x' | 'y' | 'w' | 'h'>;

/** Type-specific controls. `id` is set when editing an existing object, absent for tool defaults. */
function Controls({ value: v, id, change }: { value: Style; id?: string; change: (patch: Partial<Obj>) => void }) {
  /** Content (not style): changed without becoming the default for new objects. */
  const content = (key: 'text' | 'name' | 'options', val: string) => {
    if (!id) return;
    checkpoint(`prop:${id}:${key}`);
    updateObj(id, { [key]: val });
  };

  switch (v.type) {
    case 'text': {
      // letters the font cannot write are set in a fallback face, run by run (fonts.ts textRuns)
      const mixed = isStandard(knownFace(v.font)) && !isWinAnsi(v.text ?? '');
      return (
        <>
          <Labelled label="Font">
            <select className="ui-input" value={v.font} onChange={(e) => change({ font: e.target.value as FontName })}
              title={mixed ? `${v.font} cannot write some of these letters: they are shown and saved in Liberation` : undefined}>
              {FONT_NAMES.map((f) => <option key={f}>{f}</option>)}
            </select>
          </Labelled>
          <NumberField label="Size" value={v.size} min={4} max={200} step={1} onChange={(size) => {
            change({ size });
            // a set line spacing keeps its multiple of the size
            if (id && v.lineGap !== undefined) setLineGap(id, (v.lineGap * size) / v.size);
          }} />
          {id && <LineSpacing value={v.lineGap === undefined ? undefined : v.lineGap / v.size} onChange={(m) => {
            checkpoint(`prop:${id}:lineGap`);
            setLineGap(id, m === undefined || Math.abs(m - TEXT_LINE) < 1e-9 ? undefined : m * v.size);
          }} />}
          <div className="ui-segment">
            <button className="ui-btn icon" title="Bold" aria-label="Bold" aria-pressed={v.bold} onMouseDown={keepFocus} onClick={() => change({ bold: !v.bold })}><Icon name="bold" /></button>
            <button className="ui-btn icon" title="Italic" aria-label="Italic" aria-pressed={v.italic} onMouseDown={keepFocus} onClick={() => change({ italic: !v.italic })}><Icon name="italic" /></button>
          </div>
          <Color label="Colour" value={v.color} onChange={(color) => change({ color })} />
        </>
      );
    }
    case 'rect':
    case 'ellipse':
      return (
        <>
          <Color label="Stroke" value={v.color} onChange={(color) => change({ color })} />
          <NumberField label="Width" value={v.stroke} min={0} max={50} step={0.5} onChange={(stroke) => change({ stroke })} />
          <Color label="Fill" value={v.fill || '#ffffff'} empty={!v.fill} onChange={(fill) => change({ fill })} />
          <button className="ui-btn toggle" title="Toggle the fill" aria-pressed={!v.fill} onClick={() => change({ fill: v.fill ? '' : '#ffffff' })}>No fill</button>
        </>
      );
    case 'line':
    case 'arrow':
    case 'freehand':
    case 'underline':
    case 'strike':
      return (
        <>
          <Color label="Colour" value={v.color} onChange={(color) => change({ color })} />
          <NumberField label="Width" value={v.stroke} min={0.5} max={50} step={0.5} onChange={(stroke) => change({ stroke })} />
        </>
      );
    case 'whiteout':
      return <Color label="Fill" value={v.fill || '#ffffff'} onChange={(fill) => change({ fill })} />;
    case 'highlight':
    case 'note':
    case 'caret':
      return <Color label="Colour" value={v.color} onChange={(color) => change({ color })} />;
    case 'check':
      return (
        <>
          <Labelled label="Mark">
            <select className="ui-input" value={v.glyph ?? 'check'} onChange={(e) => change({ glyph: e.target.value as Glyph })}>
              {GLYPH_NAMES.map(([g, label]) => <option key={g} value={g}>{label}</option>)}
            </select>
          </Labelled>
          <Color label="Colour" value={v.color} onChange={(color) => change({ color })} />
        </>
      );
    case 'link':
      return id ? (
        <Labelled label="Target" grow>
          <input className="ui-input" type="text" placeholder="https://… or a page number" spellCheck={false} value={v.text ?? ''}
            onChange={(e) => content('text', e.target.value)} onKeyDown={doneOnEnter} />
        </Labelled>
      ) : <span className="ui-muted">Drag on a page to place a link, then enter its target here.</span>;
    case 'field': {
      const kind = v.kind ?? 'text';
      const hasOptions = kind === 'dropdown' || kind === 'list' || (kind === 'radio' && !!id);
      return (
        <>
          <Labelled label="Kind">
            <select className="ui-input" value={kind} onChange={(e) => change({ kind: e.target.value as FieldKind })}>
              {KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </Labelled>
          {id && (
            <Labelled label="Name">
              <input className="ui-input ui-field-name" type="text" spellCheck={false} value={v.name ?? ''}
                title={kind === 'radio' ? 'Radio buttons sharing a name form one group' : 'Field name'}
                onChange={(e) => content('name', e.target.value)} onKeyDown={doneOnEnter} />
            </Labelled>
          )}
          {hasOptions && (
            <Labelled label={kind === 'radio' ? 'Value' : 'Options'} grow>
              <input className="ui-input" type="text" spellCheck={false} value={v.options ?? ''}
                placeholder={kind === 'radio' ? "This button's value" : 'First, Second, Third'}
                onChange={(e) => (id ? content('options', e.target.value) : change({ options: e.target.value }))} onKeyDown={doneOnEnter} />
            </Labelled>
          )}
          {id && (kind === 'text' || kind === 'multiline') && <CalcControl id={id} name={v.name ?? ''} calc={v.calc} />}
        </>
      );
    }
    case 'image': case 'redact':
      return null;
  }
}

/** Set or (undefined) remove a text object's Obj.lineGap, without an undo checkpoint and without making it a
 *  default for new objects (it is in points, and new objects may have another size). */
function setLineGap(id: string, gap: number | undefined) {
  setDoc((d) => ({
    ...d, objs: d.objs.map((o) => {
      if (o.id !== id) return o;
      const next = { ...o, lineGap: gap };
      if (gap === undefined) delete next.lineGap;
      return next;
    }),
  }));
}
/** Line spacing of a text object as a multiple of its size; `undefined` = the default (TEXT_LINE). Emptying the
 *  field returns to the default. */
function LineSpacing({ value, onChange }: { value: number | undefined; onChange: (m: number | undefined) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Labelled label="Line spacing">
      <input
        className="ui-input ui-number" type="number" min={0.5} max={5} step={0.05}
        title="Distance between lines, as a multiple of the size (empty: the default, 1.2)"
        value={draft ?? String(+(value ?? TEXT_LINE).toFixed(3))}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = e.target.valueAsNumber;
          if (e.target.value === '') onChange(undefined);
          else if (n >= 0.5 && n <= 5) onChange(n);
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={doneOnEnter}
      />
    </Labelled>
  );
}

/** Toggles must not pull focus out of a text box being typed in (leaving it ends the edit). */
const keepFocus = (e: MouseEvent) => e.preventDefault();

const doneOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
  if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
};

function Labelled({ label, grow, children }: { label: string; grow?: boolean; children: ReactNode }) {
  return <label className={grow ? 'ui-labelled grow' : 'ui-labelled'}><span>{label}</span>{children}</label>;
}

function Color({ label, value, empty, onChange }: { label: string; value: string; empty?: boolean; onChange: (v: string) => void }) {
  return (
    <Labelled label={label}>
      <input className={empty ? 'ui-color empty' : 'ui-color'} type="color" title={`${label} colour`} value={value} onChange={(e) => onChange(e.target.value)} />
    </Labelled>
  );
}

/** Number input that applies only in-range values while typing and restores the real value on blur. */
function NumberField({ label, value, min, max, step, onChange }: {
  label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Labelled label={label}>
      <input
        className="ui-input ui-number" type="number" min={min} max={max} step={step}
        value={draft ?? String(value)}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = e.target.valueAsNumber;
          if (n >= min && n <= max) onChange(n);
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={doneOnEnter}
      />
    </Labelled>
  );
}

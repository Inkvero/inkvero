import { Fragment, useState } from 'react';
import { openSignature } from '../signatureActions';
import { appendDialog, imageDialog, insertBlank, openDecor, openDeskew, openExtract, openOcr, scrollToPage } from '../actions';
import { deletePage, movePage, resetCrop, rotatePage } from '../ops';
import { getState, setUI, useStore } from '../store';
import type { Tool } from '../types';
import { Icon, type IconName } from '@inkvero/core/Icon';
import { useFeature } from '../host';

interface ToolDef { tool: Tool; icon: IconName; label: string; tip: string }

const def = (tool: Tool & IconName, label: string, tip: string): ToolDef => ({ tool, icon: tool, label, tip });
const SELECT = def('select', 'Select', 'Select and move objects (Esc)');
const RECT = def('rect', 'Rectangle', 'Draw a rectangle');
const ELLIPSE = def('ellipse', 'Ellipse', 'Draw an ellipse');

const INSERT: ToolDef[] = [
  SELECT,
  def('text', 'Text', 'Add text'),
  def('edittext', 'Edit text', "Edit the document's own text: click a line (Alt: the whole paragraph)"),
  def('image', 'Image', 'Insert an image from a file'),
  def('link', 'Link', 'Add a link area'),
  def('field', 'Form field', 'Add a fillable form field'),
  def('freehand', 'Freehand', 'Draw freehand'),
  def('whiteout', 'Whiteout', 'Cover content with a filled box'),
  def('redact', 'Redact', 'Mark areas whose content is to be removed from the file for good'),
  def('line', 'Line', 'Draw a line'),
  def('arrow', 'Arrow', 'Draw an arrow'),
  RECT,
  ELLIPSE,
  def('check', 'Check mark', 'Place a check mark, cross or dot'),
];
const ANNOTATE: ToolDef[] = [
  SELECT,
  def('note', 'Sticky note', 'Add a sticky note comment'),
  def('caret', 'Insert here', 'Mark where text is to be inserted, with a note of what to insert'),
  def('highlight', 'Highlight', 'Highlight an area'),
  def('underline', 'Underline', 'Underline text'),
  def('strike', 'Strikeout', 'Strike out text'),
  RECT,
  ELLIPSE,
];

type Tab = 'Insert' | 'Annotate' | 'Pages';
const TABS: Tab[] = ['Insert', 'Annotate', 'Pages'];

export function Palette() {
  const [tab, setTab] = useState<Tab>('Insert');
  return (
    <div className="ui-palette">
      <div className="ui-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      <div className="ui-tools" role="tabpanel" aria-label={tab}>
        {tab === 'Pages' ? <PageActions /> : <Tools list={tab === 'Insert' ? INSERT : ANNOTATE} />}
      </div>
    </div>
  );
}

function Tools({ list }: { list: ToolDef[] }) {
  const active = useStore((s) => s.ui.tool);
  const canRedact = useFeature('redact'), canSignature = useFeature('signature');
  return list.filter((t) => t.tool !== 'redact' || canRedact).map((t) => (
    <Fragment key={t.tool}>
      <Item
        icon={t.icon} label={t.label} tip={t.tip}
        pressed={t.tool === 'image' ? undefined : active === t.tool}
        onClick={() => (t.tool === 'image' ? imageDialog() : setUI({ tool: t.tool, sel: null, editing: null }))}
      />
      {t.tool === 'image' && canSignature && <Item icon="signature" label="Signature" tip="Draw, type or import your signature and place it" onClick={openSignature} />}
    </Fragment>
  ));
}

function PageActions() {
  const pages = useStore((s) => s.doc.pages);
  const cur = useStore((s) => s.ui.cur);
  const tool = useStore((s) => s.ui.tool);
  const on = {
    open: useFeature('open'), deskew: useFeature('deskew'), extract: useFeature('extract'), ocr: useFeature('ocr'), decor: useFeature('decor'),
  };
  const index = Math.max(0, pages.findIndex((p) => p.id === cur));
  const rec = pages[index];
  if (!rec) return null;
  const n = `page ${index + 1}`;
  const move = (to: number) => {
    movePage(rec.id, to);
    requestAnimationFrame(() => scrollToPage(rec.id));
  };
  const remove = () => {
    deletePage(rec.id);
    const next = getState().ui.cur;
    if (next) requestAnimationFrame(() => scrollToPage(next));
  };
  return (
    <>
      <p className="ui-tools-note">Applies to {n}</p>
      <Item icon="rotateLeft" label="Rotate left" tip={`Rotate ${n} left`} onClick={() => rotatePage(rec.id, -1)} />
      <Item icon="rotateRight" label="Rotate right" tip={`Rotate ${n} right`} onClick={() => rotatePage(rec.id, 1)} />
      <Item icon="moveUp" label="Move up" tip={`Move ${n} up`} disabled={index === 0} onClick={() => move(index - 1)} />
      <Item icon="moveDown" label="Move down" tip={`Move ${n} down`} disabled={index === pages.length - 1} onClick={() => move(index + 1)} />
      <Item icon="pageAdd" label="Blank page" tip={`Insert a blank page after ${n}`} onClick={() => void insertBlank()} />
      {on.open && <Item icon="filePlus" label="Add PDF" tip="Add the pages of another PDF or images (at the end)" onClick={appendDialog} />}
      <Item icon="crop" label="Crop" tip="Crop: drag over the area of a page to keep" pressed={tool === 'crop'} onClick={() => setUI({ tool: 'crop', sel: null, editing: null })} />
      {on.deskew && <Item icon="deskew" label="Deskew" tip={`Straighten a tilted scan: ${n}`} pressed={tool === 'deskew'} onClick={openDeskew} />}
      {on.extract && <Item icon="extract" label="Extract" tip="Save some pages as a new PDF, or split the document into several files" onClick={openExtract} />}
      {on.ocr && <Item icon="ocr" label="OCR" tip="Recognise the text of scanned pages so it can be searched and selected" onClick={openOcr} />}
      {on.decor && <Item icon="headerFooter" label="Header & footer…" tip="Page numbers, headers and footers on the pages of the document" onClick={() => openDecor('hf')} />}
      {on.decor && <Item icon="watermark" label="Watermark…" tip="A watermark across the pages of the document" onClick={() => openDecor('wm')} />}
      <Item icon="cropReset" label="Reset crop" tip={`Show all of ${n} again`} disabled={!rec.crop} onClick={() => resetCrop(rec.id)} />
      <Item icon="trash" label="Delete page" tip={pages.length < 2 ? 'A document needs at least one page' : `Delete ${n}`} disabled={pages.length < 2} onClick={remove} />
    </>
  );
}

function Item({ icon, label, tip, pressed, disabled, onClick }: {
  icon: IconName; label: string; tip: string; pressed?: boolean; disabled?: boolean; onClick: () => void;
}) {
  return (
    <button className="ui-tool" title={tip} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={19} />
      <span>{label}</span>
    </button>
  );
}

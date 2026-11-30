import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { closeExportImages, isExportImagesOpen, subscribeExportImages } from '../actions';
import { exportImages } from '../fileActions';
import { DPI_CHOICES, imageNames, type ImageFormat } from '../imageExport';
import { checkPageRanges, formatPageRanges } from '../ranges';
import { getState, useStore } from '../store';
import { Icon } from '@inkvero/core/Icon';

/** Remembered until the page is reloaded. */
const last = { format: 'png' as ImageFormat, dpi: 150, quality: 85 };

/** Panel for "Export as images": which pages, in which format and resolution. Nothing is shown while it is closed. */
export function ExportImages() {
  const open = useSyncExternalStore(subscribeExportImages, isExportImagesOpen, isExportImagesOpen);
  const has = useStore((s) => s.doc.pages.length > 0);
  return open && has ? <Panel /> : null;
}

function Panel() {
  const count = useStore((s) => s.doc.pages.length);
  const name = useStore((s) => s.ui.name);
  const busy = useStore((s) => s.ui.busy !== '');
  const [format, setFormat] = useState(last.format);
  const [dpi, setDpi] = useState(last.dpi);
  const [quality, setQuality] = useState(last.quality);
  const [text, setText] = useState(() => (getState().doc.pages.length > 1 ? 'all' : '1'));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);

  const r = checkPageRanges(text, count);
  const pages = 'pages' in r && r.pages.length ? r.pages : null;
  const status = pages
    ? `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}: ${formatPageRanges(pages).replace(/,/g, ', ')}. Saved as ${imageNames(name, pages, count, format).file}.`
    : 'error' in r ? r.error : 'Enter the pages to save, for example 1-3, 7.';
  const save = () => {
    if (!pages || busy) return;
    const recs = getState().doc.pages;
    closeExportImages();
    void exportImages(pages.filter((n) => n <= recs.length).map((n) => recs[n - 1].id), { format, dpi, quality: quality / 100 });
  };

  return (
    <div
      className="ui-extract" role="dialog" aria-label="Export as images"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeExportImages(); } }}
    >
      <header>
        <span>Export as images</span>
        <button className="ui-btn icon small" title="Close (Esc)" aria-label="Close" onClick={closeExportImages}><Icon name="close" size={14} /></button>
      </header>
      <fieldset className="ui-files-row">
        <legend className="ui-muted">Format</legend>
        {(['png', 'jpeg'] as const).map((f) => (
          <label key={f}>
            <input type="radio" name="ui-images-format" checked={format === f} onChange={() => { last.format = f; setFormat(f); }} />
            {f === 'png' ? 'PNG' : 'JPEG'}
          </label>
        ))}
      </fieldset>
      {format === 'jpeg' && (
        <label className="ui-files-row">
          <span className="ui-muted">Quality</span>
          <input
            type="range" min={30} max={100} step={5} value={quality}
            onChange={(e) => { last.quality = Number(e.target.value); setQuality(last.quality); }}
          />
          <span className="ui-files-quality">{quality}%</span>
        </label>
      )}
      <fieldset className="ui-files-row">
        <legend className="ui-muted">Resolution</legend>
        {DPI_CHOICES.map((d) => (
          <label key={d}>
            <input type="radio" name="ui-images-dpi" checked={dpi === d} onChange={() => { last.dpi = d; setDpi(d); }} />
            {d} dpi
          </label>
        ))}
      </fieldset>
      <label className="ui-extract-field">
        <span className="ui-muted">Pages (of {count})</span>
        <input
          ref={input} className="ui-input" type="text" autoComplete="off" spellCheck={false}
          placeholder="1-3, 7, 10-" aria-invalid={!pages} aria-describedby="ui-images-status"
          value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
        />
      </label>
      <p id="ui-images-status" role="status" className={pages ? undefined : 'bad'}>{status}</p>
      <div className="ui-extract-actions">
        <button className="ui-btn primary" disabled={!pages || busy} onClick={save}>Save</button>
        <button className="ui-btn outline" onClick={closeExportImages}>Cancel</button>
      </div>
    </div>
  );
}

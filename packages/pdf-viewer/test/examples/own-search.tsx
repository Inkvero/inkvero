import { useRef, useState, type JSX } from 'react';
import { PdfViewer, type PdfViewerHandle, type SearchState } from '@inkvero/pdf-viewer';

// A document reader with its own find field and zoom display; the viewer's toolbar has no search box.
export function Reader({ file }: { file: string }): JSX.Element {
  const viewer = useRef<PdfViewerHandle>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<SearchState | null>(null);
  const [percent, setPercent] = useState(100);

  const status = !search || !search.query ? ''
    : search.searching ? 'Searching…'
      : search.count ? `${search.index + 1} of ${search.count}` : 'No matches';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 600 }}>
      <form onSubmit={(e) => { e.preventDefault(); void viewer.current?.search(query); }}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find in document" />
        <button type="button" disabled={!search?.count} onClick={() => viewer.current?.searchPrevious()}>Previous</button>
        <button type="button" disabled={!search?.count} onClick={() => viewer.current?.searchNext()}>Next</button>
        <button type="button" onClick={() => { setQuery(''); viewer.current?.clearSearch(); }}>Clear</button>
        <span>{status}</span>
        <span>{percent}%</span>
      </form>
      <PdfViewer
        ref={viewer}
        file={file}
        toolbar={['pages', 'zoom']}
        onSearchChange={setSearch}
        onZoomChange={(_zoom, scale) => setPercent(Math.round(scale * 100))}
      />
    </div>
  );
}

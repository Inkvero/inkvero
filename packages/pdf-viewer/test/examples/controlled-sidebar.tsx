import { useState, type JSX } from 'react';
import { PdfViewer, type SidebarState, type SidebarView } from '@inkvero/pdf-viewer';

// The same reader holding the sidebar's state itself: the viewer draws `side` and asks for every change.
export function Reader({ file }: { file: string }): JSX.Element {
  const [side, setSide] = useState<SidebarState>({ open: false, view: 'thumbnails' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 600 }}>
      <div>
        <button type="button" aria-pressed={side.open} onClick={() => setSide((s) => ({ ...s, open: !s.open }))}>Contents</button>
        <select value={side.view} aria-label="Contents view" onChange={(e) => setSide({ open: true, view: e.target.value as SidebarView })}>
          <option value="thumbnails">Pages</option>
          <option value="bookmarks">Bookmarks</option>
          <option value="comments">Comments</option>
        </select>
      </div>
      {/* A host that does not call setSide in onSidebarChange keeps the viewer's own button and tabs from changing anything. */}
      <PdfViewer file={file} sidebarState={side} onSidebarChange={setSide} />
    </div>
  );
}

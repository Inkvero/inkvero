import { useRef, useState, type JSX } from 'react';
import { PdfViewer, type PdfViewerHandle, type SidebarState, type SidebarView } from '@inkvero/pdf-viewer';

// A document reader with its own "Contents" button and view picker; the viewer shows no toolbar and holds the sidebar.
export function Reader({ file }: { file: string }): JSX.Element {
  const viewer = useRef<PdfViewerHandle>(null);
  // the same start as the `sidebar` prop below: nothing is called for it at mount
  const [side, setSide] = useState<SidebarState>({ open: false, view: 'thumbnails' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 600 }}>
      <div>
        <button type="button" aria-pressed={side.open} onClick={() => viewer.current?.setSidebar(!side.open)}>Contents</button>
        <select value={side.view} aria-label="Contents view" onChange={(e) => viewer.current?.setSidebar(e.target.value as SidebarView)}>
          <option value="thumbnails">Pages</option>
          <option value="bookmarks">Bookmarks</option>
          <option value="comments">Comments</option>
        </select>
      </div>
      <PdfViewer ref={viewer} file={file} toolbar={false} sidebar={false} onSidebarChange={setSide} />
    </div>
  );
}

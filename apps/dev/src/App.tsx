import { useEffect, useRef, useState } from 'react';
import { PdfEditor, type PdfEditorHandle } from '@inkvero/pdf-editor';
import { PdfViewer, type PdfViewerHandle } from '@inkvero/pdf-viewer';

// Development app. ?mode=viewer shows the viewer (two of them side by side with &split), the default is the editor.
// ?file=<url> opens a document from this server (for example a PDF dropped into public/).
const params = new URLSearchParams(location.search);
type Mode = 'editor' | 'viewer';

export function App() {
  const [mode, setMode] = useState<Mode>(params.get('mode') === 'viewer' ? 'viewer' : 'editor');
  const [file, setFile] = useState<File | string | null>(params.get('file'));
  const [log, setLog] = useState<string[]>([]);
  const note = (s: string) => setLog((l) => [...l.slice(-5), `${new Date().toLocaleTimeString()} ${s}`]);
  const editor = useRef<PdfEditorHandle>(null);
  const viewer = useRef<PdfViewerHandle>(null);
  const [title, setTitle] = useState('');

  useEffect(() => {
    document.title = title ? `${title} — Inkvero ${mode}` : `Inkvero — ${mode} (development)`;
  }, [title, mode]);

  const switchTo = (m: Mode) => {
    setMode(m);
    const u = new URL(location.href);
    u.searchParams.set('mode', m);
    history.replaceState(null, '', u);
  };

  return (
    <div className="dev">
      <nav className="dev-bar">
        <span className="dev-brand"><img src="favicon.svg" alt="" width={20} height={20} />Inkvero <small>dev</small></span>
        <button aria-pressed={mode === 'editor'} onClick={() => switchTo('editor')}>Editor</button>
        <button aria-pressed={mode === 'viewer'} onClick={() => switchTo('viewer')}>Viewer</button>
        <label className="dev-file">
          Open in {mode}: <input type="file" accept="application/pdf,.pdf,image/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) setFile(f); }} />
        </label>
        {mode === 'editor' ? (
          <>
            <button onClick={async () => {
              const bytes = await editor.current?.getPdf().catch((e: unknown) => { note('getPdf failed: ' + String(e)); return null; });
              if (bytes) note(`getPdf(): ${bytes.length} bytes, %PDF header ${new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-'}`);
            }}>getPdf()</button>
            <button onClick={() => note(`isDirty(): ${editor.current?.isDirty()}`)}>isDirty()</button>
          </>
        ) : (
          <>
            <button onClick={() => viewer.current?.goToPage(1)}>goToPage(1)</button>
            <button onClick={async () => note(`search("the"): ${await viewer.current?.search('the')} matches`)}>search("the")</button>
          </>
        )}
        <output className="dev-log">{log.at(-1)}</output>
      </nav>
      <main className="dev-main">
        {mode === 'editor' ? (
          <PdfEditor
            ref={editor} file={file} assets="inkvero/"
            onDocumentLoad={(d) => { setTitle(d.name); note(`onDocumentLoad: ${d.name}, ${d.pageCount} pages`); }}
            onChange={(dirty) => note(`onChange: dirty=${dirty}`)}
            onError={(e) => note('onError: ' + e.message)}
            onSave={params.has('onsave') ? (bytes, name) => note(`onSave: ${name}, ${bytes.length} bytes`) : undefined}
            globalShortcuts={!params.has('scoped')}
          />
        ) : (
          <div className={params.has('split') ? 'dev-split' : 'dev-single'}>
            <PdfViewer
              ref={viewer} file={file} assets="inkvero/"
              onDocumentLoad={(d) => { setTitle(d.title ?? d.name); note(`onDocumentLoad: ${d.name}, ${d.pageCount} pages`); }}
              onPageChange={(p) => note(`onPageChange: ${p}`)}
              onError={(e) => note('onError: ' + e.message)}
            />
            {params.has('split') && <PdfViewer file={file} sidebar={false} toolbar={['pages', 'zoom', 'search']} initialZoom="fit-page" />}
          </div>
        )}
      </main>
    </div>
  );
}

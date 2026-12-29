import { useState, type JSX } from 'react';
import { defaultViewerLabels, PdfViewer, type ViewerError, type ViewerLabels } from '@inkvero/pdf-viewer';

// Every key, typed: a key added in a later version shows up here as a type error.
const all: Required<ViewerLabels> = defaultViewerLabels;

// A few texts in German; every key left out stays English.
const german: Partial<ViewerLabels> = {
  search: 'Text suchen',
  searchStatus: (current, total) => `${current} von ${total}`,
  noMatches: 'Keine Treffer',
  commentCount: (count) => (count === 1 ? '1 Kommentar' : `${count} Kommentare`),
  zoomOutTitle: (shortcut) => `Verkleinern (${shortcut})`,
  ctrlKey: 'Strg+',
  errorHttp: (address, status) => `${address} konnte nicht geladen werden (HTTP ${status}).`,
};

export function Report({ file }: { file: string }): JSX.Element {
  const [problem, setProblem] = useState<string | null>(null);
  const onError = (error: ViewerError) => {
    // the code is stable; the host can show its own words for it
    if (error.code === 'PASSWORD_REQUIRED') setProblem('Die Datei ist geschützt.');
    else if (error.code === 'LOAD_FAILED' && error.details.status === 404) setProblem('Die Datei wurde nicht gefunden.');
    else setProblem(error.message);
  };
  return (
    <div style={{ height: 600 }}>
      {problem && <p role="alert">{problem}</p>}
      <PdfViewer file={file} labels={{ ...all, ...german }} onError={onError} />
    </div>
  );
}

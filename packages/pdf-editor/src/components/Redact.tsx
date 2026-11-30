import { useState } from 'react';
import { applyRedactions } from '../actions';
import { cleanPref, setCleanPref } from '../redactActions';
import { useStore } from '../store';

/** Properties-bar part shown while the Redact tool is active or a mark is selected: apply all pending marks, and
 *  whether Apply also cleans the document properties (remembered per browser). */
export function RedactApply() {
  const count = useStore((s) => {
    const ids = new Set(s.doc.pages.map((p) => p.id));
    return s.doc.objs.filter((o) => o.type === 'redact' && ids.has(o.page)).length;
  });
  const busy = useStore((s) => s.ui.busy !== '');
  const [clean, setClean] = useState(cleanPref);
  return (
    <>
      <button className="ui-btn" disabled={!count || busy} onClick={() => void applyRedactions()}
        title="Remove the text, images and annotations under the marks from the file, and black the areas out">
        Apply {count} {count === 1 ? 'redaction' : 'redactions'}
      </button>
      <label title="On Apply, also remove the title, author and other properties, XMP metadata, attachments, scripts and page thumbnails of the redacted file. Bookmarks are not changed." style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <input type="checkbox" checked={clean} onChange={(e) => { setClean(e.target.checked); setCleanPref(e.target.checked); }} />
        Also clean document properties
      </label>
      <span className="ui-muted">Marks still pending are also applied when the document is saved or printed.</span>
    </>
  );
}

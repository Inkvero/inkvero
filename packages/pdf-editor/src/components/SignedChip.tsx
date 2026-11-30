import { useEffect, useRef, useState } from 'react';
import { notify } from '../actions';
import { documentSignatures, type SourceSignatures } from '../signActions';
import { certNote } from '../sign';
import { useStore } from '../store';
import { Icon } from '@inkvero/core/Icon';

/** Documents (by their signed sources) already told that a change removes their signatures. */
const told = new Set<string>();
const day = (d: Date) => d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
export const SIGNED_CHANGE_NOTICE = 'This document is signed. Saving a changed copy will remove the existing signature(s).';

/** "Signed" chip by the document name when a file in the document carries signatures, with a popover listing them
 *  and their local check. Also says once, at the first change, that saving a changed copy removes them. */
export function SignedChip() {
  const pages = useStore((s) => s.doc.pages);
  const dirty = useStore((s) => s.ui.dirty);
  const [list, setList] = useState<SourceSignatures[]>([]);
  const [show, setShow] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    documentSignatures(pages).then((l) => { if (live) setList(l); }, () => { if (live) setList([]); });
    return () => { live = false; };
  }, [pages]);
  useEffect(() => {
    const key = list.map((s) => s.src).join(',');
    if (dirty && key && !told.has(key)) { told.add(key); notify(SIGNED_CHANGE_NOTICE); }
  }, [dirty, list]);
  useEffect(() => {
    if (!show) return;
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setShow(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setShow(false); } };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', esc, true); };
  }, [show]);

  const sigs = list.flatMap((s) => s.sigs.map((r) => ({ ...r, file: s.name })));
  if (!sigs.length) return null;
  const overall = sigs.some((r) => r.state === 'invalid') ? 'invalid' : sigs.every((r) => r.state === 'valid' && r.whole) ? 'valid' : '';
  const files = new Set(sigs.map((r) => r.file));
  const label = sigs.length === 1 ? 'Signed' : `Signed (${sigs.length})`;
  return (
    <div className="ui-signed" ref={ref}>
      <button
        type="button" className={'ui-signed-chip ' + overall} aria-haspopup="dialog" aria-expanded={show}
        title="Digital signatures in this document" onClick={() => setShow(!show)}
      >
        <Icon name="signature" size={12} /><span>{label}</span>
      </button>
      {show && (
        <div className="ui-signed-pop" role="dialog" aria-label="Digital signatures">
          <h4>Digital signatures</h4>
          <ul>
            {sigs.map((r, i) => {
              const state = r.state === 'invalid' ? 'Not valid' : r.state === 'unknown' ? 'Cannot be checked here'
                : r.whole ? 'Valid, covers the whole document' : 'Valid, but the document was changed after this signature';
              return (
                <li key={i} className={r.state === 'valid' && r.whole ? 'valid' : r.state === 'invalid' ? 'invalid' : ''}>
                  <b>{r.signer || r.field || 'Unnamed signer'}</b>
                  <span>{state}</span>
                  <small>
                    {r.date ? r.date.toLocaleString() : 'No date'}
                    {r.reason && <> · {r.reason}</>}{r.location && <> · {r.location}</>}
                    {files.size > 1 && <> · {r.file}</>}
                  </small>
                  {r.state !== 'valid' && r.detail && <small>{r.detail}</small>}
                  {r.cert && <small>{certNote(r.cert, day)}</small>}
                </li>
              );
            })}
          </ul>
          <p>Checked in this browser: whether the signed bytes are unchanged and the signature fits its certificate
            (RSA, RSA-PSS, ECDSA P-256 / P-384 / P-521), and the certificate's dates against the signing time.
            The signer's identity is NOT verified (no trusted-root or revocation check is done here).</p>
          {dirty && <p>{SIGNED_CHANGE_NOTICE}</p>}
        </div>
      )}
    </div>
  );
}

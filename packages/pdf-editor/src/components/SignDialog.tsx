import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { answerSign, signRequest, subscribeSign, type SignCorner, type SignRequest } from '../signPrompt';
import { inspectCertificate, SignError, validityProblem, type CertInfo } from '../sign';
import { Icon } from '@inkvero/core/Icon';

/** Modal "Download signed" question: certificate file, password, reason / location, where the signature shows.
 *  The file and password stay in this dialog's state until it is answered, and are handed to the caller only. */
export function SignDialog() {
  const req = useSyncExternalStore(subscribeSign, signRequest, signRequest);
  return req ? <Dialog key={req.id} req={req} /> : null;
}

const CORNERS: { v: SignCorner; label: string }[] = [
  { v: 'br', label: 'Bottom right' }, { v: 'bl', label: 'Bottom left' }, { v: 'tr', label: 'Top right' }, { v: 'tl', label: 'Top left' },
];
const day = (d: Date) => d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function Dialog({ req }: { req: SignRequest }) {
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [pw, setPw] = useState('');
  const [info, setInfo] = useState<CertInfo | null>(null);
  const [error, setError] = useState<{ text: string; field: 'file' | 'password' | null } | null>(null);
  const [checking, setChecking] = useState(false);
  const [reason, setReason] = useState('');
  const [location, setLocation] = useState('');
  const [place, setPlace] = useState<'none' | 'corner' | 'picture'>('none');
  const [page, setPage] = useState(String(req.cur));
  const [corner, setCorner] = useState<SignCorner>('br');
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => { fileInput.current?.focus(); }, []);

  const pageNum = parseInt(page, 10);
  const pageOk = Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= req.pages;

  const check = async () => {
    if (!file) { setError({ text: 'Choose a certificate file (.p12 or .pfx).', field: 'file' }); return; }
    setChecking(true);
    setError(null);
    try {
      setInfo(await inspectCertificate(file.bytes, pw));
    } catch (e) {
      setInfo(null);
      if (e instanceof SignError) setError({ text: e.message, field: e.kind === 'password' ? 'password' : 'file' });
      else setError({ text: `The certificate could not be read (${e instanceof Error ? e.message : e}).`, field: 'file' });
    } finally {
      setChecking(false);
    }
  };
  const submit = () => {
    if (checking) return;
    if (!info) { void check(); return; }
    if (place === 'corner' && !pageOk) { setError({ text: `Enter a page number from 1 to ${req.pages}.`, field: null }); return; }
    answerSign({
      p12: file!.bytes, password: pw, reason, location,
      place: place === 'corner' ? { kind: 'corner', page: pageNum, corner }
        : place === 'picture' && req.picture ? { kind: 'picture', id: req.picture.id } : { kind: 'none' },
    });
  };
  const pick = async (f: File | undefined) => {
    setInfo(null);
    setError(null);
    setFile(f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : null);
  };

  const problem = info && validityProblem(info);
  return (
    <div className="ui-modal-backdrop">
      <form
        className="ui-password ui-sign" role="dialog" aria-modal="true" aria-label="Download signed"
        onSubmit={(e) => { e.preventDefault(); submit(); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); answerSign(null); } }}
      >
        <header><Icon name="signature" size={16} /><span>Download signed</span></header>
        <p>Saves <b>{req.name}</b> with a digital signature made with your certificate.</p>
        <label className="ui-password-field">
          <span className="ui-muted">Certificate file (.p12 / .pfx)</span>
          <input
            ref={fileInput} className="ui-input ui-sign-file" type="file" accept=".p12,.pfx,application/x-pkcs12"
            aria-invalid={error?.field === 'file'} onChange={(e) => void pick(e.target.files?.[0])}
          />
        </label>
        <label className="ui-password-field">
          <span className="ui-muted">Certificate password</span>
          <input
            className="ui-input" type="password" spellCheck={false} autoComplete="off" aria-invalid={error?.field === 'password'}
            value={pw} onChange={(e) => { setPw(e.target.value); setInfo(null); setError(null); }}
          />
        </label>
        {info && (
          <dl className="ui-sign-cert">
            <dt>Signer</dt><dd>{info.subject}</dd>
            <dt>Issued by</dt><dd>{info.issuer === info.subject ? 'itself (self-signed)' : info.issuer}</dd>
            <dt>Valid</dt><dd>{day(info.notBefore)} – {day(info.notAfter)}</dd>
            <dt>Key</dt><dd>{info.keyType}</dd>
          </dl>
        )}
        {problem && (
          <p className="ui-sign-warn"><Icon name="alert" size={13} />
            {problem === 'expired' ? ' This certificate has expired. ' : ' This certificate is not valid yet. '}
            The file is still signed, but viewers will report the signature as made with a certificate outside its validity.
          </p>
        )}
        {info && (
          <>
            <div className="ui-sign-row">
              <label className="ui-password-field"><span className="ui-muted">Reason (optional)</span>
                <input className="ui-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
              <label className="ui-password-field"><span className="ui-muted">Location (optional)</span>
                <input className="ui-input" value={location} onChange={(e) => setLocation(e.target.value)} /></label>
            </div>
            <fieldset className="ui-sign-place">
              <legend className="ui-muted">On the page</legend>
              <label><input type="radio" name="place" checked={place === 'none'} onChange={() => setPlace('none')} /> Invisible</label>
              <label>
                <input type="radio" name="place" checked={place === 'corner'} onChange={() => setPlace('corner')} /> Show on page{' '}
                <input
                  className="ui-input ui-sign-page" inputMode="numeric" aria-label="Page number" value={page}
                  aria-invalid={place === 'corner' && !pageOk}
                  onChange={(e) => { setPage(e.target.value); setPlace('corner'); }}
                />{' '}
                <select className="ui-input" aria-label="Corner" value={corner} onChange={(e) => { setCorner(e.target.value as SignCorner); setPlace('corner'); }}>
                  {CORNERS.map((c) => <option key={c.v} value={c.v}>{c.label}</option>)}
                </select>
              </label>
              {req.picture && (
                <label>
                  <input type="radio" name="place" checked={place === 'picture'} onChange={() => setPlace('picture')} />{' '}
                  Use the selected picture's place (page {req.picture.page})
                </label>
              )}
            </fieldset>
          </>
        )}
        <p role="status" className={'ui-password-status' + (error ? ' bad' : '')}>
          {error ? error.text
            : checking ? 'Reading the certificate…'
            : info ? 'The signature covers the whole saved file; any later change to it breaks the signature.'
            : 'The certificate and password are used in this browser for this one download and are not kept.'}
        </p>
        <p className="ui-sign-note">Signing is not combined with “Download with password” or “Download reduced size”: those save unsigned files.</p>
        <div className="ui-password-actions">
          <button type="button" className="ui-btn outline" onClick={() => answerSign(null)}>Cancel</button>
          <button type="submit" className="ui-btn primary" disabled={checking}>{info ? 'Sign and download' : 'Check certificate'}</button>
        </div>
      </form>
    </div>
  );
}

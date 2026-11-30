import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { answerPassword, passwordRequest, protectedNote, subscribePassword, type PasswordRequest } from '../passwordPrompt';
import { Icon } from '@inkvero/core/Icon';

/** Modal password question: to open a protected PDF, or to protect a download. Nothing while none is asked. */
export function PasswordDialog() {
  const req = useSyncExternalStore(subscribePassword, passwordRequest, passwordRequest);
  // a new request (another file, another attempt) starts with empty fields
  return req ? <Dialog key={req.id} req={req} /> : null;
}

function Dialog({ req }: { req: PasswordRequest }) {
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [tried, setTried] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);

  const protect = req.mode === 'protect';
  const problem = !pw ? 'Enter a password.' : protect && pw !== again ? 'The passwords do not match.' : '';
  const submit = () => { setTried(true); if (!problem) answerPassword(pw); };
  const title = protect ? 'Download with password' : 'Password required';

  let status: { text: string; bad: boolean };
  if (tried && problem) status = { text: problem, bad: true };
  else if (req.mode === 'open' && req.wrong) status = { text: 'That password does not open this file. Try again.', bad: true };
  else if (protect) status = { text: 'Encrypted with AES-256. Inkvero cannot recover a forgotten password.', bad: false };
  else status = { text: 'The password is used to decrypt the file in this browser and is not kept.', bad: false };

  return (
    <div className="ui-modal-backdrop">
      <form
        className="ui-password" role="dialog" aria-modal="true" aria-label={title}
        onSubmit={(e) => { e.preventDefault(); submit(); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); answerPassword(null); } }}
      >
        <header><Icon name="lock" size={16} /><span>{title}</span></header>
        <p>
          {protect
            ? <>The downloaded copy of <b>{req.name}</b> will ask for this password when it is opened.</>
            : <><b>{req.name}</b> is password-protected. Enter its password to open it.</>}
        </p>
        {protect && req.was && <p className="ui-password-note">{protectedNote(req.was)}</p>}
        <label className="ui-password-field">
          <span className="ui-muted">Password</span>
          <input
            ref={first} className="ui-input" type="password" spellCheck={false}
            autoComplete={protect ? 'new-password' : 'off'} aria-invalid={tried && !pw}
            value={pw} onChange={(e) => setPw(e.target.value)}
          />
        </label>
        {protect && (
          <label className="ui-password-field">
            <span className="ui-muted">Repeat password</span>
            <input
              className="ui-input" type="password" spellCheck={false} autoComplete="new-password"
              aria-invalid={tried && pw !== again} value={again} onChange={(e) => setAgain(e.target.value)}
            />
          </label>
        )}
        <p role="status" className={'ui-password-status' + (status.bad ? ' bad' : '')}>{status.text}</p>
        <div className="ui-password-actions">
          <button type="button" className="ui-btn outline" onClick={() => answerPassword(null)}>Cancel</button>
          <button type="submit" className="ui-btn primary">{protect ? 'Download' : 'Open'}</button>
        </div>
      </form>
    </div>
  );
}

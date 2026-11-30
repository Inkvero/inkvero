import { useEffect, useRef, useState, type JSX } from 'react';
import { Icon } from '@inkvero/core/Icon';

/** Asks for the password of a protected file. `onAnswer(null)`: the user gave up. */
export function PasswordPrompt({ name, wrong, onAnswer }: { name: string; wrong: boolean; onAnswer: (pw: string | null) => void }): JSX.Element {
  const [pw, setPw] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); }, [wrong]);
  return (
    <div className="ui-modal-backdrop">
      <form
        className="ui-password" role="dialog" aria-modal="true" aria-label="Password required"
        onSubmit={(e) => { e.preventDefault(); if (pw) onAnswer(pw); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onAnswer(null); } }}
      >
        <header><Icon name="lock" size={16} /><span>Password required</span></header>
        <p><b>{name}</b> is password-protected. Enter its password to open it.</p>
        <label className="ui-password-field">
          <span className="ui-muted">Password</span>
          <input
            ref={field} className="ui-input" type="password" spellCheck={false} autoComplete="off"
            aria-invalid={wrong} value={pw} onChange={(e) => setPw(e.target.value)}
          />
        </label>
        <p role="status" className={'ui-password-status' + (wrong ? ' bad' : '')}>{wrong ? 'That password is not right. Try again.' : ''}</p>
        <div className="ui-password-actions">
          <button type="button" className="ui-btn outline" onClick={() => onAnswer(null)}>Cancel</button>
          <button type="submit" className="ui-btn primary" disabled={!pw}>Open</button>
        </div>
      </form>
    </div>
  );
}

import { useEffect, useRef, useState, type JSX } from 'react';
import { Icon } from '@inkvero/core/Icon';
import type { ResolvedLabels } from './labels';

/** The prompt's text with the first occurrence of the file name in bold (none when the text does not hold it). */
function Message({ text, name }: { text: string; name: string }): JSX.Element {
  const at = name ? text.indexOf(name) : -1;
  if (at < 0) return <p>{text}</p>;
  return <p>{text.slice(0, at) || null}<b>{name}</b>{text.slice(at + name.length) || null}</p>;
}

/** Asks for the password of a protected file. `onAnswer(null)`: the user gave up. */
export function PasswordPrompt({ name, wrong, labels, onAnswer }: { name: string; wrong: boolean; labels: ResolvedLabels; onAnswer: (pw: string | null) => void }): JSX.Element {
  const [pw, setPw] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); }, [wrong]);
  return (
    <div className="ui-modal-backdrop">
      <form
        className="ui-password" role="dialog" aria-modal="true" aria-label={labels.passwordRequired}
        onSubmit={(e) => { e.preventDefault(); if (pw) onAnswer(pw); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onAnswer(null); } }}
      >
        <header><Icon name="lock" size={16} /><span>{labels.passwordRequired}</span></header>
        <Message text={labels.passwordMessage(name)} name={name} />
        <label className="ui-password-field">
          <span className="ui-muted">{labels.password}</span>
          <input
            ref={field} className="ui-input" type="password" spellCheck={false} autoComplete="off"
            aria-invalid={wrong} value={pw} onChange={(e) => setPw(e.target.value)}
          />
        </label>
        <p role="status" className={'ui-password-status' + (wrong ? ' bad' : '')}>{wrong ? labels.passwordWrong : null}</p>
        <div className="ui-password-actions">
          <button type="button" className="ui-btn outline" onClick={() => onAnswer(null)}>{labels.cancel}</button>
          <button type="submit" className="ui-btn primary" disabled={!pw}>{labels.open}</button>
        </div>
      </form>
    </div>
  );
}

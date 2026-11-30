import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DEFAULT_PRESET, PRESETS, type Preset } from '../compress';
import { answerReduce, reduceRequest, subscribeReduce } from '../reducePrompt';
import { Icon } from '@inkvero/core/Icon';

/** Modal choice of a size preset for "Download reduced size…". Nothing while none is asked. */
export function ReduceDialog() {
  const req = useSyncExternalStore(subscribeReduce, reduceRequest, reduceRequest);
  return req ? <Dialog key={req.id} name={req.name} /> : null;
}

function Dialog({ name }: { name: string }) {
  const [preset, setPreset] = useState<Preset>(DEFAULT_PRESET);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const title = 'Download reduced size';
  return (
    <div className="ui-modal-backdrop">
      <form
        className="ui-password ui-reduce" role="dialog" aria-modal="true" aria-label={title}
        onSubmit={(e) => { e.preventDefault(); answerReduce(preset); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); answerReduce(null); } }}
      >
        <header><Icon name="download" size={16} /><span>{title}</span></header>
        <p>A smaller copy of <b>{name}</b>: images drawn larger than they are shown get fewer pixels, photos are stored as JPEG. Text, fonts, forms and bookmarks stay as they are.</p>
        <fieldset className="ui-reduce-presets">
          <legend className="ui-muted">Image quality</legend>
          {(Object.keys(PRESETS) as Preset[]).map((p) => (
            <label key={p} className={'ui-reduce-preset' + (p === preset ? ' on' : '')}>
              <input ref={p === preset ? first : undefined} type="radio" name="reduce-preset" checked={p === preset} onChange={() => setPreset(p)} />
              <span><b>{PRESETS[p].label}</b>{p === DEFAULT_PRESET && <small> (recommended)</small>}<br /><small className="ui-muted">{PRESETS[p].about}</small></span>
            </label>
          ))}
        </fieldset>
        <p className="ui-password-status">Your document in Inkvero is not changed.</p>
        <div className="ui-password-actions">
          <button type="button" className="ui-btn outline" onClick={() => answerReduce(null)}>Cancel</button>
          <button type="submit" className="ui-btn primary">Download</button>
        </div>
      </form>
    </div>
  );
}

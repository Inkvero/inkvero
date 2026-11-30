import { useEffect, useState } from 'react';
import { discardRecovered, dismissUnavailable, nextRecovered, relativeTime, restoreRecovered, useAutosaveStatus } from '../autosave';
import { Icon } from '@inkvero/core/Icon';

/** Non-modal banner offering the recovery copies left by closed tabs (newest first, one at a time: "N more" steps
 *  through them), and a quiet note when copies cannot be kept. */
export function Recover() {
  const { offers, at, restoring, error, unavailable } = useAutosaveStatus();
  const offer = offers[at];
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  if (offer) {
    return (
      <div className="ui-recover" role="status">
        <Icon name="alert" size={16} />
        <span>
          {error || <>Unsaved changes to <b>{offer.name}</b> from {relativeTime(offer.savedAt)} were recovered.</>}
        </span>
        {offers.length > 1 && (
          <button className="ui-btn outline" disabled={restoring} onClick={nextRecovered}
            title={`Recovered copies: ${at + 1} of ${offers.length}. Show the next one.`}>
            {offers.length - 1} more
          </button>
        )}
        <button className="ui-btn primary" disabled={restoring} onClick={() => void restoreRecovered()}>Restore</button>
        <button className="ui-btn outline" disabled={restoring} onClick={() => void discardRecovered()}>Discard</button>
      </div>
    );
  }
  if (unavailable) {
    return (
      <div className="ui-recover quiet" role="status">
        <span>Recovery copies are not available in this window.</span>
        <button className="ui-btn icon small" title="Dismiss" aria-label="Dismiss" onClick={dismissUnavailable}><Icon name="close" size={14} /></button>
      </div>
    );
  }
  return null;
}

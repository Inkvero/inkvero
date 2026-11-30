import { useState } from 'react';
import { checkpoint, getState, updateObj, useStore } from '../store';
import { CALC_OPS, calcDefs, cycleThrough } from '../calc';
import { fieldExists, useTextFieldNames } from '../calcLive';
import type { CalcOp, Obj } from '../types';

/** "Calculate" of an Inkvero text field (Obj.calc, calc.ts): None or an operation, and the fields it reads. A
 *  choice that would make a field depend on itself is refused with a message. Names that no longer exist are
 *  shown struck through, with a button to remove them. */
export function CalcControl({ id, name, calc }: { id: string; name: string; calc: Obj['calc'] }) {
  const doc = useStore((s) => s.doc);
  const text = useTextFieldNames().filter((n) => n !== name);
  // a chosen field of another kind (a source's dropdown, say) is listed too
  const names = [...text, ...(calc?.fields.filter((n) => n !== name && !text.includes(n) && fieldExists(doc, n)) ?? [])];
  const [error, setError] = useState('');
  const set = (next: Obj['calc'], test: string[] = []) => {
    if (next && test.length) {
      const loop = cycleThrough(calcDefs(getState().doc.objs), name, next.fields);
      if (loop) { setError(`Refused: ${loop.join(' → ')} would depend on itself`); return; }
    }
    setError('');
    checkpoint();
    updateObj(id, { calc: next });
  };
  const toggle = (n: string, on: boolean) => {
    if (!calc) return;
    set({ ...calc, fields: on ? [...calc.fields, n] : calc.fields.filter((x) => x !== n) }, on ? [n] : []);
  };
  const gone = calc?.fields.filter((n) => !fieldExists(doc, n)) ?? [];
  const count = calc?.fields.length ?? 0;
  return (
    <>
      <label className="ui-labelled"><span>Calculate</span>
        <select className="ui-input" value={calc?.op ?? ''} title="The value of this field is calculated from other text fields"
          onChange={(e) => set(e.target.value ? { op: e.target.value as CalcOp, fields: calc?.fields ?? [] } : undefined, calc?.fields ?? [])}>
          <option value="">None</option>
          {CALC_OPS.map(([op, label]) => <option key={op} value={op}>{label}</option>)}
        </select>
      </label>
      {calc && (
        <details className="calc-pick" onToggle={(e) => {
          // the properties bar clips what hangs below it: place the menu on the viewport instead
          const d = e.currentTarget, m = d.querySelector<HTMLElement>('.calc-menu'), r = d.getBoundingClientRect();
          if (d.open) {
            const away = (ev: PointerEvent) => { if (!d.contains(ev.target as Node)) { d.open = false; document.removeEventListener('pointerdown', away, true); } };
            document.addEventListener('pointerdown', away, true);
          }
          if (m && d.open) { m.style.top = `${r.bottom + 4}px`; m.style.left = `${Math.max(4, Math.min(r.left, innerWidth - 220))}px`; }
        }}>
          <summary className="ui-btn outline" title="The fields to calculate from">
            {count ? `of ${count} field${count > 1 ? 's' : ''}` : 'of… (choose fields)'}{gone.length ? ` · ${gone.length} missing` : ''}
          </summary>
          <div className="calc-menu" role="group" aria-label="Fields to calculate from">
            {!names.length && <p>There are no other text fields.</p>}
            {names.map((n) => (
              <label key={n}>
                <input type="checkbox" checked={calc.fields.includes(n)} onChange={(e) => toggle(n, e.target.checked)} />{n}
              </label>
            ))}
            {gone.map((n) => (
              <div key={'gone:' + n} className="calc-gone" title="This field no longer exists: it is left out of the calculation">
                <s>{n}</s><button type="button" aria-label={`Remove ${n}`} onClick={() => toggle(n, false)}>✕</button>
              </div>
            ))}
          </div>
        </details>
      )}
      {error && <span className="calc-error" role="alert">{error}</span>}
    </>
  );
}

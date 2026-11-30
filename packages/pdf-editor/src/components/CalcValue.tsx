import { useCalcValue } from '../calcLive';

/** The live result of a calculated Inkvero field, shown in its placeholder box (ObjView). */
export function CalcValue({ name }: { name: string | undefined }) {
  const v = useCalcValue(name);
  return v ? <b title="Calculated value"> = {v}</b> : null;
}

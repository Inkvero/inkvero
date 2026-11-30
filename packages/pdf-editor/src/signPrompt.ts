// One "Download signed" question at a time, answered by components/SignDialog.tsx (the pattern of passwordPrompt.ts).
// The answer (certificate file bytes and password) goes straight to the caller (actions.ts -> signActions.ts),
// which uses it for one signing call and drops it. Nothing here keeps it.

export type SignCorner = 'tl' | 'tr' | 'bl' | 'br';
export type SignPlace =
  | { kind: 'none' }
  /** `page`: 1-based page number of the document. */
  | { kind: 'corner'; page: number; corner: SignCorner }
  /** The place (and picture) of the selected image object `id`. */
  | { kind: 'picture'; id: string };

export interface SignRequest {
  name: string;
  pages: number;
  /** 1-based number of the page in view (the default for "Show on page"). */
  cur: number;
  /** The selected image object (a placed picture signature) and its 1-based page number, if one is selected. */
  picture: { id: string; page: number } | null;
}
export interface SignAnswer {
  p12: Uint8Array;
  password: string;
  reason: string;
  location: string;
  place: SignPlace;
}

let current: { req: SignRequest & { id: number }; resolve: (a: SignAnswer | null) => void } | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const subscribeSign = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const signRequest = (): (SignRequest & { id: number }) | null => current?.req ?? null;

/** Ask; resolves with the answer, or null on Cancel. A question still open is cancelled. */
export function askSign(req: SignRequest): Promise<SignAnswer | null> {
  current?.resolve(null);
  return new Promise((resolve) => {
    current = { req: { ...req, id: ++seq }, resolve };
    emit();
  });
}

export function answerSign(a: SignAnswer | null) {
  const c = current;
  current = null;
  emit();
  c?.resolve(a);
}

// One password question at a time, answered by components/PasswordDialog.tsx. The answer goes straight to the
// caller (crypt.ts via actions.ts) and is never stored.

export type PasswordRequest =
  /** Opening `name` needs a password; `wrong`: the previous attempt did not fit. */
  | { mode: 'open'; name: string; wrong: boolean }
  /** Download `name` encrypted. `was`: how the document's own file was protected, if it was. */
  | { mode: 'protect'; name: string; was?: 'password' | 'restrictions' };

let current: { req: PasswordRequest & { id: number }; resolve: (pw: string | null) => void } | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const subscribePassword = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** The open question; `id` changes with every question, even an identical repeat. */
export const passwordRequest = (): (PasswordRequest & { id: number }) | null => current?.req ?? null;

/** Ask; resolves with the password, or null on Cancel. A question still open is cancelled. */
export function askPassword(req: PasswordRequest): Promise<string | null> {
  current?.resolve(null);
  return new Promise((resolve) => {
    current = { req: { ...req, id: ++seq }, resolve };
    emit();
  });
}

export function answerPassword(pw: string | null) {
  const c = current;
  current = null;
  emit();
  c?.resolve(pw);
}

/** What the saved copy will be, for a document that came from an encrypted file. */
export const protectedNote = (was: 'password' | 'restrictions') => was === 'password'
  ? 'This document was password-protected; the saved copy will not be unless you set a password.'
  : 'This document was encrypted with usage restrictions; the saved copy has none and opens without a password unless you set one.';

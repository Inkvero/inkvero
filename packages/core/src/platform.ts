/** Keyboard labels for tooltips: the Command key on Apple devices, Ctrl elsewhere. */
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD: string = mac ? '⌘' : 'Ctrl+';
export const SHIFT_MOD: string = mac ? '⇧⌘' : 'Ctrl+Shift+';
/** Find & replace: macOS keeps ⌘H for "Hide", so Macs are told about Control. */
export const REPLACE_KEY: string = mac ? '⌃H' : 'Ctrl+H';

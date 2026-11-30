// Page-range text ("1-3, 7, 10-") <-> sorted page numbers. Pure; no DOM, no store.

/** Parse 1-based page ranges: `N`, `A-B`, `A-` (to the end), `-B` (from the start), `all`, separated by commas.
 *  Spaces are free. Returns sorted unique page numbers, or `{ error }` saying what is wrong. */
export function checkPageRanges(text: string, count: number): { pages: number[] } | { error: string } {
  const src = text.replace(/[‐-―−]/g, '-').trim(); // typographic dashes
  if (!src) return { error: 'Enter the pages to save, for example 1-3, 7.' };
  const hint = 'Use page numbers and ranges such as 1-3, 7, 10-.';
  const out = new Set<number>();
  for (const raw of src.split(/[,;]/)) {
    const t = raw.trim().replace(/\s*-\s*/g, '-');
    let a: number, b: number;
    let m: RegExpExecArray | null;
    if (/^all$/i.test(t)) { a = 1; b = count; }
    else if ((m = /^(\d+)$/.exec(t))) { a = b = +m[1]; }
    else if ((m = /^(\d*)-(\d*)$/.exec(t)) && (m[1] || m[2])) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : count; }
    else return { error: t ? `"${raw.trim()}" is not a page or range. ${hint}` : `There is an empty item in the list. ${hint}` };
    if (a < 1 || b < 1 || a > count || b > count) return { error: `This document has ${count === 1 ? '1 page' : `${count} pages`}.` };
    if (a > b) return { error: `"${t}" runs backwards. Write it as ${b}-${a}.` };
    for (let i = a; i <= b; i++) out.add(i);
  }
  return { pages: [...out].sort((x, y) => x - y) };
}

/** Sorted unique 1-based page numbers, or null when the text is invalid, out of range or selects nothing. */
export function parsePageRanges(text: string, count: number): number[] | null {
  const r = checkPageRanges(text, count);
  return 'pages' in r && r.pages.length ? r.pages : null;
}

/** Compact form of a set of page numbers: `[2,3,4,5,9]` -> `2-5,9`. */
export function formatPageRanges(nums: number[]): string {
  const s = [...new Set(nums)].sort((x, y) => x - y);
  const parts: string[] = [];
  for (let i = 0; i < s.length;) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(j > i ? `${s[i]}-${s[j]}` : `${s[i]}`);
    i = j + 1;
  }
  return parts.join(',');
}

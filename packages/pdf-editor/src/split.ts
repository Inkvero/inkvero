// Split into several files: which pages go into which file, and what each is called. Pure; no DOM, no store
// (scripts/test-files.mjs). The files are written by fileActions.ts.
import { checkPageRanges, formatPageRanges } from './ranges';
import type { ZipEntry } from './zip';

/** One file of a split: its name inside the ZIP and its pages (1-based document page numbers, ascending). */
export interface SplitPart { name: string; pages: number[] }
export type SplitPlan = { parts: SplitPart[] } | { error: string };

/** A bookmark as far as splitting cares (outline.ts ShownNode fits). `page`: a PageRec id, or null. */
export interface SplitMark { title: string; page: string | null; children: SplitMark[] }

export type SplitSpec =
  | { by: 'parts'; text: string }
  | { by: 'every'; text: string }
  | { by: 'bookmarks'; marks: SplitMark[]; pageIds: string[]; level?: number };

/** Longest bookmark title kept in a file name, in characters. */
const TITLE_MAX = 60;
/** Longest page-range text kept in a file name. */
const RANGE_MAX = 60;

/** `text` made safe as (part of) a file name on any system: no path separators, reserved or control characters,
 *  no leading or trailing dots, at most `max` characters. May be empty. */
export function safeFileName(text: string, max = TITLE_MAX): string {
  const clean = text.normalize('NFC')
    .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ') // controls and bidi overrides
    .replace(/[/\\:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, max).join('').replace(/^[. ]+|[. ]+$/g, '');
}

/** `names` with repeats (ignoring case, as macOS and Windows do) told apart: `a.pdf`, `a-2.pdf`. */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    let out = name;
    for (let n = 2; used.has(out.toLowerCase()); n++) out = `${stem}-${n}${ext}`;
    used.add(out.toLowerCase());
    return out;
  });
}

/** The parts of "1-3; 4-6; 7-": separated by `;` or new lines, each in the syntax of ranges.ts. Blank items are
 *  ignored; parts may overlap. */
export function parseParts(text: string, count: number): { parts: number[][] } | { error: string } {
  const items = text.split(/[;\n]/).map((t) => t.trim()).filter(Boolean);
  if (!items.length) return { error: 'Enter one range per file, for example 1-3; 4-6; 7-.' };
  const parts: number[][] = [];
  for (const [i, item] of items.entries()) {
    const r = checkPageRanges(item, count);
    if ('error' in r) return { error: `File ${i + 1} ("${item}"): ${r.error}` };
    parts.push(r.pages);
  }
  return { parts };
}

/** Consecutive groups of `n` pages; the last may be shorter. */
export function everyN(text: string, count: number): { parts: number[][] } | { error: string } {
  const t = text.trim();
  if (!t) return { error: 'Enter the number of pages per file.' };
  const n = Number(t);
  if (!/^\d+$/.test(t) || n < 1) return { error: 'Pages per file must be a whole number, 1 or more.' };
  if (count < 2) return { error: 'This document has only 1 page: there is nothing to split.' };
  if (n >= count) return { error: `That puts all ${count} pages into one file. Enter ${count - 1} or less.` };
  const parts: number[][] = [];
  for (let a = 1; a <= count; a += n) parts.push(Array.from({ length: Math.min(n, count - a + 1) }, (_, i) => a + i));
  return { parts };
}

/** The deepest level a split can use; the top level is 1. */
export const SPLIT_LEVEL_MAX = 3;
/** How many levels of bookmarks there are, at most SPLIT_LEVEL_MAX (0: no bookmarks). */
export const markLevels = (marks: SplitMark[], max = SPLIT_LEVEL_MAX): number =>
  (!marks.length || max < 1 ? 0 : 1 + Math.max(...marks.map((m) => markLevels(m.children, max - 1))));

/** Where the files of a split at the bookmarks of levels 1 to `level` begin, in page order. A bookmark without a
 *  page of its own (a heading, or its page is gone) starts at the first page found under it; one with none at all is
 *  left out. Of several on one page the first in the outline's order names the file (a parent before its children). */
export function bookmarkStarts(marks: SplitMark[], pageIds: string[], level = 1): { title: string; page: number }[] {
  const num = new Map(pageIds.map((id, i) => [id, i + 1]));
  const first = (m: SplitMark): number | undefined => {
    const own = m.page === null ? undefined : num.get(m.page);
    if (own !== undefined) return own;
    const below = m.children.map(first).filter((n): n is number => n !== undefined);
    return below.length ? Math.min(...below) : undefined;
  };
  const upTo = (ms: SplitMark[], left: number): SplitMark[] =>
    (left < 1 ? [] : ms.flatMap((m) => [m, ...upTo(m.children, left - 1)]));
  const found = upTo(marks, level).flatMap((m) => { const page = first(m); return page === undefined ? [] : [{ title: m.title, page }]; });
  found.sort((a, b) => a.page - b.page); // stable: bookmark order decides on a shared page
  return found.filter((m, i) => i === 0 || m.page !== found[i - 1].page);
}

const run = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** The files a split would produce, or why it cannot be done. `base`: the document name without `.pdf`. */
export function planSplit(spec: SplitSpec, count: number, base: string): SplitPlan {
  if (spec.by === 'bookmarks') {
    const level = spec.level ?? 1;
    const starts = bookmarkStarts(spec.marks, spec.pageIds, level);
    const which = level > 1 ? `bookmarks of levels 1 to ${level}` : 'top-level bookmarks';
    if (!starts.length) return { error: level > 1 ? `None of the ${which} points to a page of this document.` : 'No top-level bookmark points to a page of this document.' };
    // pages before the first bookmark are not lost: they get a file of their own
    if (starts[0].page > 1) starts.unshift({ title: 'Before first bookmark', page: 1 });
    if (starts.length < 2) return { error: `All ${which} start on page 1: there is nothing to split.` };
    const width = Math.max(2, String(starts.length).length);
    return {
      parts: starts.map((s, i) => ({
        name: `${String(i + 1).padStart(width, '0')}-${safeFileName(s.title) || 'Bookmark'}.pdf`,
        pages: run(s.page, i + 1 < starts.length ? starts[i + 1].page - 1 : count),
      })),
    };
  }
  const r = spec.by === 'parts' ? parseParts(spec.text, count) : everyN(spec.text, count);
  if ('error' in r) return r;
  const stem = safeFileName(base, 100) || 'document';
  const names = uniqueNames(r.parts.map((pages, i) => {
    const range = formatPageRanges(pages);
    return `${stem}-${range.length > RANGE_MAX ? `part-${i + 1}` : range}.pdf`;
  }));
  return { parts: r.parts.map((pages, i) => ({ name: names[i], pages })) };
}

/** Page numbers 1..count that are in no part. */
export function pagesLeftOut(parts: SplitPart[], count: number): number[] {
  const used = new Set(parts.flatMap((p) => p.pages));
  return run(1, count).filter((n) => !used.has(n));
}

/** Write every part with `build` (given the PageRec ids of its pages). `step` is called before each file and says
 *  whether to go on; null when it said no. */
export async function writeSplit(
  parts: SplitPart[], pageIds: string[], build: (only: string[]) => Promise<Uint8Array>,
  step: (index: number) => Promise<boolean> = async () => true,
): Promise<ZipEntry[] | null> {
  const out: ZipEntry[] = [];
  for (const [i, part] of parts.entries()) {
    if (!await step(i)) return null;
    out.push({ name: part.name, bytes: await build(part.pages.map((n) => pageIds[n - 1])) });
  }
  return out;
}

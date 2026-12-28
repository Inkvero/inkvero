// Every text the viewer shows or speaks, with its English default. The host passes its own through the `labels`
// prop; a missing or unusable one falls back to the default. This is the only source file of the viewer that holds
// words (scripts/test-labels.mjs checks the others).

/**
 * The texts of `<PdfViewer>`. Pass any of them through the `labels` prop; the rest stay English.
 *
 * Texts with a number or a name in them are functions. Numbers are plain numbers (pages and hits count from 1), so
 * plurals and number formats are the host's. A `shortcut` is the key combination: `⌘` and the key on Apple devices,
 * `ctrlKey` and the key elsewhere. A function that throws or returns anything but a non-empty string falls back to
 * the default. Texts are shown as plain text, never as HTML.
 */
export interface ViewerLabels {
  /** Accessible name of the toolbar. */
  toolbar: string;
  /** Accessible name of the sidebar button. */
  sidebar: string;
  /** Tooltip of the sidebar button while the sidebar is closed. */
  showSidebar: string;
  /** Tooltip of the sidebar button while the sidebar is open. */
  hideSidebar: string;
  /** Accessible name of the zoom-out button. */
  zoomOut: string;
  /** Accessible name of the zoom-in button. */
  zoomIn: string;
  /** Accessible name of the fit-width button. */
  fitWidth: string;
  /** Tooltip of the zoom-out button. */
  zoomOutTitle: (shortcut: string) => string;
  /** Tooltip of the zoom-in button. */
  zoomInTitle: (shortcut: string) => string;
  /** Tooltip of the fit-width button. */
  fitWidthTitle: (shortcut: string) => string;
  /** Text (and so the accessible name) of the zoom button; `percent` is the zoom in percent, rounded. */
  zoomPercent: (percent: number) => string;
  /** Tooltip of the zoom button. */
  zoomResetTitle: string;
  /** Accessible name of the print button. */
  print: string;
  /** Accessible name of the download button. */
  download: string;
  /** Tooltip of the print button. */
  printTitle: (shortcut: string) => string;
  /** Tooltip of the download button. */
  downloadTitle: (shortcut: string) => string;
  /** The modifier key in shortcuts on systems other than Apple's, put before the key. */
  ctrlKey: string;
  /** Accessible name and tooltip of the previous-page button. */
  previousPage: string;
  /** Accessible name and tooltip of the next-page button. */
  nextPage: string;
  /** Accessible name of the page-number field. */
  pageNumber: string;
  /** Tooltip of the page-number field. */
  pageNumberTitle: string;
  /** After the page-number field; `total` is the number of pages. */
  pageCount: (total: number) => string;
  /** Placeholder and accessible name of the search field. */
  search: string;
  /** Tooltip of the search field. */
  searchTitle: (shortcut: string) => string;
  /** Announced while a search runs. */
  searching: string;
  /** Announced after a search with matches; `current` is the shown match (from 1), `total` the number of matches. */
  searchStatus: (current: number, total: number) => string;
  /** Announced after a search without a match. */
  noMatches: string;
  /** Accessible name of the previous-match button. */
  previousMatch: string;
  /** Tooltip of the previous-match button. */
  previousMatchTitle: string;
  /** Accessible name of the next-match button. */
  nextMatch: string;
  /** Tooltip of the next-match button. */
  nextMatchTitle: string;
  /** Accessible name of the clear-search button. */
  clearSearch: string;
  /** Tooltip of the clear-search button. */
  clearSearchTitle: string;
  /** Accessible name of the page area while no document is open. */
  document: string;
  /** Shown when there is no document. */
  noDocument: string;
  /** Announced while a document opens; `name` is its file name. */
  opening: (name: string) => string;
  /** Shown after the password prompt was cancelled; `name` is the file name. */
  locked: (name: string) => string;
  /** The file name when the input carries none (shown, and the name of a download). */
  untitled: string;
  /** Tooltip of a link to another place in the document. */
  linkToPlace: string;
  /** Accessible name and heading of the password prompt. */
  passwordRequired: string;
  /** Text of the password prompt; `name` is the file name. Its first occurrence in the text is set in bold. */
  passwordMessage: (name: string) => string;
  /** Label of the password field. */
  password: string;
  /** Announced after a wrong password. */
  passwordWrong: string;
  /** The password prompt's cancel button. */
  cancel: string;
  /** The password prompt's open button. */
  open: string;
  /** Accessible name of the sidebar. */
  sidebarRegion: string;
  /** Accessible name of the sidebar's tab list. */
  sidebarViews: string;
  /** Tab of the thumbnails, and the name of their list. */
  pages: string;
  /** Tab of the bookmarks, and the name of their tree. */
  bookmarks: string;
  /** Tab of the comments, and the name of their list. */
  comments: string;
  /** Accessible name of a thumbnail; `page` counts from 1. */
  thumbnail: (page: number) => string;
  /** The number under a thumbnail; `page` counts from 1. */
  thumbnailNumber: (page: number) => string;
  /** Shown while the bookmarks are read. */
  readingBookmarks: string;
  /** Shown when the document has no bookmarks. */
  noBookmarks: string;
  /** Shown while the comments are read. */
  readingComments: string;
  /** Shown when the document has no comments. */
  noComments: string;
  /** Heading over the comments of a page; `page` counts from 1. */
  commentsPage: (page: number) => string;
  /** Placeholder and accessible name of the comments filter. */
  searchComments: string;
  /** Over the comments list; `count` is the number of comments and mark-ups (replies not counted, never 0). */
  commentCount: (count: number) => string;
  /** Shown when the comments filter matches nothing. */
  noCommentMatches: string;
  /** A comment's date; `time` is in milliseconds since 1970. Default: the browser's locale. */
  commentDate: (time: number) => string;
  /** Kind of a comment (sticky note). */
  kindNote: string;
  /** Kind of a comment (text box). */
  kindTextBox: string;
  /** Kind of a comment (highlight). */
  kindHighlight: string;
  /** Kind of a comment (underline). */
  kindUnderline: string;
  /** Kind of a comment (strikeout). */
  kindStrikeout: string;
  /** Kind of a comment (squiggly underline). */
  kindSquiggly: string;
  /** Kind of a comment (rectangle). */
  kindRectangle: string;
  /** Kind of a comment (ellipse). */
  kindEllipse: string;
  /** Kind of a comment (line). */
  kindLine: string;
  /** Kind of a comment (freehand drawing). */
  kindDrawing: string;
  /** Kind of a comment (polygon). */
  kindPolygon: string;
  /** Kind of a comment (polyline). */
  kindPolyline: string;
  /** Kind of a comment (stamp). */
  kindStamp: string;
  /** Kind of a comment (insertion mark). */
  kindInsert: string;
  /** Kind of a comment (file attachment). */
  kindAttachment: string;
  /** Kind of a comment (sound). */
  kindSound: string;
  /** Error: the address answered with an HTTP error; `address` is the URL as given, `status` the HTTP status. */
  errorHttp: (address: string, status: number) => string;
  /** Error: `file` is of no supported type. */
  errorInput: string;
  /** Error: pdf.js could not read the file; `name` is the file name, `reason` pdf.js's own text. */
  errorUnreadable: (name: string, reason: string) => string;
  /** Error: any other failure; `reason` is the text of what was thrown (the browser's own text for a network failure). */
  errorOther: (reason: string) => string;
  /** Error (to `onError` only): the print preview did not load. */
  errorPrintNotLoaded: string;
  /** Error (to `onError` only): the browser refused to print. */
  errorPrintBlocked: string;
  /** Error (to `onError` only): a page could not be drawn; `page` counts from 1. */
  errorRender: (page: number) => string;
  /** Title of the hidden frame used for printing. */
  printFrame: string;
}

/** The English texts the viewer shows when no `labels` are given. */
export const defaultViewerLabels: Readonly<ViewerLabels> = Object.freeze({
  toolbar: 'Viewer',
  sidebar: 'Sidebar',
  showSidebar: 'Show the sidebar',
  hideSidebar: 'Hide the sidebar',
  zoomOut: 'Zoom out',
  zoomIn: 'Zoom in',
  fitWidth: 'Fit width',
  zoomOutTitle: (shortcut: string) => `Zoom out (${shortcut})`,
  zoomInTitle: (shortcut: string) => `Zoom in (${shortcut})`,
  fitWidthTitle: (shortcut: string) => `Fit width (${shortcut})`,
  zoomPercent: (percent: number) => `${percent}%`,
  zoomResetTitle: 'Zoom to 100%',
  print: 'Print',
  download: 'Download',
  printTitle: (shortcut: string) => `Print (${shortcut})`,
  downloadTitle: (shortcut: string) => `Download (${shortcut})`,
  ctrlKey: 'Ctrl+',
  previousPage: 'Previous page',
  nextPage: 'Next page',
  pageNumber: 'Page number',
  pageNumberTitle: 'Go to page',
  pageCount: (total: number) => `/ ${total}`,
  search: 'Search text',
  searchTitle: (shortcut: string) => `Search the document (${shortcut}), Enter to run`,
  searching: 'Searching…',
  searchStatus: (current: number, total: number) => `${current} of ${total}`,
  noMatches: 'No matches',
  previousMatch: 'Previous match',
  previousMatchTitle: 'Previous match (Shift+Enter)',
  nextMatch: 'Next match',
  nextMatchTitle: 'Next match (Enter)',
  clearSearch: 'Clear search',
  clearSearchTitle: 'Clear search (Esc)',
  document: 'Document',
  noDocument: 'No document.',
  opening: (name: string) => `Opening ${name}…`,
  locked: (name: string) => `"${name}" is password-protected.`,
  untitled: 'document.pdf',
  linkToPlace: 'Go to the linked place',
  passwordRequired: 'Password required',
  passwordMessage: (name: string) => `${name} is password-protected. Enter its password to open it.`,
  password: 'Password',
  passwordWrong: 'That password is not right. Try again.',
  cancel: 'Cancel',
  open: 'Open',
  sidebarRegion: 'Document outline',
  sidebarViews: 'Sidebar view',
  pages: 'Pages',
  bookmarks: 'Bookmarks',
  comments: 'Comments',
  thumbnail: (page: number) => `Page ${page}`,
  thumbnailNumber: (page: number) => String(page),
  readingBookmarks: 'Reading bookmarks…',
  noBookmarks: 'This document has no bookmarks.',
  readingComments: 'Reading comments…',
  noComments: 'This document has no comments.',
  commentsPage: (page: number) => `Page ${page}`,
  searchComments: 'Search comments',
  commentCount: (count: number) => `${count} comment${count === 1 ? '' : 's'} and mark-ups`,
  noCommentMatches: 'No comment matches.',
  commentDate: (time: number) => new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }),
  kindNote: 'Note',
  kindTextBox: 'Text box',
  kindHighlight: 'Highlight',
  kindUnderline: 'Underline',
  kindStrikeout: 'Strikeout',
  kindSquiggly: 'Squiggly',
  kindRectangle: 'Rectangle',
  kindEllipse: 'Ellipse',
  kindLine: 'Line',
  kindDrawing: 'Drawing',
  kindPolygon: 'Polygon',
  kindPolyline: 'Polyline',
  kindStamp: 'Stamp',
  kindInsert: 'Insert',
  kindAttachment: 'Attachment',
  kindSound: 'Sound',
  errorHttp: (address: string, status: number) => `Could not load ${address} (HTTP ${status}).`,
  errorInput: 'Unsupported document input.',
  errorUnreadable: (name: string, reason: string) => `Could not read "${name}" as a PDF (${reason}).`,
  errorOther: (reason: string) => reason,
  errorPrintNotLoaded: 'The print preview did not load. Download the PDF and print it instead.',
  errorPrintBlocked: 'This browser blocked printing. Download the PDF and print it instead.',
  errorRender: (page: number) => `Page ${page} could not be shown.`,
  printFrame: 'Print',
});

/** The labels a component reads: every key present, each value usable. */
export type ResolvedLabels = Readonly<ViewerLabels>;

const usable = (v: unknown): v is string => typeof v === 'string' && /\S/.test(v);

/** The complete labels for a `labels` prop: the host's text where it is usable, the default otherwise. For a function
 *  key: the host's function's result when it is a non-empty string, otherwise (not a function, throws, returns
 *  anything else) the default function's result. */
export function resolveLabels(partial: Partial<ViewerLabels> | null | undefined): ResolvedLabels {
  if (!partial || typeof partial !== 'object') return defaultViewerLabels;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(defaultViewerLabels) as (keyof ViewerLabels)[]) {
    const fallback = defaultViewerLabels[key];
    const given: unknown = (partial as Record<string, unknown>)[key];
    if (typeof fallback === 'function') {
      out[key] = typeof given !== 'function' ? fallback : (...args: unknown[]) => {
        try {
          const text: unknown = (given as (...a: unknown[]) => unknown)(...args);
          if (usable(text)) return text;
        } catch { /* the default below */ }
        return (fallback as (...a: unknown[]) => string)(...args);
      };
    } else {
      out[key] = usable(given) ? given : fallback;
    }
  }
  return out as unknown as ResolvedLabels;
}

/** The keys of the keyboard shortcuts shown in tooltips (after the modifier). */
export const SHORTCUT_KEYS = Object.freeze({ zoomOut: '−', zoomIn: '+', fitWidth: '0', print: 'P', download: 'S', search: 'F' });

/** The keys of the comment kinds. */
export type CommentKindKey = { [K in keyof ViewerLabels]: K extends `kind${string}` ? K : never }[keyof ViewerLabels];

/** The kind of a comment for each PDF annotation subtype the comments list shows. */
export const COMMENT_KIND_LABELS: Readonly<Record<string, CommentKindKey>> = Object.freeze({
  Text: 'kindNote', FreeText: 'kindTextBox', Highlight: 'kindHighlight', Underline: 'kindUnderline', StrikeOut: 'kindStrikeout',
  Squiggly: 'kindSquiggly', Square: 'kindRectangle', Circle: 'kindEllipse', Line: 'kindLine', Ink: 'kindDrawing', Polygon: 'kindPolygon',
  PolyLine: 'kindPolyline', Stamp: 'kindStamp', Caret: 'kindInsert', FileAttachment: 'kindAttachment', Sound: 'kindSound',
});

/** A stable code for each kind of failure given to `onError`. */
export type ViewerErrorCode = 'LOAD_FAILED' | 'INVALID_PDF' | 'PASSWORD_REQUIRED' | 'PRINT_BLOCKED' | 'RENDER_FAILED';

/** Facts about a failure, closed values only (never free text). A new `reason` value is named in a release note. */
export interface ViewerErrorDetails {
  /** The HTTP status of a failed download (`LOAD_FAILED`). */
  status?: number;
  /** The page that could not be drawn, from 1 (`RENDER_FAILED`). */
  page?: number;
  /** `'input'`: `file` is of no supported type (`LOAD_FAILED`); `'not-loaded'`: the print preview did not load,
   *  `'failed'`: printing failed otherwise (`PRINT_BLOCKED`). */
  reason?: 'input' | 'not-loaded' | 'failed';
}

/**
 * What `onError` receives: an `Error` with a stable `code`, closed `details` and, where something was thrown, the
 * original value in `cause` (pdf.js's exception, the browser's `TypeError`, …). Its `message` is the text the labels
 * give for it (English by default). Its `name` is `"Error"`.
 */
export class ViewerError extends Error {
  readonly code: ViewerErrorCode;
  readonly details: ViewerErrorDetails;
  constructor(code: ViewerErrorCode, message: string, details: ViewerErrorDetails = {}, ...cause: [] | [unknown]) {
    super(message, cause.length ? { cause: cause[0] } : undefined);
    this.code = code;
    this.details = details;
  }
}

/** The internal kinds of failure, each with its code, its text and its details. */
export const ERRORS = {
  http: (l: ResolvedLabels, address: string, status: number, cause: unknown): ViewerError =>
    new ViewerError('LOAD_FAILED', l.errorHttp(address, status), { status }, cause),
  input: (l: ResolvedLabels, cause: unknown): ViewerError => new ViewerError('LOAD_FAILED', l.errorInput, { reason: 'input' }, cause),
  unreadable: (l: ResolvedLabels, name: string, cause: unknown): ViewerError => {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const kind = (cause as { name?: unknown } | null)?.name;
    const code = kind === 'InvalidPDFException' || kind === 'FormatError' ? 'INVALID_PDF' : 'LOAD_FAILED';
    return new ViewerError(code, l.errorUnreadable(name, reason), {}, cause);
  },
  locked: (l: ResolvedLabels, name: string): ViewerError => new ViewerError('PASSWORD_REQUIRED', l.locked(name)),
  load: (l: ResolvedLabels, cause: unknown): ViewerError =>
    new ViewerError('LOAD_FAILED', l.errorOther(cause instanceof Error ? cause.message : String(cause)), {}, cause),
  printNotLoaded: (l: ResolvedLabels, cause: unknown): ViewerError =>
    new ViewerError('PRINT_BLOCKED', l.errorPrintNotLoaded, { reason: 'not-loaded' }, cause),
  printBlocked: (l: ResolvedLabels, cause: unknown): ViewerError => new ViewerError('PRINT_BLOCKED', l.errorPrintBlocked, {}, cause),
  printFailed: (l: ResolvedLabels, cause: unknown): ViewerError =>
    new ViewerError('PRINT_BLOCKED', l.errorOther(cause instanceof Error ? cause.message : String(cause)), { reason: 'failed' }, cause),
  render: (l: ResolvedLabels, page: number, cause: unknown): ViewerError => new ViewerError('RENDER_FAILED', l.errorRender(page), { page }, cause),
};

// The public types of @inkvero/pdf-viewer.
import type { CSSProperties } from 'react';
import type { InkveroAssets } from '@inkvero/core/assets';
import type { PdfInput } from '@inkvero/core/files';
import type { ViewerError, ViewerLabels } from './labels';

export type { InkveroAssets, PdfInput };

/** A zoom factor (1 = 100%), or a fit to the viewer's width or to a whole page. */
export type ViewerZoom = number | 'fit-width' | 'fit-page';

/** The parts of the toolbar. */
export type ToolbarItem = 'sidebar' | 'pages' | 'zoom' | 'search' | 'print' | 'download';

/** The views of the sidebar. */
export type SidebarView = 'thumbnails' | 'bookmarks' | 'comments';

/** The sidebar's state, the same for the built-in button and tabs, the ref and the `sidebarState` prop. */
export interface SidebarState {
  /** True while the sidebar is open (it is drawn while a document is shown). */
  open: boolean;
  /** The view it shows when open. */
  view: SidebarView;
}

/** A document the viewer has opened. */
export interface ViewerDocumentInfo {
  name: string;
  pageCount: number;
  /** The document's title (Info dictionary), when it has one. */
  title?: string;
}

/** The search state, the same for the built-in search box and the ref. */
export interface SearchState {
  /** The query of the current search, as given; '' when there is none. */
  query: string;
  /** The number of matches; 0 while searching, without a match, or without a search. */
  count: number;
  /** The current match, 0-based; -1 when there is none. */
  index: number;
  /** True while the document is being searched. */
  searching: boolean;
}

export interface PdfViewerProps {
  /** The document to show. Without one the viewer shows an empty state. */
  file?: PdfInput | null;
  /** Name for downloads and the title when `file` carries none. Default: from the File or URL. */
  fileName?: string;
  /** Where the pdf.js runtime files are. A string is a base folder. Default `"inkvero/"` relative to the page. */
  assets?: string | InkveroAssets;
  /** Page shown first (1-based). Default 1. */
  initialPage?: number;
  /** Zoom at the start. Default `"fit-width"` (at most 150%). */
  initialZoom?: ViewerZoom;
  /** Show the toolbar (`true`, the default), hide it (`false`), or show only these parts, in this order. */
  toolbar?: boolean | ToolbarItem[];
  /** Show the sidebar open on this view (`true` = thumbnails, the default), or start with it closed (`false`). Read
   *  once, at mount; ignored while `sidebarState` is given. */
  sidebar?: boolean | SidebarView;
  /** The sidebar held by the host (controlled): while this is not `undefined`, the viewer draws exactly this state, and
   *  the built-in button and tabs and `setSidebar()` only ask for a change through `onSidebarChange`. Set back to
   *  `undefined`, the viewer keeps the state last drawn and holds it again itself. */
  sidebarState?: SidebarState;
  /** With `false` the viewer never compiles WebAssembly (pdf.js then uses its JavaScript decoders). Default `true`. */
  webAssembly?: boolean;
  onDocumentLoad?: (info: ViewerDocumentInfo) => void;
  /** The current page changed (1-based). */
  onPageChange?: (page: number) => void;
  /** A failure: loading, printing, a page that could not be drawn, or the password prompt cancelled. The error's
   *  `code` says which; its `message` is the text the labels give for it. */
  onError?: (error: ViewerError) => void;
  /** The search state changed, from the built-in search box or the ref: called once per change, in order. Every
   *  state is reported, also one the screen does not show: a search that finishes within one render may be shown by its
   *  result only, while this still reports the running state first. */
  onSearchChange?: (state: SearchState) => void;
  /** The sidebar changed, from the built-in button or tabs or the ref: called once per change, in order, after the
   *  render that includes it; changes made together are drawn once and still called one by one. With `sidebarState`
   *  it is called at once with each state asked for that differs from the state now (within one task, from the one
   *  asked before), and nothing changes unless the host sets `sidebarState`. Never called at mount, for a document
   *  change or for a change of a prop. */
  onSidebarChange?: (state: SidebarState) => void;
  /** The zoom changed (the mode, or the factor pages are drawn at), from any source: called once per change, after
   *  the change is shown. */
  onZoomChange?: (zoom: ViewerZoom, scale: number) => void;
  /** The viewer's texts, for another language. A missing key shows the English default (`defaultViewerLabels`). */
  labels?: Partial<ViewerLabels>;
  className?: string;
  style?: CSSProperties;
}

/** The imperative handle (`ref`) of <PdfViewer>. */
export interface PdfViewerHandle {
  /** Scroll to a page (1-based). */
  goToPage(page: number): void;
  setZoom(zoom: ViewerZoom): void;
  /** Search the text and show the first match on or after the current page (else the first); resolves with the
   *  number of matches. An empty query clears; a query longer than 1,000 characters finds nothing; a search that is
   *  replaced, cleared or stopped by a new document resolves 0. */
  search(query: string): Promise<number>;
  /** Show the next match (after the last, the first); returns its 0-based index, or -1 without matches. */
  searchNext(): number;
  /** Show the previous match (before the first, the last); returns its 0-based index, or -1 without matches. */
  searchPrevious(): number;
  /** Clear the search, as `search('')`, and empty the built-in search box. */
  clearSearch(): void;
  /** The search state now (also right after `searchNext()` or inside `onSearchChange`). */
  getSearchState(): SearchState;
  /** The sidebar's state now (also right after `setSidebar()` or inside `onSidebarChange`); with `sidebarState`, the
   *  state as last drawn. */
  getSidebar(): SidebarState;
  /** Open the sidebar on its current view (`true`), close it (`false`), or open it on a view. Any other value is
   *  ignored. Works without a document; moves no focus, unless the part that has the focus is removed (then the focus
   *  goes to the pages on a close and to the new tab on a view change). */
  setSidebar(sidebar: boolean | SidebarView): void;
  /** The zoom mode (a factor, or a fit) and the factor pages are drawn at, as shown. */
  getZoom(): { zoom: ViewerZoom; scale: number };
  /** Print the original file. */
  print(): Promise<void>;
  /** Save the original file. */
  download(): void;
  /** The page shown now (1-based; 0 while nothing is open). */
  getCurrentPage(): number;
  getPageCount(): number;
}

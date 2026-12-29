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

/** A document the viewer has opened. */
export interface ViewerDocumentInfo {
  name: string;
  pageCount: number;
  /** The document's title (Info dictionary), when it has one. */
  title?: string;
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
  /** Show the sidebar open on this view (`true` = thumbnails, the default), or start with it closed (`false`). */
  sidebar?: boolean | SidebarView;
  /** With `false` the viewer never compiles WebAssembly (pdf.js then uses its JavaScript decoders). Default `true`. */
  webAssembly?: boolean;
  onDocumentLoad?: (info: ViewerDocumentInfo) => void;
  /** The current page changed (1-based). */
  onPageChange?: (page: number) => void;
  /** A failure: loading, printing, a page that could not be drawn, or the password prompt cancelled. The error's
   *  `code` says which; its `message` is the text the labels give for it. */
  onError?: (error: ViewerError) => void;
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
  /** Search the text and show the first match; resolves with the number of matches. An empty query clears. */
  search(query: string): Promise<number>;
  /** Print the original file. */
  print(): Promise<void>;
  /** Save the original file. */
  download(): void;
  /** The page shown now (1-based; 0 while nothing is open). */
  getCurrentPage(): number;
  getPageCount(): number;
}

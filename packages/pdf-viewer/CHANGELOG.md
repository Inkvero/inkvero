# @inkvero/pdf-viewer

## 0.5.1

### Patch Changes

- 19f30a1: In `'fit-page'`, `onPageChange` and `getCurrentPage()` now give the page of the search match, bookmark or link itself, also when it is low on its page; before, they could give the next page. This applies to every document, also those whose pages are all the same size.
  
  The reason is a fix: in `'fit-page'`, a search match, bookmark or link low on a page that is followed by a page that fits larger (for example an A4 landscape page after A4 portrait pages) could make the page and the zoom alternate without end, with `onPageChange` and `onZoomChange` called about 60 times a second, until the reader scrolled. This happened in the middle of a document as well as at its end. Now, in `'fit-page'`:
  
  - A search match or search step, a bookmark, a link, `goToPage()`, a thumbnail, the page number field or the arrow keys make the page jumped to current and fit it, and it stays current until the reader scrolls, also when the place jumped to is low on its page or at the end of the document. Before, the page under the reading line (about a third down the view), or the last page at the end of the document, became current.
  - The same holds when `'fit-page'` is set just after such a jump, and when the viewer's size changes while the page is held. When the jump was made at a zoom that shows several pages and `'fit-page'` is set at once, `onPageChange` first reports the page that zoom gave, then the page jumped to.
  - A host that waited for `onZoomChange` after such a jump may now get none: the zoom already fits the page jumped to.
  - The arrow keys and `n`/`p` step from the page jumped to: after a match low on page 2, → goes to page 3, where it went to page 4 before.
  - A new search starts from the current page, so after a jump to a place low on its page the first match shown can be another one than before.
  - The page number field, the highlighted thumbnail and the thumbnail list's scroll follow the page jumped to.
  - After the first scroll of 1 px or more, the page under the reading line becomes current again, so a scroll from a place low on a page changes the page and the zoom once. After the search is cleared, a change of the viewer's size can do the same once without a scroll, and then nothing more.
  - The known limit of 0.5.0 stays for scrolling: at the end of a document whose last page is a low strip, a small scroll up and back still changes the current page and the zoom, once per scroll.
  
  `'fit-width'` and fixed zooms are not affected.

## 0.5.0

### Minor Changes

- a792fd8: Drive the viewer's sidebar from your own controls. The `ref` handle gains `getSidebar()` and `setSidebar(true | false | view)`, and the props gain `onSidebarChange` and `sidebarState`, all using the new exported `SidebarState` type (`{ open, view }`). The built-in button and tabs and the handle share one sidebar state. Without `sidebarState` the viewer holds the state and calls `onSidebarChange` once per change, in order, after the render that includes it (changes made together are drawn once). With `sidebarState` the host holds it: the viewer draws exactly that state and calls `onSidebarChange` with each change asked for, from the button, a tab or `setSidebar()`, and changes nothing by itself. Nothing is called at mount, on a document change or when a prop changes. `setSidebar(true)` opens on the current view.
  
  Behaviour changes:
  
  - The thumbnail list keeps the current page in view by scrolling only itself, no longer the page around the viewer.
  - When the sidebar is closed or switched while the focus is inside it, the focus moves to the pages (on a close) or to the new tab (on a view change) instead of being lost.
  - `PdfViewerHandle` and `PdfViewerProps` gain members: a host that implements `PdfViewerHandle` itself (a mock, for example) gets type errors for the new methods.

### Patch Changes

- 640bd71: In `'fit-page'` the zoom fits the current page. On a document with pages of different sizes or orientations (for example a landscape page among portrait ones), scrolling across such a page by wheel, scroll bar or keys, especially to the end of the document or stopping just before the other page became current, could make the zoom switch back and forth many times for about three seconds, with the current page alternating and `onZoomChange` called for every switch. Now each change of the current page to a page with a different fit changes the zoom exactly once, and the page you scrolled to stays current. The place under the reading line (about a third down the view) is kept across that zoom, or the end of the document if you were at the end. Other zooms (`setZoom()` on the ref handle, the toolbar, keyboard shortcuts, Ctrl/Cmd + wheel, a resize of the viewer) keep the reading position as before, and a document opened at `initialPage` shows that page's top as before. `'fit-width'` and fixed zooms are not affected. Known limit: in `'fit-page'`, at the end of a document whose last page is a low strip, far lower than the view, so that the page before it comes to rest at the very end of the scroll, a small scroll up and back changes the current page and the zoom, once per scroll; earlier versions kept still there.
- e6cb2e8: After a jump near the end of a document (`goToPage()`, a search step, or a click on a thumbnail or bookmark), the scroll often stops at the end of its range, so the target cannot be brought to the top. Until now, a zoom made after such a jump kept the reading position, so at a larger zoom the page, place or search match could end up out of view, whether the zoom came from `setZoom()` on the ref handle, the toolbar's Zoom in and Zoom out, Ctrl/Cmd + plus or minus, or Ctrl/Cmd + mouse wheel, in the same moment as the jump or later, and also when zooming out and back in. Now, after a jump that stopped at the document's end, a zoom set in the same moment or later keeps the page, place or match in view until you scroll, make another jump, or open another document. A zoom after you have scrolled keeps the reading position, as before, and so does a zoom after a jump that did not stop at the end. Known limit: calling `setZoom()` with the zoom already shown counts as a zoom, so a later zoom after it keeps the reading position. A second known limit: after two zoom changes in one moment (for example two `setZoom()` calls in a row), or after pinch or Ctrl/Cmd + wheel events that arrive faster than the viewer draws, a later zoom keeps the reading position, not the jump's target.

## 0.4.2

### Patch Changes

- 1e65b73: Fixed: in a fit mode (`"fit-width"` or `"fit-page"`) the zoom follows the viewer's width, for example when the built-in sidebar opens or closes, or when the page around the viewer makes its container wider or narrower. A scroll made in the same moment, by `goToPage()`, a search or a step to the next or previous match, or a click on a thumbnail, bookmark, comment or link, is no longer undone when that new zoom is drawn. The page, place or match it went to now stays in view; before, near the end of the document, it could end up outside the visible area.

## 0.4.1

### Patch Changes

- 3e6874a: Fixed: a scroll made after a zoom change and before the new zoom is drawn is no longer undone, so the known limit noted in 0.4.0 is gone. A hit shown by `search()`, `searchNext()` or `searchPrevious()`, `goToPage()`, a link and a click in the sidebar now keep their place at the new zoom, also when called in the same task as `setZoom()`. `goToPage()` followed by `setZoom()` in one task keeps the page asked for. A Ctrl/⌘ + wheel step that cannot change the zoom (at 25 % or 400 %, or a sideways wheel) no longer switches a fit mode to a fixed zoom, and a later zoom no longer returns to where it was made.
  
  Behaviour changes: in the cases above the view now shows the place asked for instead of the earlier reading place; such a Ctrl/⌘ + wheel step no longer calls `onZoomChange`.

## 0.4.0

### Minor Changes

- 2c760c1: Drive the viewer's search and zoom from your own controls. The `ref` handle gains `searchNext()`, `searchPrevious()`, `clearSearch()`, `getSearchState()` and `getZoom()`, and the props `onSearchChange` (called with `{ query, count, index, searching }` once per change) and `onZoomChange` (called with the zoom mode and the scale once per change, whatever caused it). The built-in search box and the handle share one search state, so either can start a search and the box always shows the current one. Steps wrap at both ends. Without the built-in box, the viewer still announces the search status to screen readers in a visually hidden live region, using the `labels` texts.
  
  Fixed: setting the same file again after clearing it no longer breaks the viewer.
  
  Behaviour changes:
  
  - Ctrl/⌘ F is left to the page and the browser when the viewer shows no built-in search box; the viewer no longer calls `preventDefault` on it then.
  - The built-in box shows a search that was run through the ref, and typing in the box while a search runs cancels that search.
  - A page whose text cannot be read no longer stops the search.
  - A search stopped by a document change resolves `0` instead of rejecting, and `searching` no longer stays on.
  - Queries longer than 1,000 characters find nothing.
  - The match is also scrolled into view horizontally.
  - A hit is scrolled into view at the zoom that is on screen when the scroll is made.
  - `PdfViewerHandle` and `PdfViewerProps` gain members: a host that implements `PdfViewerHandle` itself (a mock, for example) gets type errors for the new methods.
  
  Known limit: when `setZoom` is called and a hit is scrolled to before that zoom is drawn (`search(query)` and `setZoom(zoom)` in one task on pages that were already read, or `setZoom(zoom)` and `searchNext()` or `searchPrevious()` in the same task or the next one), the view returns to the earlier reading place and the hit can be out of view. Calling the step after the zoom is shown (after `onZoomChange`) avoids it.
- 0d09927: Add a `labels` prop: every text the viewer shows or speaks (visible text, tooltips, placeholders, accessible names, announcements, the loading, empty, status and error texts) can now be given by the host, for example in another language. Texts with a number or a name are functions with named arguments. A missing or unusable label shows the English default, so without the prop the viewer shows and announces exactly what it did before. The type `ViewerLabels` (every key) and the English `defaultViewerLabels` are exported. The editor's texts stay English only for now.
  
  `onError` now receives a `ViewerError`: an `Error` with a stable `code` (`LOAD_FAILED`, `INVALID_PDF`, `PASSWORD_REQUIRED`, `PRINT_BLOCKED`, `RENDER_FAILED`), `details` with closed values only (`status`, `page`, `reason`), and the original thrown value in `cause`. Its `message` is the text the labels give, so without labels it is the same message as before, and its `name` is still `"Error"`. `ViewerError` and `ViewerErrorCode` are exported. What an existing `onError` handler can notice:
  
  - `onError` is now also called when the user cancels the password prompt (`PASSWORD_REQUIRED`), so a host that shows every error will show one then.
  - `onError` is now also called, once per page and document, when a page cannot be drawn (`RENDER_FAILED`); the page stays blank as before.
  - Any error thrown while loading used to reach `onError` as it was thrown (a network failure, for example, as the browser's own `TypeError`); it is now a `ViewerError` named `"Error"` with the same message, and the original error is its `cause`.
  - `Object.keys(error)` and `JSON.stringify(error)` now show `code` and `details`, and `error.cause` is set where something was thrown.
  - In the editor, errors from reading a file and from printing now carry an enumerable `code` (`http`, `input`, `print-not-loaded` or `print-blocked`), and `status` for a failed download, visible in its `onError`.

## 0.3.0

No changes in this release.

## 0.2.1

No changes in this release.

## 0.2.0

### Minor Changes

- fe26af0: Add a `webAssembly` prop. With `webAssembly={false}` the component never compiles WebAssembly, so a page under a content security policy without `'wasm-unsafe-eval'` sees no violation; the editor also turns OCR off, because its engine exists only as WebAssembly. The default is `true` and changes nothing. Without WebAssembly, ICC profiles are ignored and CMYK uses the plain conversion, so colours in such documents differ. See "Under a strict content security policy" in the getting-started guide.

## 0.1.1

No changes in this release.

## 0.1.0

Initial release.

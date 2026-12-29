---
"@inkvero/pdf-viewer": minor
---

Drive the viewer's search and zoom from your own controls. The `ref` handle gains `searchNext()`, `searchPrevious()`, `clearSearch()`, `getSearchState()` and `getZoom()`, and the props `onSearchChange` (called with `{ query, count, index, searching }` once per change) and `onZoomChange` (called with the zoom mode and the scale once per change, whatever caused it). The built-in search box and the handle share one search state, so either can start a search and the box always shows the current one. Steps wrap at both ends. Without the built-in box, the viewer still announces the search status to screen readers in a visually hidden live region, using the `labels` texts.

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

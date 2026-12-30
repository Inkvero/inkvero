---
"@inkvero/pdf-viewer": minor
---

Drive the viewer's sidebar from your own controls. The `ref` handle gains `getSidebar()` and `setSidebar(true | false | view)`, and the props gain `onSidebarChange` and `sidebarState`, all using the new exported `SidebarState` type (`{ open, view }`). The built-in button and tabs and the handle share one sidebar state. Without `sidebarState` the viewer holds the state and calls `onSidebarChange` once per change, in order, after the render that includes it (changes made together are drawn once). With `sidebarState` the host holds it: the viewer draws exactly that state and calls `onSidebarChange` with each change asked for, from the button, a tab or `setSidebar()`, and changes nothing by itself. Nothing is called at mount, on a document change or when a prop changes. `setSidebar(true)` opens on the current view.

Behaviour changes:

- The thumbnail list keeps the current page in view by scrolling only itself, no longer the page around the viewer.
- When the sidebar is closed or switched while the focus is inside it, the focus moves to the pages (on a close) or to the new tab (on a view change) instead of being lost.
- `PdfViewerHandle` and `PdfViewerProps` gain members: a host that implements `PdfViewerHandle` itself (a mock, for example) gets type errors for the new methods.

Known limit: in `"fit-page"`, a search on a document whose pages differ in orientation or size can make the zoom change several times before it settles. A host that mirrors `onZoomChange` gets several calls then; the last call matches `getZoom()`.

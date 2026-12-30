---
"@inkvero/pdf-viewer": patch
---

In `'fit-page'` the zoom fits the current page. On a document with pages of different sizes or orientations (for example a landscape page among portrait ones), scrolling across such a page by wheel, scroll bar or keys, especially to the end of the document or stopping just before the other page became current, could make the zoom switch back and forth many times for about three seconds, with the current page alternating and `onZoomChange` called for every switch. Now each change of the current page to a page with a different fit changes the zoom exactly once, and the page you scrolled to stays current. The place under the reading line (about a third down the view) is kept across that zoom, or the end of the document if you were at the end. Other zooms (`setZoom()` on the ref handle, the toolbar, keyboard shortcuts, Ctrl/Cmd + wheel, a resize of the viewer) keep the reading position as before. `'fit-width'` and fixed zooms are not affected.

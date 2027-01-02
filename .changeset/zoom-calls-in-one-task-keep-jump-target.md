---
'@inkvero/pdf-viewer': patch
---

After a jump that stopped at the end of the document (`goToPage()`, a search step, or a click on a thumbnail or bookmark), several zoom changes in one moment now keep the jump's target as a single zoom does: two or more `setZoom()` calls in a row, Ctrl/Cmd + wheel events that come faster than the viewer draws, or a `setZoom()` call made while the viewer is resizing. The target is kept through later zooms until you scroll, make another jump, or open another document. This removes the second known limit noted in 0.5.0.

`onZoomChange` is unchanged: zoom changes made in one task are reported once, with the last factor, as before; the docs now say so.

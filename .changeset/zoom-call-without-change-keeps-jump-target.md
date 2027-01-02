---
'@inkvero/pdf-viewer': patch
---

`setZoom()` with the zoom already shown (the same mode and factor) now changes nothing at all. Until now it scrolled nothing either, but it made the viewer forget the target of a jump that stopped at the end of the document (`goToPage()`, a search step, or a click on a thumbnail or bookmark), so a later zoom kept the reading position and the page, place or match could end up out of view. Now a later zoom shows the target, as it does when no such call was made. This removes the first known limit noted in 0.5.0. A call that changes only the mode (`setZoom()` with the factor shown, from `'fit-width'` or `'fit-page'`) keeps the target too, and reports the new mode once through `onZoomChange`.

Behaviour change: after `setZoom()` with the zoom already shown, a later change of the viewer's width in `'fit-width'` or `'fit-page'` brings back the jump's target, as it does after a call that changes the zoom. Before, it kept the reading position.

---
"@inkvero/pdf-viewer": patch
---

Fixed: a scroll made after a zoom change and before the new zoom is drawn is no longer undone, so the known limit noted in 0.4.0 is gone. A hit shown by `search()`, `searchNext()` or `searchPrevious()`, `goToPage()`, a link and a click in the sidebar now keep their place at the new zoom, also when called in the same task as `setZoom()`. `goToPage()` followed by `setZoom()` in one task keeps the page asked for. A Ctrl/⌘ + wheel step that cannot change the zoom (at 25 % or 400 %, or a sideways wheel) no longer switches a fit mode to a fixed zoom, and a later zoom no longer returns to where it was made.

Behaviour changes: in the cases above the view now shows the place asked for instead of the earlier reading place; such a Ctrl/⌘ + wheel step no longer calls `onZoomChange`.

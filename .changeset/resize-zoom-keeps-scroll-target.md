---
"@inkvero/pdf-viewer": patch
---

Fixed: in a fit mode (`"fit-width"` or `"fit-page"`) the zoom follows the viewer's width, for example when the built-in sidebar opens or closes, or when the page around the viewer makes its container wider or narrower. A scroll made in the same moment, by `goToPage()`, a search or a step to the next or previous match, or a click on a thumbnail, bookmark, comment or link, is no longer undone when that new zoom is drawn. The page, place or match it went to now stays in view; before, near the end of the document, it could end up outside the visible area.

---
'@inkvero/pdf-viewer': patch
---

In `'fit-page'`, at the end of a document whose last page is a low strip (far lower than the view, so that the page before it comes to rest at the very end of the scroll), a small scroll up and back no longer changes the current page and the zoom. This removes the known limit of 0.5.0 and 0.5.1.

- When a scroll up from the end makes the page before the last current, and its zoom leaves the scroll at the very end, that page stays current there while the reading line (about a third down the view) lies on it. `onPageChange` reports that page once, `getCurrentPage()` gives it, and there is no call back to the last page on a small scroll. Before, the last page became current again on the next scroll of 1 px, with a zoom each way.
- The same holds when a search match, bookmark, link or `goToPage()` lands on the page before the last with the scroll at the very end.
- While that page is held, the last page is in view but not current. A scroll up that keeps the reading line on the held page and back down to the end, or End pressed, leaves it current. A scroll that puts the reading line on another page ends the hold, and so does any jump: `goToPage()`, a thumbnail, the page number field or the arrow keys make the last page current and fit it. Before, a jump to the last page from there could do nothing.
- The hold ends when the zoom mode becomes anything other than `'fit-page'`, and when another document is opened.

`'fit-width'` and fixed zooms are not affected, the end of the document included.

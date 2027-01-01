---
'@inkvero/pdf-viewer': patch
---

In `'fit-page'`, `onPageChange` and `getCurrentPage()` now give the page of the search match, bookmark or link itself, also when it is low on its page; before, they could give the next page. This applies to every document, also those whose pages are all the same size.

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

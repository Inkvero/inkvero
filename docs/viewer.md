# Viewer guide

`@inkvero/pdf-viewer` shows a PDF for reading. It is built on PDF.js alone and contains no editing code, no OCR and no fonts, so it stays small. This page describes what your users can do with it and what you can configure; the full props, types and handle are in the [package README](../packages/pdf-viewer/README.md). To set it up, see [Getting started](getting-started.md).

## What users can do

- **Scroll and zoom.** Pages are shown one below the other. Zoom in and out, fit the width (the default, capped at 150%) or the whole page. Ctrl/⌘ + mouse wheel zooms.
- **Page navigation.** Previous / next page and a page number field in the toolbar; ← and → also step through pages.
- **Thumbnails.** The sidebar shows every page; click one to jump to it.
- **Search.** Type a word or phrase and step through the matches. Matching ignores case and treats any run of white space as one space. Text added by OCR in the editor is found too.
- **Select and copy text.** Drag over the document's text to select it; triple-click selects the whole visible line.
- **Bookmarks.** The document's outline (table of contents), if it has one, in the sidebar. Click an entry to jump to its page.
- **Comments.** A list of every comment and mark-up in the document, in page order, with their replies. Click one to jump to it.
- **Links** in the document work: web addresses open in a new tab, links to pages jump there.
- **Print** and **download** the original file.
- **Password-protected files** open after the user enters the password. A file that has only an owner password (restrictions, no open password) opens without asking.

## Keyboard

Shortcuts act only while focus is inside the viewer; nothing is attached to the window, so the host page keeps its own shortcuts.

| Keys | Action |
| --- | --- |
| Ctrl/⌘ F | Search (when the toolbar shows the search box) |
| Ctrl/⌘ +, Ctrl/⌘ −, Ctrl/⌘ 0 | Zoom in, zoom out, fit width |
| Ctrl/⌘ P | Print the original file |
| Ctrl/⌘ S | Download |
| ←, → | Previous, next page |

## What you can configure

- **`file`**: a `File`, `Blob`, `ArrayBuffer`, `Uint8Array`, or a URL to fetch. Without one, an empty state shows.
- **`toolbar`**: show it, hide it, or pick and order its parts: `"sidebar"`, `"pages"`, `"zoom"`, `"search"`, `"print"`, `"download"`.
- **`sidebar`**: start with the sidebar on thumbnails, bookmarks or comments, or closed. It is the start value, read once at mount; a host can also hold the sidebar's state itself with `sidebarState` (see below).
- **`initialPage`** and **`initialZoom`** (a number, `"fit-width"` or `"fit-page"`).
- **Events**: `onDocumentLoad`, `onPageChange`, `onError` (with a stable error code; see [Errors](#errors)).
- **`labels`**: every text the viewer shows or speaks, for another language; see [Texts and languages](#texts-and-languages).
- **Handle** (`ref`): `goToPage`, `setZoom`, `getZoom`, `getSidebar`, `setSidebar`, `search`, `searchNext`, `searchPrevious`, `clearSearch`, `getSearchState`, `print`, `download`, `getCurrentPage`, `getPageCount`. Use it to build your own toolbar with `toolbar={false}`.
- **Theming**: colours are `--inkvero-*` custom properties; see the README's [Theming](../packages/pdf-viewer/README.md#theming) section.

Several viewers can be used on one page; each keeps its own document, zoom, search and sidebar.

### Your own controls

The built-in search box and the handle share one search state. Hide the box with a toolbar list without `"search"`
(for example `toolbar={['pages', 'zoom']}`) and call `search(query)`, `searchNext()`, `searchPrevious()` and
`clearSearch()` from your own field; `onSearchChange` tells you of every change (`{ query, count, index, searching }`),
so you can show "3 of 12" or "No matches". Steps wrap at both ends; a new search shows the first match on or after the
current page; queries over 1,000 characters find nothing. The focus and your page's scroll position never move. The
viewer still announces the search status to screen readers in its own words (the labels), so do not announce it
again. Without the box, Ctrl/⌘ F is left to your page and the browser.

For zoom controls, `getZoom()` gives the mode and the factor pages are drawn at, and `onZoomChange(zoom, scale)` is
called once per change, whatever caused it (the toolbar, `setZoom`, the keys, Ctrl/⌘ + wheel, or a fit mode following
the viewer's size). Several zoom changes made in one task (two `setZoom` calls in a row, say, or wheel events that come
faster than the viewer draws) are reported once, with the last factor. See the [package README](../packages/pdf-viewer/README.md#your-own-search-field) for a full example.

The current page (`onPageChange`, `getCurrentPage()`) is the page under the reading line, about a third down the view.
In `"fit-page"` a jump (a search match, a bookmark, a link, `goToPage`, a thumbnail, the page number field or the arrow
keys) makes the page jumped to current and fits it, also when the place is low on its page, and that page stays current
until the reader scrolls (or, once the search is cleared or the zoom is set again, until the viewer's size changes); the first scroll of 1 px or more goes back to the reading line. A jump followed by a change of
zoom mode can report a page in between before the page jumped to, so treat each `onPageChange` call as "the current page
is now N" rather than counting or logging the calls.

At the end of a document whose last page is low (a strip), the last page becomes current when the scroll reaches the
end. In `"fit-page"`, when a scroll up from there makes the page before it current and that page's zoom leaves the
scroll at the very end, that page stays current while the reading line lies on it. The last page is then in view but not
current, until a scroll moves the reading line off that page (back at the end, the last page is current again) or a jump
goes to the last page (`goToPage`, a thumbnail, the page number field, the arrow keys). In the other zoom modes the last
page is current whenever the scroll is at the end.

For a sidebar button of your own, `getSidebar()` and `setSidebar()` on the handle drive the sidebar, and `onSidebarChange` reports every change; or hold the state in your own code with the controlled `sidebarState` prop. The rules, and two full examples, are in the package README section [Your own sidebar button](../packages/pdf-viewer/README.md#your-own-sidebar-button).

## Texts and languages

Every text the viewer shows or speaks comes from the `labels` prop: visible text, tooltips, placeholders, accessible
names, what screen readers hear announced (loading, search status, a wrong password), the empty, status and error
texts, and texts with a number in them. Pass the keys you want in your language; every key you leave out shows the
English default. Without the prop the viewer shows and announces exactly what it did before.

- `ViewerLabels` is the type with every key, and `defaultViewerLabels` the English texts. Typing a full set as
  `Required<ViewerLabels>` makes a key added in a later version a type error, so nothing stays English unnoticed.
- Texts with a number or a name are functions with named arguments. Numbers are plain numbers (pages and matches
  count from 1): plural forms and number formats are yours. `commentCount` is never called with 0; its English
  default writes `1 comment and mark-ups` for one.
- A `shortcut` argument is the key combination for the platform: `⌘` and the key on Apple devices, your `ctrlKey`
  text and the key elsewhere (`Ctrl+` by default; German keyboards say `Strg+`).
- A missing key, `undefined`, an empty or blank string, a value of the wrong kind, and a function that throws or does
  not return a non-empty string all show the English default for that place.
- Labels are shown as plain text, never as HTML. In `passwordMessage` the first occurrence of the file name in your
  text is set in bold (nothing is bold when your text does not contain the name).
- A new `labels` object shows on the next render everywhere, the open password prompt and the sidebar included. An
  error already given to `onError` keeps its text.
- Keep your `labels` object stable (a constant, or `useMemo`): a new object on each render is resolved again on each
  render. Pass a new object when you want the texts to change.
- What the viewer does not translate: the document's own content (page text, bookmark titles, comment authors and
  texts, link addresses, the file name), what the browser draws itself (the print dialog, the download prompt, the
  clear button of the comments' search field), and a network failure's reason, which is the browser's own text
  (it reaches `errorOther` as its argument, so you can leave it out). Right-to-left layout is not supported yet.
- The editor's texts are English only for now.

<!-- example: packages/pdf-viewer/test/labels-example.tsx -->
```tsx
import { useState, type JSX } from 'react';
import { defaultViewerLabels, PdfViewer, type ViewerError, type ViewerLabels } from '@inkvero/pdf-viewer';

// Every key, typed: a key added in a later version shows up here as a type error.
const all: Required<ViewerLabels> = defaultViewerLabels;

// A few texts in German; every key left out stays English.
const german: Partial<ViewerLabels> = {
  search: 'Text suchen',
  searchStatus: (current, total) => `${current} von ${total}`,
  noMatches: 'Keine Treffer',
  commentCount: (count) => (count === 1 ? '1 Kommentar' : `${count} Kommentare`),
  zoomOutTitle: (shortcut) => `Verkleinern (${shortcut})`,
  ctrlKey: 'Strg+',
  errorHttp: (address, status) => `${address} konnte nicht geladen werden (HTTP ${status}).`,
};

export function Report({ file }: { file: string }): JSX.Element {
  const [problem, setProblem] = useState<string | null>(null);
  const onError = (error: ViewerError) => {
    // the code is stable; the host can show its own words for it
    if (error.code === 'PASSWORD_REQUIRED') setProblem('Die Datei ist geschützt.');
    else if (error.code === 'LOAD_FAILED' && error.details.status === 404) setProblem('Die Datei wurde nicht gefunden.');
    else setProblem(error.message);
  };
  return (
    <div style={{ height: 600 }}>
      {problem && <p role="alert">{problem}</p>}
      <PdfViewer file={file} labels={{ ...all, ...german }} onError={onError} />
    </div>
  );
}
```

### Errors

`onError` receives a `ViewerError`: an `Error` (its `name` is `"Error"`) with a stable `code`, closed `details` and,
where something was thrown, the original value in the standard `cause`. Its `message` is the text the labels give
for it. Show your own words by `code`, without reading the English.

| `code` | When | `details` | Text key |
| --- | --- | --- | --- |
| `LOAD_FAILED` | The address answered with an HTTP error | `status` | `errorHttp` |
| `LOAD_FAILED` | `file` is of no supported type | `reason: 'input'` | `errorInput` |
| `LOAD_FAILED` | Anything else while loading, a network failure included (`cause` is the browser's `TypeError`) | | `errorOther` |
| `LOAD_FAILED` | PDF.js could not open the file for another reason (an unsupported encryption, say) | | `errorUnreadable` |
| `INVALID_PDF` | The bytes are not a PDF PDF.js can read | | `errorUnreadable` |
| `PASSWORD_REQUIRED` | The user cancelled the password prompt (Cancel or Escape) | | `locked` |
| `PRINT_BLOCKED` | The browser refused to print | | `errorPrintBlocked` |
| `PRINT_BLOCKED` | The print preview did not load within 20 seconds | `reason: 'not-loaded'` | `errorPrintNotLoaded` |
| `PRINT_BLOCKED` | Printing failed otherwise | `reason: 'failed'` | `errorOther` |
| `RENDER_FAILED` | A page could not be drawn (reported once per page and document; the page stays blank) | `page` (from 1) | `errorRender` |

`details` holds only these closed values, never free text: `status` (a number), `page` (a number) and `reason`, one
of `'input'`, `'not-loaded'` and `'failed'` (a new value will be named in the release notes). PDF.js's own reason
for an unreadable file is the `reason` argument of `errorUnreadable`, and its exception is in `cause`.

### Every key

Functions are shown with their arguments in braces.

| Key | Arguments | Default (English) | Where |
| --- | --- | --- | --- |
| `toolbar` | text | `Viewer` | Accessible name of the toolbar. |
| `sidebar` | text | `Sidebar` | Accessible name of the sidebar button. |
| `showSidebar` | text | `Show the sidebar` | Tooltip of the sidebar button while the sidebar is closed. |
| `hideSidebar` | text | `Hide the sidebar` | Tooltip of the sidebar button while the sidebar is open. |
| `zoomOut` | text | `Zoom out` | Accessible name of the zoom-out button. |
| `zoomIn` | text | `Zoom in` | Accessible name of the zoom-in button. |
| `fitWidth` | text | `Fit width` | Accessible name of the fit-width button. |
| `zoomOutTitle` | `shortcut` | `Zoom out ({shortcut})` | Tooltip of the zoom-out button. |
| `zoomInTitle` | `shortcut` | `Zoom in ({shortcut})` | Tooltip of the zoom-in button. |
| `fitWidthTitle` | `shortcut` | `Fit width ({shortcut})` | Tooltip of the fit-width button. |
| `zoomPercent` | `percent` | `{percent}%` | Text (and so the accessible name) of the zoom button; `percent` is the zoom in percent, rounded. |
| `zoomResetTitle` | text | `Zoom to 100%` | Tooltip of the zoom button. |
| `print` | text | `Print` | Accessible name of the print button. |
| `download` | text | `Download` | Accessible name of the download button. |
| `printTitle` | `shortcut` | `Print ({shortcut})` | Tooltip of the print button. |
| `downloadTitle` | `shortcut` | `Download ({shortcut})` | Tooltip of the download button. |
| `ctrlKey` | text | `Ctrl+` | The modifier key in shortcuts on systems other than Apple's, put before the key. |
| `previousPage` | text | `Previous page` | Accessible name and tooltip of the previous-page button. |
| `nextPage` | text | `Next page` | Accessible name and tooltip of the next-page button. |
| `pageNumber` | text | `Page number` | Accessible name of the page-number field. |
| `pageNumberTitle` | text | `Go to page` | Tooltip of the page-number field. |
| `pageCount` | `total` | `/ {total}` | After the page-number field; `total` is the number of pages. |
| `search` | text | `Search text` | Placeholder and accessible name of the search field. |
| `searchTitle` | `shortcut` | `Search the document ({shortcut}), Enter to run` | Tooltip of the search field. |
| `searching` | text | `Searching…` | Announced while a search runs. |
| `searchStatus` | `current, total` | `{current} of {total}` | Announced after a search with matches; `current` is the shown match (from 1), `total` the number of matches. |
| `noMatches` | text | `No matches` | Announced after a search without a match. |
| `previousMatch` | text | `Previous match` | Accessible name of the previous-match button. |
| `previousMatchTitle` | text | `Previous match (Shift+Enter)` | Tooltip of the previous-match button. |
| `nextMatch` | text | `Next match` | Accessible name of the next-match button. |
| `nextMatchTitle` | text | `Next match (Enter)` | Tooltip of the next-match button. |
| `clearSearch` | text | `Clear search` | Accessible name of the clear-search button. |
| `clearSearchTitle` | text | `Clear search (Esc)` | Tooltip of the clear-search button. |
| `document` | text | `Document` | Accessible name of the page area while no document is open. |
| `noDocument` | text | `No document.` | Shown when there is no document. |
| `opening` | `name` | `Opening {name}…` | Announced while a document opens; `name` is its file name. |
| `locked` | `name` | `"{name}" is password-protected.` | Shown after the password prompt was cancelled; `name` is the file name. |
| `untitled` | text | `document.pdf` | The file name when the input carries none (shown, and the name of a download). |
| `linkToPlace` | text | `Go to the linked place` | Tooltip of a link to another place in the document. |
| `passwordRequired` | text | `Password required` | Accessible name and heading of the password prompt. |
| `passwordMessage` | `name` | `{name} is password-protected. Enter its password to open it.` | Text of the password prompt; `name` is the file name. Its first occurrence in the text is set in bold. |
| `password` | text | `Password` | Label of the password field. |
| `passwordWrong` | text | `That password is not right. Try again.` | Announced after a wrong password. |
| `cancel` | text | `Cancel` | The password prompt's cancel button. |
| `open` | text | `Open` | The password prompt's open button. |
| `sidebarRegion` | text | `Document outline` | Accessible name of the sidebar. |
| `sidebarViews` | text | `Sidebar view` | Accessible name of the sidebar's tab list. |
| `pages` | text | `Pages` | Tab of the thumbnails, and the name of their list. |
| `bookmarks` | text | `Bookmarks` | Tab of the bookmarks, and the name of their tree. |
| `comments` | text | `Comments` | Tab of the comments, and the name of their list. |
| `thumbnail` | `page` | `Page {page}` | Accessible name of a thumbnail; `page` counts from 1. |
| `thumbnailNumber` | `page` | `{page}` | The number under a thumbnail; `page` counts from 1. |
| `readingBookmarks` | text | `Reading bookmarks…` | Shown while the bookmarks are read. |
| `noBookmarks` | text | `This document has no bookmarks.` | Shown when the document has no bookmarks. |
| `readingComments` | text | `Reading comments…` | Shown while the comments are read. |
| `noComments` | text | `This document has no comments.` | Shown when the document has no comments. |
| `commentsPage` | `page` | `Page {page}` | Heading over the comments of a page; `page` counts from 1. |
| `searchComments` | text | `Search comments` | Placeholder and accessible name of the comments filter. |
| `commentCount` | `count` | `{count} comments and mark-ups` | Over the comments list; `count` is the number of comments and mark-ups (replies not counted, never 0). |
| `noCommentMatches` | text | `No comment matches.` | Shown when the comments filter matches nothing. |
| `commentDate` | `time` | the date in the browser’s locale, such as `Dec 3, 2026` | A comment's date; `time` is in milliseconds since 1970. Default: the browser's locale. |
| `kindNote` | text | `Note` | Kind of a comment (sticky note). |
| `kindTextBox` | text | `Text box` | Kind of a comment (text box). |
| `kindHighlight` | text | `Highlight` | Kind of a comment (highlight). |
| `kindUnderline` | text | `Underline` | Kind of a comment (underline). |
| `kindStrikeout` | text | `Strikeout` | Kind of a comment (strikeout). |
| `kindSquiggly` | text | `Squiggly` | Kind of a comment (squiggly underline). |
| `kindRectangle` | text | `Rectangle` | Kind of a comment (rectangle). |
| `kindEllipse` | text | `Ellipse` | Kind of a comment (ellipse). |
| `kindLine` | text | `Line` | Kind of a comment (line). |
| `kindDrawing` | text | `Drawing` | Kind of a comment (freehand drawing). |
| `kindPolygon` | text | `Polygon` | Kind of a comment (polygon). |
| `kindPolyline` | text | `Polyline` | Kind of a comment (polyline). |
| `kindStamp` | text | `Stamp` | Kind of a comment (stamp). |
| `kindInsert` | text | `Insert` | Kind of a comment (insertion mark). |
| `kindAttachment` | text | `Attachment` | Kind of a comment (file attachment). |
| `kindSound` | text | `Sound` | Kind of a comment (sound). |
| `errorHttp` | `address, status` | `Could not load {address} (HTTP {status}).` | Error: the address answered with an HTTP error; `address` is the URL as given, `status` the HTTP status. |
| `errorInput` | text | `Unsupported document input.` | Error: `file` is of no supported type. |
| `errorUnreadable` | `name, reason` | `Could not read "{name}" as a PDF ({reason}).` | Error: pdf.js could not read the file; `name` is the file name, `reason` pdf.js's own text. |
| `errorOther` | `reason` | `{reason}` | Error: any other failure; `reason` is the text of what was thrown (the browser's own text for a network failure). |
| `errorPrintNotLoaded` | text | `The print preview did not load. Download the PDF and print it instead.` | Error (to `onError` only): the print preview did not load. |
| `errorPrintBlocked` | text | `This browser blocked printing. Download the PDF and print it instead.` | Error (to `onError` only): the browser refused to print. |
| `errorRender` | `page` | `Page {page} could not be shown.` | Error (to `onError` only): a page could not be drawn; `page` counts from 1. |
| `printFrame` | text | `Print` | Title of the hidden frame used for printing. |

## Things to know

- The file never leaves the browser. The viewer reads it from what you pass and draws it locally. A URL is fetched by the browser from wherever it points.
- Print and download use the original bytes. Printing goes through the browser's own PDF viewer in a hidden frame; where the browser has none or blocks it, `onError` is called with the code `PRINT_BLOCKED` and a message suggesting a download.
- Form fields and annotations are shown as the PDF draws them. The viewer does not fill forms or change the file; use the [editor](editor.md) for that.
- A document's own scripts are never run.
- Search match boxes are approximated from the width of each text item, so a highlight can be slightly off on unusually spaced text.
- Verified in desktop Chrome. Safari and Firefox are expected to work but have not been verified yet. See [Known limits](known-limits.md#browsers-and-devices).

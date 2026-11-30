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
| Ctrl/⌘ F | Search |
| Ctrl/⌘ +, Ctrl/⌘ −, Ctrl/⌘ 0 | Zoom in, zoom out, fit width |
| Ctrl/⌘ P | Print the original file |
| Ctrl/⌘ S | Download |
| ←, → | Previous, next page |

## What you can configure

- **`file`**: a `File`, `Blob`, `ArrayBuffer`, `Uint8Array`, or a URL to fetch. Without one, an empty state shows.
- **`toolbar`**: show it, hide it, or pick and order its parts: `"sidebar"`, `"pages"`, `"zoom"`, `"search"`, `"print"`, `"download"`.
- **`sidebar`**: start with the sidebar on thumbnails, bookmarks or comments, or closed.
- **`initialPage`** and **`initialZoom`** (a number, `"fit-width"` or `"fit-page"`).
- **Events**: `onDocumentLoad`, `onPageChange`, `onError`.
- **Handle** (`ref`): `goToPage`, `setZoom`, `search`, `print`, `download`, `getCurrentPage`, `getPageCount`. Use it to build your own toolbar with `toolbar={false}`.
- **Theming**: colours are `--inkvero-*` custom properties; see the README's [Theming](../packages/pdf-viewer/README.md#theming) section.

Several viewers can be used on one page; each keeps its own document, zoom, search and sidebar.

## Things to know

- The file never leaves the browser. The viewer reads it from what you pass and draws it locally. A URL is fetched by the browser from wherever it points.
- Print and download use the original bytes. Printing goes through the browser's own PDF viewer in a hidden frame; where the browser has none or blocks it, `onError` is called with a message suggesting a download.
- Form fields and annotations are shown as the PDF draws them. The viewer does not fill forms or change the file; use the [editor](editor.md) for that.
- A document's own scripts are never run.
- Search match boxes are approximated from the width of each text item, so a highlight can be slightly off on unusually spaced text.
- Verified in desktop Chrome. Safari and Firefox are expected to work but have not been verified yet. See [Known limits](known-limits.md#browsers-and-devices).

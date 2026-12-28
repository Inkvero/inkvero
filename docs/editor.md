# Editor guide

`@inkvero/pdf-editor` is a complete PDF editor in one React component. This page is a tour of what your users can do with it, organised by the editor's tabs and menus. Every feature is described in full in [Features](features.md), and what it does not do in [Known limits](known-limits.md). The props and events are in the [package README](../packages/pdf-editor/README.md).

## The layout

- **Top bar**: open, new, add PDF, undo / redo, search, zoom, and the **Download ▾** menu (download, download with password, download signed, download reduced size, export as images), print. A *Signed* chip appears beside the file name when the file carries digital signatures.
- **Palette** with tabs for the tools: selecting, inserting, annotating, pages.
- **Properties bar** for the selected object: font, size, colour, stroke, line spacing, calculation and so on.
- **Side panel** with three views: page thumbnails, bookmarks, comments. On narrow screens it becomes a drawer.

## Working with documents

- **Open** a PDF or an image (JPEG, PNG, WebP, GIF, BMP: each image becomes a page), or start a **new** blank A4 or Letter document.
- **Add PDF** appends another PDF's pages (or images). Form fields of the added PDF stay fillable.
- **Download** saves the edited file. Further options in **Download ▾**: with a password, signed with a certificate, reduced in size, or as PNG / JPEG images.
- **Extract** saves a range of pages as a new PDF, or splits the document into several files in a ZIP.
- Unsaved work is kept in the browser and offered again after a reload or crash.

## Editing pages

On the **Pages** tab:

- Rotate, delete, insert a blank page, crop and reset the crop; drag thumbnails to reorder.
- **Deskew** straightens a tilted scan: detected automatically, set with a slider, or by drawing along a line of text.
- **Page numbers, headers and footers**, and a **watermark** (text or picture), with a live preview.
- **OCR** recognises the text of scanned pages (English, German), adding an invisible text layer that search and selection can use.

## Adding and changing content

On the **Insert** tab:

- Text, images (also by paste or drop), links, form fields, freehand, whiteout, lines, arrows, rectangles, ellipses, check marks.
- **Signature**: draw, type or import a picture of a signature, and place it. (For a certificate signature, use *Download signed…*.)
- **Redact**: draw boxes over what must be removed, then *Apply*. Read [what redaction removes](known-limits.md#redaction) first.

To change the document's own text:

- **Edit text** turns a line (Alt: a paragraph) into an editable text box in the document's font.
- **Find & replace** (Ctrl+H) with two methods: *Cover* paints over and sets the new text on top; *Rewrite text* changes the page's own text so the old text is gone. Matches in hidden text (text render modes 3 and 7, such as the searchable text layer of a scan) are left unchanged and listed as skipped; *Cover* changes what the page shows, and the hidden text keeps the old words.

Select several objects with Shift-click, by dragging a box, or with Ctrl/Cmd+A, then move, align, restyle, copy or delete them together.

## Annotating

On the **Annotate** tab: sticky notes, "insert here" carets with a note, highlight, underline, strikeout, rectangles and ellipses.

Comments already in the PDF can be clicked to select them, edited, replied to, deleted, or (with *Make editable*) turned into editor objects. The **Comments** view of the side panel lists them all.

## Forms

- Fill existing forms in place; Tab and Shift+Tab follow the reading order.
- Add fields: text, multi-line, checkbox, radio, dropdown, list.
- Make a text field calculated from others (sum, product, average, minimum, maximum).
- The form's own standard calculations and display formats work while typing. Its scripts are never run.

## Security features

- **Redaction** removes content from the file; see the [limits](known-limits.md#redaction).
- **Download with password…** writes an AES-256 encrypted copy. A protected file that was opened is saved without a password unless one is set again.
- **Download signed…** signs with a .p12 / .pfx certificate. The *Signed* chip checks whether existing signatures still match the file, not who signed it.

## Keyboard

Shortcuts act while focus is inside the editor (and, unless `globalShortcuts={false}`, while it is on the page body). Text fields of the host page are never affected.

| Keys | Action |
| --- | --- |
| Ctrl/Cmd+O, Ctrl/Cmd+S, Ctrl/Cmd+P | Open, download (or `onSave`), print |
| Ctrl/Cmd+Z; Ctrl/Cmd+Shift+Z or Ctrl+Y | Undo; redo |
| Ctrl/Cmd+F | Search |
| Ctrl+H (Control also on macOS) | Find and replace |
| Ctrl/Cmd+plus, Ctrl/Cmd+minus, Ctrl/Cmd+0 | Zoom in, zoom out, fit width |
| Ctrl/Cmd+A | Select all objects on the page, then on all pages |
| Ctrl/Cmd+C, Ctrl/Cmd+V, Ctrl/Cmd+D | Copy, paste, duplicate objects |
| Delete / Backspace | Delete the selection |
| Arrow keys | Nudge the selection |
| Shift-click | Add to the selection |
| Alt with Edit text | Lift a whole paragraph |
| Tab, Shift+Tab | Next, previous form field |
| Esc | Leave the current tool or dialog |

## What you can configure

The [package README](../packages/pdf-editor/README.md) has every prop and type. In short:

- **`file`** opens a document (a `File`, `Blob`, `ArrayBuffer`, `Uint8Array`, or a URL to fetch; images open as pages). Without it the editor shows its own open / new document screen.
- **`features`** hides entry points you do not want: `open`, `print`, `ocr`, `sign` (certificate signatures), `signature` (signature pictures), `redact`, `deskew`, `decor` (headers, footers, watermark), `extract`, `protect` (download with password), `reduce` (reduced size), `exportImages`. All are on by default.
- **`onSave`** receives the saved PDF when the user clicks Download or presses Ctrl/⌘ S, instead of a browser download (for example to upload it to your own storage). The other Download menu entries (with password, reduced size, signed, as images) and Extract still save files in the browser.
- **`onChange`**, **`onDocumentLoad`**, **`onError`** report unsaved changes, opened documents and failures.
- **`globalShortcuts`**, **`warnOnUnload`** and **`recovery`** control whether shortcuts also act while focus is on the page body, whether leaving the page with unsaved changes asks first, and whether recovery copies are kept in the browser.
- **Handle** (`ref`): `open(file)`, `getPdf()` (the document as Download would save it, with pending redactions applied), `isDirty()`, `undo()`, `redo()`.
- **Theming**: colours are `--inkvero-*` custom properties; see the README's [Theming](../packages/pdf-editor/README.md#theming) section.

**Texts.** The editor's texts are English only for now; the viewer's can be given in any language (see the [Viewer guide](viewer.md#texts-and-languages)).

**One editor per page.** The editor keeps its document in one store per page, so only one `<PdfEditor>` can be mounted at a time. Viewers can be used alongside it.

The editor also uses some browser storage of your origin: IndexedDB `inkvero-recovery` for recovery copies, and localStorage `inkvero-signatures`, `inkvero-author` and `inkvero-redact-clean` for saved signature pictures, the name on comment replies and a redaction option.

## Touch

One finger scrolls, two fingers zoom, a double tap edits a text box or note, a long press picks up a thumbnail. "Select several" and "Whole paragraph" switches stand in for Shift and Alt. Touch has been tested with simulated touch events only so far.

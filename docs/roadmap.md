# Roadmap

What is planned, what is open, and what is out of scope. Nothing here has a date. If something matters to you, say so in an [issue](https://github.com/Inkvero/inkvero/issues): that is how priorities get set. Contributions towards any of the open items are welcome; please open an issue to discuss the approach first.

## Release

- **1.0**: `@inkvero/pdf-viewer` and `@inkvero/pdf-editor` are on npm as 0.x releases. Until 1.0, the API may still change (a breaking change is a minor version).
- **Showroom**: the [playground](https://inkvero-playground.vercel.app) with live viewer and editor demos on sample PDFs and on your own file.

## Verification

- **Safari and Firefox.** Inkvero is verified in desktop Chrome. Both are expected to work; a full pass over the features in each is planned, and issue reports are very welcome.
- **Real touch devices.** Touch input has been tested with simulated events only. To check on tablets and phones: one-finger scrolling with each tool, the size of resize handles, long-press text selection and thumbnail reordering, the on-screen keyboard keeping a form field visible, a stylus with palm rejection, and the side drawer in phone landscape.
- **Real scans in the test suite** for deskew and OCR, which today are tested on generated scans.

## Open items

- **Touch equivalents** for arrow-key nudging, select all, copying objects between pages and dragging bookmarks.
- **More annotation kinds** as editable objects: stamps, polygons and polylines, squiggly underlines, and editing a text box's text in place.
- **Annotations on straightened pages**: the remaining cases where the saved file differs from what the editor shows (text boxes without an appearance that carry their own rotation or non-Western text, locked widgets, line endings).
- **Form scripts**: more of the common calculation patterns (variables, conditions, several statements). Running a document's arbitrary scripts would need a sandbox and is a separate decision.
- **Redaction**: emptying removed letters' shapes in the older font kinds (simple TrueType, Type 1, Type 1C), and offering to remove bookmarks, page labels and named destinations that contain removed text.
- **Digital signatures**: timestamps from a timestamp authority and long-term validation data (both need the network, so they would be optional), PAdES signatures, more key types (Ed25519, brainpool), several signatures in one save, and a configurable visible signature box.
- **Headers, footers and watermark**: fitting long watermark texts and tall pictures to the page.
- **Deskew**: an option to set an absolute angle for all pages.
- **Edit text**: using the document's own font for every letter it contains while editing.
- **Large documents**: a virtualised comments list.

## Considered, not planned for now

- **CJK fonts.** Typing Chinese, Japanese or Korean text saves it as an image of the text. Bundling CJK fonts would add tens of megabytes; an optional, separately served font package could change this.
- **Shaping scripts** (Arabic, Hebrew, combining accents) as real text.
- **Flowing text across pages.** When a longer replacement does not fit on a full page, the line is reported rather than moved to the next page.

## Out of scope

- **Converting to or from Word, Excel or other office formats.** This cannot be done well locally in the browser.
- **Server-side processing or cloud storage.** Inkvero stays fully local.
- **Running a document's scripts** in general.

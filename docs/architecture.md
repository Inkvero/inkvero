# Architecture

How Inkvero works, for contributors. The repository has three packages:

- **`packages/core`** (`@inkvero/core`, private): code both components share, compiled into each of them at build time and never published on its own.
- **`packages/pdf-viewer`**: the viewer, a small component of its own on top of PDF.js and `core`. It does not use the editor's modules.
- **`packages/pdf-editor`**: the editor. Everything described below from [The document model](#the-document-model) onwards is the editor.

Modules are named here by their file name without extension (for example `export` for `export.ts`); the [module map](#module-map) says which package each lives in. `npm run check:bundle` makes sure the viewer's build contains no editor code and imports nothing but React and PDF.js.

- [Principles](#principles)
- [The document model](#the-document-model)
- [The coordinate model](#the-coordinate-model)
- [Rendering and interaction](#rendering-and-interaction)
- [Saving: the export pipeline](#saving-the-export-pipeline)
- [Find and replace: Cover and Rewrite](#find-and-replace-cover-and-rewrite)
- [Redaction](#redaction)
- [OCR](#ocr)
- [Digital signatures](#digital-signatures)
- [Passwords](#passwords)
- [Recovery copies](#recovery-copies)
- [The viewer](#the-viewer)
- [Hosting: props, assets and styles](#hosting-props-assets-and-styles)
- [Module map](#module-map)

## Principles

- **Everything runs in the browser.** No module talks to a server. Assets (PDF.js worker and data, fonts, OCR engine and language data) are served by the host app from the location given in the `assets` prop.
- **The source PDFs are never edited in place while you work.** The working document is a description (pages that point at pages of loaded source PDFs, plus objects drawn on them, plus form values and annotation edits). A real PDF is written only when the user saves, prints or extracts.
- **Engines are pure.** The heavy parts (export, redaction, rewrite, encryption, signing, compression, OCR text layer) take bytes and options and return bytes and a report. They do not touch the DOM or the store, so they run under Node in the test scripts. Each has an app-side companion (`…Actions`) that wires it to the UI.
- **Two libraries for PDFs**: [PDF.js](https://github.com/mozilla/pdf.js) reads and renders, [pdf-lib](https://github.com/Hopding/pdf-lib) writes. Where both read the same content (text operators, fonts), our own reader (`pdftext`) keeps them in step.

## The document model

`types` defines the model and `store` holds it.

- **Sources** (`pdf`): every PDF that was opened or added (and every image turned into a page) is a source, loaded once with PDF.js and kept as bytes.
- **`PageRec`**: one page of the working document. It points at a page of a source (`src`, `index`) and carries what the user changed about it: rotation, crop, skew (deskew angle) and whether the page was grown to fit the turned content.
- **`Obj`**: something the user added on a page: text, image, link, form field, freehand, whiteout, line, arrow, rectangle, ellipse, check mark, sticky note, highlight, underline, strikeout, caret, or a pending redaction mark.
- **`DocState`**: pages in order, objects, form values (keyed by source and field name), edits to existing annotations (deleted, changed text, replies), the edited outline, headers / footers / watermark settings.
- **`store`** is a small external store with `useStore(selector)` for React, `checkpoint()` for undo steps, and `undo` / `redo`. UI state (tool, zoom, selection, dialogs) lives next to the document but is not part of undo.
- **`ops`** has the operations on the model: make, style, delete, duplicate and reorder objects, rotate, move, delete, insert, crop and skew pages. **`geom`** has the geometry helpers they use.

## The coordinate model

Every object lives in its page's **visible display space**:

- origin at the top left of the page **as shown** (after the user's rotation and crop), y pointing down;
- 1 unit = 1 PDF point, independent of zoom;
- `x, y, w, h` is the axis-aligned bounding box. A text, image or check mark's `rot` rotates only its content inside that box. Lines, arrows and freehand carry absolute points, and their box is derived from them.

The chain from the PDF to the screen is:

```
PDF user space
  → page /Rotate and the user's rotation
  → skew (deskew: rotation of the content about the centre of the source page)
  → crop
  → visible display space   (objects live here)
  → × zoom                  (CSS transform of a scale-1 overlay)
```

Skew comes before crop, so objects and the crop live in the *straightened* space and are never tilted. By default a skewed page keeps its size (corners that turn out are clipped, the wedges are white); with *grow*, the page becomes the bounding box of the turned page, with the source page centred in it, and the export enlarges the page boxes to match.

Helpers in `pdf`: `makeViewport` (rotation and crop, not skew), `skewTransform` (passed to PDF.js when rendering), `pageMatrix` (maps points through the whole chain), `userSkew` (wraps page content on export). Change skew only through `skewPage` / `skewPages` in `ops`, which carry objects and the crop along.

## Rendering and interaction

- `PageView` renders one page: the PDF.js canvas, a text layer (`TextLayer`) for selection, the objects (`ObjView`), existing annotations (`AnnotUI`), header / footer preview (`DecorLayer`), and pointer handling for every tool.
- Existing annotations are drawn by PDF.js. To hide ones the user deleted, `annots` wraps one private PDF.js function; it checks itself once per document and falls back to showing them (with a notice) if a PDF.js upgrade breaks it. The export is not affected.
- Form fields of the source are rendered as HTML inputs over the page and their values go into `DocState`; `formOrder` and `formTab` give Tab its reading order, `calc` / `calcLive` evaluate calculations.
- `touch` and `touchUI` translate touch input (pinch, tap, double tap, long press).

## Saving: the export pipeline

Every save (Download, Download with password, Download signed, Download reduced size, Extract, Split, Export as images, Print) goes through the same steps:

1. **`ensureRedacted`**: pending redaction marks are applied first (see [Redaction](#redaction)), so no save can contain content under a mark.
2. **`export`** (`buildPdf`): the source of the first page is the base document and is changed in place, so its form, outline and metadata survive. Pages of other sources are copied in. For every page it applies rotation, crop, skew and grow; draws the objects through the inverse of the display transform; writes form values, new fields with their calculations and tab order (`formExport`); applies annotation deletions, edits and replies; draws headers, footers and watermark (`decorExport`); embeds font subsets (`fonts`); and writes the outline, dropping links and bookmarks to removed pages.
3. One of these final steps, never more than one:
   - **`compress`**: reduced size (downsampling images drawn larger than shown, JPEG for photos, merging duplicate data);
   - **`crypt`**: AES-256 encryption with the user's password;
   - **`sign`**: certificate signature. This must be the very last step: after it, nothing may re-save the file.
4. The bytes are handed to the browser as a download, or to the host app through the component's events.

A signed document that was not changed is downloaded as its original bytes, so its signatures stay valid.

## Find and replace: Cover and Rewrite

Matching (`replace`, with `formsearch` for form field values) is shared. The two methods differ in what they write:

- **Cover** (`replace`): for each line with a match, the part from the first match onwards is covered with a patch in the background colour sampled from the rendered page, and set again on top as text objects in the document's own font (borrowed from the source PDF; letters the subset lacks fall back to a similar face, per letter). If the line grows too long, the paragraph is rewrapped and the lines below are pushed down while there is blank space. The old text stays in the file under the patch. **Edit text** uses the same lift: a line or paragraph becomes a text object over a patch.
- **Rewrite** (`rewrite`, `pdftext`): the page's text operators are edited directly, in the same font object, size and colour. `pdftext` decodes the content stream in step with PDF.js and keeps an inventory of the glyphs each font can draw; a replacement that needs a glyph the subset does not have is skipped and reported. Text that follows a match on the same line keeps its place relative to the new text. Positioning operators are never changed, so a longer replacement is never rewrapped.

## Redaction

`redact` is the engine, `redactFonts` its font part, `redactActions` the app side. For each page with marks it works in PDF user space:

- **Text**: every glyph whose box is covered for at least 25% (or at its centre) is taken out of its text operator, in the page content and in every form XObject the page paints, whatever its rendering mode (invisible OCR text included). Kept glyphs after a removed run are placed with an absolute text matrix, so no number in the file equals the removed width. Marked-content `/ActualText`, `/Alt` and `/E` around removed glyphs are dropped.
- **Images**: samples under the box are set to zero (also in soft masks and stencil masks) and the image is re-stored. Inline images are blanked too.
- **Vector paths** lying entirely inside a box are removed.
- **Annotations and form fields** touching a box are removed, with their replies and pop-ups; a field left without widgets is removed with its value.
- Edited form XObjects and images are copied per page, so pages outside the job keep the originals. Then one black box per mark is painted on top.
- **Safety net**: the result is saved, read back with PDF.js and pdf-lib, and checked (no glyph box, image sample, inline image or annotation under a box survives). A page that fails, or that could not be edited with that guarantee in the first place, is rasterised instead: rendered at about 200 dpi with the boxes burnt in, replacing the page content.
- **Fonts**: in fonts that showed removed text, the outlines of glyphs no remaining text uses are emptied (TrueType and CID-keyed CFF inside Type0 fonts), and their codes leave the font's `/ToUnicode` map. The result is kept only if the redacted pages still pass the check.
- Optionally, document-level data (properties, metadata, attachments, scripts) is removed. Finally, every object no longer reachable is deleted before saving, so replaced streams and earlier incremental revisions do not stay in the file.

The redacted bytes become new sources and the pages point at them, as one undo step.

## OCR

`ocr` runs [tesseract.js](https://github.com/naptha/tesseract.js) in a Web Worker, with the worker script, WebAssembly core and language data served from the host app's asset folder (every URL is set explicitly, so nothing is fetched from elsewhere). A page is rendered as displayed (rotation and skew, without crop) and recognised; each recognised line is written into the page as one invisible text operator (rendering mode 3, Helvetica) along its baseline, mapped back to PDF user space through the inverse of the page matrix. The engine starts when the OCR panel opens and is kept between runs.

## Digital signatures

`sign` is the engine, `signActions` the app side; node-forge is loaded only when signing or checking.

- **Signing** is the last step of a save. The finished bytes are loaded once more, a signature field is added (invisible or with a small box) whose signature dictionary holds a fixed-width `/ByteRange` placeholder and a `/Contents` placeholder. The file is saved once, the byte range is written in place, the two ranges are hashed with SHA-256 and a detached CMS SignedData (`adbe.pkcs7.detached`, with signing time and the ESS signing-certificate-v2 attribute) is written into `/Contents`. RSA keys sign with node-forge (PKCS#1 v1.5); EC keys (P-256, P-384, P-521) are imported into WebCrypto as non-extractable keys. Passwords and keys exist only for the duration of the call.
- **Checking**: for each signature, the digest over its byte range is compared with the signed digest, and the signature is verified with the signer certificate's public key. Also reported: whether the signing time lies inside the certificate's validity, and whether it is self-signed. No trust decision is made.
- A changed save of a signed document flattens the old signature fields (the user is told first).

## Passwords

`crypt` implements the PDF standard security handler. A protected file is decrypted **once, when it is opened**: the rest of the app (PDF.js, pdf-lib, rewrite, recovery, export) works on plain bytes. Reading covers revisions 2 to 6 (RC4 40 to 128 bit, AES-128, AES-256); writing is AES-256 revision 6 only, applied once at the very end of a save. Certificate encryption is refused.

## Recovery copies

`autosave` keeps a copy of the working document in IndexedDB while it has unsaved changes: about a second after the last change, and at once when the page is hidden. Each tab writes and deletes only its own copy (records keyed by a tab id; tabs that are still open hold a Web Lock). Source PDFs are stored once by content hash and shared between copies. At startup, copies of tabs that are gone are offered on a banner, newest first; at most five are kept. A full or blocked storage never interrupts editing.

## The viewer

`PdfViewer` holds its own state per instance, so several viewers can live on one page. `doc` loads a document with PDF.js (asking for a password through `PasswordPrompt` when needed) and provides page sizes, search matches with their boxes, the outline, the comments with replies, and links. `Page` renders one page with its text layer (triple-click uses `textLine` from `core`); `Sidebar` shows thumbnails, bookmarks and comments. Printing and downloading use the original bytes through `files` in `core`.

## Hosting: props, assets and styles

- `PdfEditor` and `PdfViewer` are the public components, with their props, handles and events typed in each package's `api` module and exported from `index`.
- The editor keeps one document store per page (`store`), so `host` holds what the mounted editor was configured with (asset locations, feature switches, the save hand-off, its root element) as module state; a second editor warns.
- `assets` in `core` turns the `assets` prop into the locations of the PDF.js worker and data, the fonts and the OCR files. `bin/copy-assets.mjs` (the `inkvero-copy-assets` command, the same file in both packages) copies those files out of the installed packages.
- Stylesheets are built from `src/styles/index.css` of each package (with shared parts from `core`'s `styles`) by `scripts/build-css.mjs`, which scopes every rule under the component's root class (`.inkvero.inkvero-viewer` or `.inkvero.inkvero-editor`). The test runner checks that no selector escapes that scope. Colours are `--inkvero-*` custom properties on the root.

## Module map

**`core`** (shared): `assets` (asset locations), `files` (save and print a finished PDF), `matrix` (2D matrices), `platform` (keyboard labels), `textLine` (the line a triple-click selects), `Icon`, `Logo`, and shared `styles` (base, page, comments).

**`pdf-viewer`**: `index`, `api`, `PdfViewer`, `doc`, `Page`, `Sidebar`, `PasswordPrompt`, `styles`.

**`pdf-editor`**:

| Area | Modules |
| --- | --- |
| Public component | `index`, `api`, `PdfEditor`, `host` |
| Model and state | `types`, `store`, `ops`, `geom` |
| Loading and rendering | `pdf`, `PageView`, `ObjView`, `TextLayer`, `Thumbs` |
| App shell | `App`, `actions`, `TopBar`, `Palette`, `PropsBar`, `labels` |
| Saving | `export`, `formExport`, `fileActions`, `zip` |
| Fonts | `fonts` (with the Liberation fonts in the package's `fonts/` folder) |
| Find and replace, edit text | `replace`, `rewrite`, `pdftext`, `formsearch`, `FindReplace` |
| Redaction | `redact`, `redactFonts`, `redactActions`, `Redact` |
| Existing annotations and comments | `annots`, `AnnotUI`, `comments`, `Comments`, `caret` |
| Forms | `formOrder`, `formTab`, `calc`, `calcLive`, `CalcControl`, `CalcValue` |
| Pages | `deskew`, `Deskew`, `ranges`, `Extract`, `split`, `Split` |
| Headers, footers, watermark | `decor`, `decorActions`, `decorExport`, `decorMeasure`, `Decor`, `DecorLayer` |
| Bookmarks | `outline`, `Outline` |
| Images | `images`, `imageExport`, `ExportImages` |
| Reduced size | `compress`, `reducePrompt`, `ReduceDialog` |
| OCR | `ocr`, `Ocr` |
| Digital signatures | `sign`, `signActions`, `signPrompt`, `SignDialog`, `SignedChip` |
| Signature picture | `signature`, `signatureActions`, `SignatureDialog` |
| Passwords | `crypt`, `passwordPrompt`, `PasswordDialog` |
| Recovery | `autosave`, `Recover` |
| Touch | `touch`, `touchUI` |

The development app in `apps/dev` mounts both components. The tests for each area are listed in [Testing](testing.md).

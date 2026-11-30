<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="resources/brand/logo/inkvero-logo-dark.svg">
    <img src="resources/brand/logo/inkvero-logo.svg" alt="Inkvero" width="320">
  </picture>
</p>

<p align="center">
  An open-source PDF viewer and PDF editor for React that run entirely in the browser.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <a href="https://github.com/Inkvero/inkvero/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Inkvero/inkvero/actions/workflows/ci.yml/badge.svg"></a>
  <!-- Enable once the packages are on npm:
  <a href="https://www.npmjs.com/package/@inkvero/pdf-viewer"><img alt="npm: @inkvero/pdf-viewer" src="https://img.shields.io/npm/v/@inkvero/pdf-viewer.svg?label=%40inkvero%2Fpdf-viewer"></a>
  <a href="https://www.npmjs.com/package/@inkvero/pdf-editor"><img alt="npm: @inkvero/pdf-editor" src="https://img.shields.io/npm/v/@inkvero/pdf-editor.svg?label=%40inkvero%2Fpdf-editor"></a>
  -->
</p>

# Inkvero

Inkvero opens, views, edits, fills, redacts, signs and saves PDF files **entirely in your browser: files never leave the device**. There is no server component and no upload. Rendering, editing, OCR, encryption and digital signing all run in the page, with the engine, fonts and language data served as static files next to your app. It comes as two React component libraries: a lightweight viewer, and a full editor with forms, annotations, redaction, page tools, OCR and certificate signatures.

**Try it:** [inkvero-playground.vercel.app](https://inkvero-playground.vercel.app) (source: [Inkvero/playground](https://github.com/Inkvero/playground))

## Packages

| Package | What it is |
| --- | --- |
| [`@inkvero/pdf-viewer`](packages/pdf-viewer/README.md) | Read-only viewer: pages, zoom, search, text selection, thumbnails, bookmarks, comments list, print, download, password prompt. Built on PDF.js alone: no editing code, no OCR, no fonts in its bundle. |
| [`@inkvero/pdf-editor`](packages/pdf-editor/README.md) | The full editor: editing, forms, annotations, redaction, page tools, OCR, passwords and digital signatures. |

Both are React components; `react` and `react-dom` 18 or later are peer dependencies. The full props, handle and events are in each package's README. Several viewers can be used on one page; only one editor can be mounted at a time.

> The packages are not on npm yet. Until the first release, build them from this repository (see [Development](#development)).

### Viewer

```sh
npm install @inkvero/pdf-viewer
npx inkvero-copy-assets public/inkvero
```

```tsx
import { PdfViewer } from '@inkvero/pdf-viewer';
import '@inkvero/pdf-viewer/style.css';

export function Document({ file }: { file: File | Uint8Array | string }) {
  return (
    <div style={{ height: 600 }}>
      <PdfViewer file={file} assets="/inkvero/" />
    </div>
  );
}
```

Props choose the toolbar items and the sidebar view (`toolbar`, `sidebar`), and a ref handle offers `goToPage`, `setZoom`, `search`, `print` and `download`.

### Editor

```sh
npm install @inkvero/pdf-editor
npm install @tesseract.js-data/eng @tesseract.js-data/deu   # optional: OCR languages
npx inkvero-copy-assets public/inkvero
```

```tsx
import { PdfEditor } from '@inkvero/pdf-editor';
import '@inkvero/pdf-editor/style.css';

export function Editor() {
  return (
    <div style={{ height: '100vh' }}>
      <PdfEditor assets="/inkvero/" />
    </div>
  );
}
```

`features` hides parts of the editor (for example `{ ocr: false, sign: false }`), `onSave` receives the saved PDF instead of a browser download, and a ref handle offers `open`, `getPdf`, `isDirty`, `undo` and `redo`.

### Assets

Both components load some files at run time rather than bundling them: the PDF.js worker and its data, and for the editor also the Liberation fonts and the OCR engine and language data. `npx inkvero-copy-assets <dir>` copies them from the installed packages into a folder your app serves (`--no-ocr`, `--no-fonts` and `--lang eng,deu` trim it). The components look for them at `inkvero/` relative to the page unless you pass `assets`. [Getting started](docs/getting-started.md) has the details for Vite and Next.js.

Styles are scoped to the component's root element and do not leak into the host page. Colours are `--inkvero-*` custom properties, so they can be themed.

## Features

A summary. The [feature guide](docs/features.md) has the details, and [Known limits](docs/known-limits.md) says what each feature does not do.

**Viewing** (viewer and editor)
- Pages, zoom, thumbnails, search, text selection and copy (triple-click selects a line).
- Bookmarks panel and a comments panel listing every comment and mark-up in page order.
- Print and download. Password-protected files open after asking for the password.

**Documents and pages** (editor)
- Open a PDF, start from a blank A4 or Letter page, merge in other PDFs; JPEG, PNG, WebP, GIF and BMP images open as pages.
- Rotate, move, delete, insert blank, crop, drag thumbnails to reorder, extract a range of pages, split into several files (by ranges, every N pages, or at bookmarks).
- Deskew tilted scans: by detection, by a slider or by drawing along a line of text, keeping the page size or growing the page.
- Page numbers, headers, footers and a text or picture watermark.
- Export pages as PNG or JPEG; download a reduced-size copy.

**Content** (editor)
- Add text, images, links, freehand drawing, whiteout, lines, arrows, rectangles, ellipses and check marks; select several objects and move, align, restyle or delete them together.
- Edit the document's own text in place, in its own font.
- Find and replace across the document, either by covering the old text or by rewriting the page's text.
- Fonts: the standard PDF fonts plus the bundled Liberation Sans, Serif and Mono (Latin, Greek, Cyrillic); only the letters used are embedded.

**Annotations and forms** (editor)
- Sticky notes, insertion carets, highlight, underline, strikeout, shapes. Existing comments can be selected, edited, replied to, deleted, or turned into editable objects.
- Fill existing forms, add new fields, Tab through fields in reading order, calculated fields, and the form's own standard calculations and display formats.
- A signature helper: draw, type or import a picture of your signature.

**Security and recognition** (editor)
- Redaction that removes the content under each box from the file.
- Password protection (AES-256) on download.
- Digital signatures with a .p12 / .pfx certificate, and a check of the signatures a file already has.
- OCR of scanned pages in English and German, adding an invisible, searchable text layer.
- Recovery of unsaved work after a reload or crash.

**Touch screens**: one-finger scroll, pinch zoom, double tap to edit, long press to pick up a thumbnail, and a drawer for the side panel on narrow screens.

## Privacy and security

- **Local processing only.** Files are read from the user's device and written back as downloads. Nothing is uploaded, and the OCR engine, language data and fonts are served by your own app, not fetched from third-party servers. Whether the page as a whole sends anything elsewhere is up to the app that embeds the components.
- **Redaction removes, but read the limits.** Applying a redaction takes out of the file the text under each box (including invisible OCR text), blanks the image pixels under it, removes annotations and form fields it touches, and paints the box black. It does **not** close every channel: the position of the next letter still shows how wide the removed text was, some older font kinds keep the shapes of removed letters, bookmarks are never changed, and document properties, metadata, attachments and scripts are removed only with *Also clean document properties*. Until the document is closed, undo brings the redacted content back. *Cover* replace and whiteout are **not** redaction. Details: [Known limits: Redaction](docs/known-limits.md#redaction).
- **Passwords.** A protected file is decrypted once when it is opened, so its permission restrictions (no printing, no copying) are not enforced in the editor, and a saved copy has no password unless the user chooses *Download with password…* (AES-256).
- **Digital signatures.** Signing uses this computer's clock, with no timestamp service and no revocation data. Checking a signature tells whether the file still matches it; it does **not** tell who the signer is or whether the certificate is trusted or revoked. See [Known limits: Digital signatures](docs/known-limits.md#digital-signatures).
- **Recovery copies stay in the browser.** While a document has unsaved changes, the editor keeps a copy of it in the browser's IndexedDB storage (one per tab), so that a reload or crash does not lose work. That copy includes the PDFs the document was built from, a password-protected one in **decrypted** form. It never leaves the computer and is deleted when the document is downloaded or the copy is discarded. On a shared computer, download or discard before you leave. Apps that do not want this can turn it off with the editor's `recovery={false}` prop.
- Found a vulnerability? Please report it privately: see [SECURITY.md](SECURITY.md).

## Browser support

Inkvero is developed and verified in **Chrome** (desktop). Safari and Firefox are expected to work, since the code uses only standard web APIs (Canvas, WebAssembly, Web Workers, IndexedDB, WebCrypto), but they have **not been verified yet**. Touch input has been tested with simulated touch events only, not yet on real tablets and phones. Reports from other browsers and devices are very welcome.

## Documentation

- [Getting started](docs/getting-started.md): install, assets, first render in Vite and Next.js
- [Viewer guide](docs/viewer.md) and [Editor guide](docs/editor.md)
- [Features](docs/features.md) and [Known limits](docs/known-limits.md)
- [Roadmap](docs/roadmap.md)
- [Architecture](docs/architecture.md) and [Testing](docs/testing.md), for contributors
- [Third-party licences](docs/third-party-licenses.md) and [Brand](docs/brand.md)

## Repository layout

```
packages/pdf-viewer/   @inkvero/pdf-viewer, the published viewer component
packages/pdf-editor/   @inkvero/pdf-editor, the published editor component
packages/core/         the internal package both share (not published on its own)
apps/dev/              development app (npm run dev)
scripts/               Node test scripts and build helpers
docs/                  documentation
resources/brand/       logo, icons and colours
```

## Development

Development needs Node `^22.22.2 || ^24.15.0 || >=26` (`.nvmrc` pins 26). The published packages need no particular Node version at run time; their command-line asset copier needs Node 22 or later.

```sh
git clone https://github.com/Inkvero/inkvero
cd inkvero
npm ci
npm run dev             # the development app (apps/dev)
npm run typecheck
npm run lint
npm test                # Node test scripts, style checks and component smoke tests
npm run build           # both packages and the development app
npm run check:bundle    # the viewer bundle carries no editor code; package sizes
```

Some tests compare results with Poppler and OpenSSL and skip those checks when the tools are missing. See [Testing](docs/testing.md).

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md). Versions are managed with [Changesets](https://github.com/changesets/changesets); see [RELEASING.md](RELEASING.md).

## License

[Apache-2.0](LICENSE). Copyright 2026 The Inkvero Authors. Third-party software, fonts and data are listed in [NOTICE](NOTICE) and [docs/third-party-licenses.md](docs/third-party-licenses.md).

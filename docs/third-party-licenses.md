# Third-party licences

Inkvero itself is licensed under the [Apache License 2.0](../LICENSE). It builds on the open-source software and data listed here. Each entry names its licence and where it ends up: in the JavaScript bundle of a package, in the static assets that `inkvero-copy-assets` copies into a folder your app serves (see [Getting started](getting-started.md#2-serve-the-assets)), or only as a peer dependency your app installs itself.

The versions are the ones the packages are currently built and tested with. The licence of each entry was taken from the package's own `package.json` and licence file.

## Runtime dependencies

| Package | Version | Licence | Used for | Ends up in |
| --- | --- | --- | --- | --- |
| [pdfjs-dist](https://github.com/mozilla/pdf.js) (PDF.js) | 6.5 | Apache-2.0 | Parsing and rendering pages, text layer, search | Viewer and editor bundle; worker and data as assets (`pdfjs/`) |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | 1.17 | MIT | Writing the edited document | Editor bundle |
| [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) | 1.1 | MIT | Embedding font subsets in saved files | Editor bundle |
| [tesseract.js](https://github.com/naptha/tesseract.js) | 7.0 | Apache-2.0 | OCR: worker script | Editor assets (`ocr/worker.min.js`) |
| [tesseract.js-core](https://github.com/naptha/tesseract.js-core) | 7.0 | Apache-2.0 | OCR: the Tesseract engine compiled to WebAssembly | Editor assets (`ocr/core/`) |
| [@tesseract.js-data/eng](https://github.com/naptha/tessdata) | 1.0 | MIT (package); data Apache-2.0 | English language model | **Optional peer dependency** of the editor; assets (`ocr/lang/eng.traineddata.gz`) when installed |
| [@tesseract.js-data/deu](https://github.com/naptha/tessdata) | 1.0 | MIT (package); data Apache-2.0 | German language model | **Optional peer dependency** of the editor; assets (`ocr/lang/deu.traineddata.gz`) when installed |
| [node-forge](https://github.com/digitalbazaar/forge) | 1.4 | BSD-3-Clause OR GPL-2.0, **used under BSD-3-Clause** | Digital signatures: reading .p12 / .pfx, X.509, ASN.1, RSA signing and checking | Editor bundle, as a separate chunk loaded only when signing or checking a signature |
| [react](https://react.dev), [react-dom](https://react.dev) | 18 or later | MIT | UI | **Peer dependency**: installed by your app, not bundled |

### Notes

- **Tesseract language data.** The `eng` and `deu` models are the integer ("best_int") versions of the models in [tesseract-ocr/tessdata_best](https://github.com/tesseract-ocr/tessdata_best), which are published under the Apache License 2.0. The `@tesseract.js-data/*` npm packages that wrap them are MIT-licensed.
- **node-forge** is dual-licensed by its authors. Inkvero uses and redistributes it under the BSD 3-Clause licence. The GPL-2.0 option is not used.

## Bundled transitive dependencies

These come in through the packages above and end up in the same bundle or asset as their parent.

| Package | Licence | Comes with |
| --- | --- | --- |
| @pdf-lib/standard-fonts | MIT | pdf-lib (metrics of the 14 standard PDF fonts) |
| @pdf-lib/upng | MIT | pdf-lib (PNG decoding) |
| pako | MIT AND Zlib | pdf-lib, @pdf-lib/fontkit (Flate compression) |
| tslib | 0BSD | pdf-lib |
| bmp-js, is-url, regenerator-runtime, zlibjs | MIT | tesseract.js (inside its worker script) |
| idb-keyval, wasm-feature-detect | Apache-2.0 | tesseract.js (inside its worker script) |

## Assets shipped with PDF.js

`inkvero-copy-assets` copies these files from the `pdfjs-dist` package into the `pdfjs/` asset folder, for both components. PDF.js fetches each one only when a document needs it.

| Assets | Licence | Used for |
| --- | --- | --- |
| `cmaps/` (Adobe CMap resources) | BSD-3-Clause (Adobe Systems) | Documents with CJK text in non-embedded fonts |
| `standard_fonts/` Foxit fonts | BSD-3-Clause (PDFium Authors) | Drawing the standard PDF fonts when a document does not embed them |
| `standard_fonts/` Liberation Sans | SIL OFL 1.1 | Same |
| `iccs/` ICC profile | CC0 1.0 | CMYK colour conversion |
| `wasm/openjpeg*` (OpenJPEG) | BSD-2-Clause; PDF.js glue Apache-2.0 | JPEG 2000 images |
| `wasm/jbig2*` (PDFium JBIG2 decoder) | BSD-3-Clause; PDF.js glue Apache-2.0 | JBIG2 images |
| `wasm/qcms*` (qcms) | MIT; PDF.js glue Apache-2.0 | ICC colour management |
| `wasm/quickjs*` (QuickJS) | MIT; PDF.js glue Apache-2.0 | Shipped with PDF.js; Inkvero does not run a document's scripts |

The licence files sit next to the assets in `pdfjs-dist` (`cmaps/LICENSE`, `standard_fonts/LICENSE_FOXIT`, `standard_fonts/LICENSE_LIBERATION`, `iccs/LICENSE`, `wasm/LICENSE_*`). They are copied along with the folders they sit in.

## Fonts shipped with the editor

| Fonts | Version | Licence | Ends up in |
| --- | --- | --- | --- |
| [Liberation](https://github.com/liberationfonts/liberation-fonts) Sans, Serif and Mono (Regular, Bold, Italic, Bold Italic) | 2.1.5 | SIL Open Font License 1.1 | `@inkvero/pdf-editor` package (`fonts/`) and editor assets (`fonts/`), loaded as web fonts by the editor; subsets embedded in the PDFs users save |

- Digitized data copyright (c) 2010 Google Corporation, with Reserved Font Arimo, Tinos and Cousine. Copyright (c) 2012 Red Hat, Inc., with Reserved Font Name **Liberation**.
- The font files are shipped exactly as released (`liberation-fonts-ttf-2.1.5.tar.gz`; the checksums are in the fonts folder's README), together with their licence file `LICENSE-Liberation.txt`. Because "Liberation" is a Reserved Font Name, a modified version of these fonts may not be distributed under that name. Embedding a subset of a font in a document is permitted by the OFL, and the OFL does not apply to documents made with the fonts.

## Development dependencies

Build and test tools (TypeScript, Vite, oxlint, Changesets, Playwright's driver, type packages and so on) are used to develop and build Inkvero but are not part of anything that is published. Their licences are in their packages. The `source-sans` package (Source Sans 3, SIL Open Font License 1.1) is read only by the content security policy check, to embed an OpenType font with CFF outlines in a test document; it is neither bundled nor shipped. The `axe-core` package (Mozilla Public License 2.0) is read only by the labels check (`npm run check:labels`), to look for accessibility violations in the browser; it is neither bundled nor shipped.

## Keeping this list current

A pull request that adds a runtime dependency or a bundled asset updates this file and, if the licence asks for it, [NOTICE](../NOTICE). See [CONTRIBUTING.md](../CONTRIBUTING.md#dependencies).

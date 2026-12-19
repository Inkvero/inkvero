# @inkvero/pdf-editor

## 0.2.1

### Patch Changes

- 3a69004: Rewrite text no longer reports replacements in hidden text (text render modes 3 and 7, such as the searchable text layer of a scanned page) as if the page had changed. Such matches are left unchanged and listed as skipped, with a note that Cover changes what the page shows.

## 0.2.0

### Minor Changes

- fe26af0: Add a `webAssembly` prop. With `webAssembly={false}` the component never compiles WebAssembly, so a page under a content security policy without `'wasm-unsafe-eval'` sees no violation; the editor also turns OCR off, because its engine exists only as WebAssembly. The default is `true` and changes nothing. Without WebAssembly, ICC profiles are ignored and CMYK uses the plain conversion, so colours in such documents differ. See "Under a strict content security policy" in the getting-started guide.

## 0.1.1

### Patch Changes

- b0a0e9b: Find and replace no longer draws new letters on top of each other in non-embedded fonts whose `/Widths` gives 0 to the codes a document never uses (Word's Times New Roman, for one). Rewrite text and text set in the document's font in the downloaded file (Cover, Edit text) now give such letters their standard width and write it into the font's `/Widths`, so every viewer advances them correctly and the new words can be found and extracted.

## 0.1.0

Initial release.

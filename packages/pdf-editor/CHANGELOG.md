# @inkvero/pdf-editor

## 0.3.0

### Minor Changes

- 9a7ed21: Cover no longer sets the first line of a bulleted item over its bullet when it rewraps.
- c7ab37e: Rewrite text moves footnote marks, superscripts and subscripts, and the text after them, with the replaced text on their line.
- 9acfa51: In Rewrite text, the find panel now counts and highlights exactly the matches Replace all will change or report as skipped, including letter-spaced text the search did not see; a line made editable with Edit text is no longer counted twice; the warning about lines running past the paragraph edge counts only lines that change.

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

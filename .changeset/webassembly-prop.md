---
'@inkvero/pdf-viewer': minor
'@inkvero/pdf-editor': minor
---

Add a `webAssembly` prop. With `webAssembly={false}` the component never compiles WebAssembly, so a page under a content security policy without `'wasm-unsafe-eval'` sees no violation; the editor also turns OCR off, because its engine exists only as WebAssembly. The default is `true` and changes nothing. Without WebAssembly, ICC profiles are ignored and CMYK uses the plain conversion, so colours in such documents differ. See "Under a strict content security policy" in the getting-started guide.

# @inkvero/core (internal)

Code and styles shared by [`@inkvero/pdf-viewer`](../pdf-viewer) and [`@inkvero/pdf-editor`](../pdf-editor). This
workspace is private and never published: each package lists it as a dev dependency, so its bundler compiles the
parts it uses into that package's `dist/`, and the published packages have no run-time dependency on it.

- `src/assets.ts`: where the runtime files (PDF.js worker and data, fonts, OCR) are, and the PDF.js parameters for them
- `src/files.ts`: reading a document input (File, Blob, bytes, URL), saving and printing a PDF in the browser
- `src/matrix.ts`, `src/textLine.ts`: matrix helpers; the visible line a triple-click selects in a text layer
- `src/Icon.tsx`, `src/Logo.tsx`, `src/platform.ts`: icons, the mark, keyboard labels
- `src/styles/`: the shared stylesheet parts (`base.css`, `page.css`, `comments.css`), scoped under `.inkvero`

[SPEC.md](SPEC.md) describes the editor's coordinate model and how each object is drawn.

Imports use the package name (`@inkvero/core/assets`); the stylesheets are pulled in by relative `@import`s from
each package's `src/styles/index.css` and bundled by `scripts/build-css.mjs`.

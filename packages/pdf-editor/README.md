# @inkvero/pdf-editor

A PDF editor for React that runs entirely in the browser: open, create and merge PDFs; add text, images, links,
form fields, drawings, shapes, notes and mark-up; fill forms; edit the document's own text; find and replace;
redact; rotate, reorder, crop, deskew, extract and split pages; headers, footers, page numbers and watermarks;
OCR; password protection and certificate signatures; recovery of unsaved work. Files never leave the computer.

For a read-only viewer with a much smaller bundle, see [`@inkvero/pdf-viewer`](../pdf-viewer/README.md).

## Install

```sh
npm install @inkvero/pdf-editor
# OCR language data, optional: install the languages you want to offer
npm install @tesseract.js-data/eng @tesseract.js-data/deu
```

`react` and `react-dom` (18 or later) are peer dependencies. `pdfjs-dist`, `pdf-lib`, `@pdf-lib/fontkit`,
`tesseract.js` and `node-forge` are installed with the package; the OCR engine and the certificate code are loaded
only when they are first used.

## Runtime files

Some files are loaded at run time instead of being bundled: the PDF.js worker and its data, the Liberation fonts
(about 4.4 MB, shipped in this package with their licence) and the OCR engine and language data (about 17 MB, of
which a browser loads about 8 MB on first use). Copy them into a folder your app serves:

```sh
npx inkvero-copy-assets public/inkvero            # pdfjs/, fonts/, ocr/
npx inkvero-copy-assets public/inkvero --no-ocr   # without the OCR engine
```

Run it again after updating the package. The editor looks for the files at `inkvero/` relative to the page by
default; pass `assets` when they live elsewhere. Without the OCR files only OCR fails; without the fonts, text in
the Liberation faces cannot be saved.

## Usage

```tsx
import { useRef } from 'react';
import { PdfEditor, type PdfEditorHandle } from '@inkvero/pdf-editor';
import '@inkvero/pdf-editor/style.css';

export function Editor({ file }: { file?: File }) {
  const editor = useRef<PdfEditorHandle>(null);
  return (
    <div style={{ height: '100vh' }}>
      <PdfEditor
        ref={editor}
        file={file}
        assets="/inkvero/"
        features={{ ocr: false, sign: false }}
        onSave={async (bytes, name) => { await upload(bytes, name); }}
      />
    </div>
  );
}
```

The editor fills the element it is placed in: give that element a height. Without `file` it shows its own open /
new document screen.

### Props

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `file` | `File \| Blob \| ArrayBuffer \| Uint8Array \| string \| URL` | | Document to open (a string or URL is fetched). A new value opens that document without asking about unsaved changes. Images open as pages. |
| `fileName` | `string` | from the File or URL | Name for a `file` that carries none. |
| `assets` | `string \| InkveroAssets` | `"inkvero/"` | Base folder of the runtime files, or each location: `{ pdfjs, pdfjsWorker, fonts, ocr }`. |
| `features` | `EditorFeatures` | all on | Hide entry points: `open`, `print`, `ocr`, `sign` (certificate signatures), `signature` (handwritten signature pictures), `redact`, `deskew`, `decor` (headers, footers, watermark), `extract`, `protect` (download with password), `reduce` (reduced size), `exportImages`. |
| `onSave` | `(bytes: Uint8Array, name: string) => void \| Promise<void>` | | When given, Download (button and Ctrl/⌘ S) hands the saved PDF here instead of saving a file in the browser. The other entries of the Download menu (with password, reduced size, signed, as images) and Extract still save files. |
| `onChange` | `(dirty: boolean) => void` | | The document gained or lost unsaved changes. |
| `onDocumentLoad` | `(info: { name, pageCount }) => void` | | A document was opened or created. |
| `onError` | `(error: Error) => void` | | Failures (the editor also shows them). |
| `globalShortcuts` | `boolean` | `true` | With `false`, keyboard shortcuts and paste act only while focus is inside the editor. With `true` they also act while focus is on the page body. |
| `warnOnUnload` | `boolean` | `true` | Ask before leaving the page while there are unsaved changes. |
| `recovery` | `boolean` | `true` | Keep a copy of unsaved work in the browser (IndexedDB) and offer it after a reload. |
| `webAssembly` | `boolean` | `true` | With `false` the editor never compiles WebAssembly; OCR is then off, as with `features={{ ocr: false }}`. With the prop unset under such a policy the refused compile happens in pdf.js's worker, so a `securitypolicyviolation` listener in your page sees nothing; it shows as a console warning from the worker, and pdf.js then falls back to JavaScript by itself. See [Under a strict content security policy](https://github.com/Inkvero/inkvero/blob/main/docs/getting-started.md#under-a-strict-content-security-policy). |
| `className`, `style` | | | On the root element. |

### Handle

```ts
interface PdfEditorHandle {
  open(file: PdfInput, fileName?: string): Promise<void>; // replaces the document without asking
  getPdf(): Promise<Uint8Array>; // the document as Download saves it; pending redactions are applied first
  isDirty(): boolean;
  undo(): void;
  redo(): void;
}
```

## One editor per page

The editor keeps its document in a single store per page, so **only one `<PdfEditor>` can be mounted at a time**
(a second one shows a console warning and would share the same document). Several viewers can be used alongside
it.

## What is scoped and what is global

- **Styles**: `@inkvero/pdf-editor/style.css` styles only elements inside the editor's root
  (`.inkvero.inkvero-editor`); it has no global rules. Colours are `--inkvero-*` custom properties on the root (see [Theming](#theming)).
  Overlays (busy indicator, dialogs, messages, the side panels) are positioned within the editor. Menus and
  pop-ups placed next to the pointer use fixed positioning, so the editor must not sit inside an element with a
  CSS `transform`, `filter` or `contain`. Breakpoints for the small-screen layout follow the window width.
- **Dropping files** is handled on the editor's element only.
- **Keyboard and clipboard**: listeners are on the window/document but act only for events inside the editor, or
  on the page body when `globalShortcuts` is on. Text fields of the host page are never affected. Ctrl/⌘ S, O and P
  are taken over from the browser only while a document is open (O always, unless `features.open` is off).
- **Leaving the page**: a `beforeunload` prompt while there are unsaved changes, unless `warnOnUnload={false}`.
- **Browser storage** (this origin): IndexedDB `inkvero-recovery` (recovery copies, unless `recovery={false}`),
  localStorage `inkvero-signatures` (saved signature pictures), `inkvero-author` (the name on comment replies),
  `inkvero-redact-clean` (a redaction option).
- **Fonts**: the Liberation faces are registered with `document.fonts` under names starting with "Inkvero".
- **Touch screens**: while a field is edited the on-screen keyboard height is published as `--kb` on `<html>`, and
  on iOS `maximum-scale=1` is added to the viewport meta tag so focusing a small field does not zoom the page.

## Theming

The components use the Inkvero palette and stay light (they set `color-scheme: light` and have no dark theme yet).
Every colour is a custom property on the root element (`.inkvero.inkvero-editor`), so a host re-themes them by setting the
properties on its own selector for the component, which wins over the defaults:

```css
.my-app .inkvero-editor {
  --inkvero-accent: #0b7a6f;
  --inkvero-accent-strong: #08635a;
  --inkvero-accent-soft: #e0f1ee;
  --inkvero-accent-hover: #eef7f5;
}
```

| Property | Default | Used for |
| --- | --- | --- |
| `--inkvero-accent` | `#6c4cf6` | Primary buttons, active tools, focus rings, selection frames and handles, links |
| `--inkvero-accent-strong` | `#6042e8` | Hover of primary buttons, text and icons on the tint |
| `--inkvero-accent-soft` | `#efecfe` | Selected and pressed backgrounds |
| `--inkvero-accent-hover` | `#f5f3ff` | Hover backgrounds |
| `--inkvero-highlight` | `#ec4899` | The unsaved-changes dot |
| `--inkvero-ink` | `#0f172a` | Text |
| `--inkvero-ink-2` | `#56637a` | Secondary text and icons |
| `--inkvero-chrome` | `#f8fafc` | Bars, sidebar |
| `--inkvero-chrome-2` | `#f1f5f9` | Properties bar, thumbnail and outline lists |
| `--inkvero-chrome-3` | `#e2e8f0` | Hover in the lists |
| `--inkvero-line`, `--inkvero-line-strong` | `#e2e8f0`, `#cbd5e1` | Dividers; borders of inputs and outlined buttons |
| `--inkvero-field` | `#fff` | Inputs |
| `--inkvero-workspace` | `#d7dde6` | The canvas around the pages |
| `--inkvero-danger`, `--inkvero-danger-soft` | `#b42318`, `#fdecea` | Errors and destructive actions |
| `--inkvero-radius`, `--inkvero-radius-lg` | `8px`, `12px` | Controls; panels, dialogs and messages |
| `--inkvero-shadow` | soft slate shadow | Menus, panels, dialogs and messages |
| `--inkvero-font` | `Inter, 'Plus Jakarta Sans', system-ui, …` | Interface text. No font file is loaded: a host that loads Inter gets it, others get the system font. |

Keep text on `--inkvero-accent` and `--inkvero-ink-2` on the greys at 4.5:1 contrast or more. Colours that carry a
meaning in the document (search hits, form fields, link areas, the redaction mark, annotation colours, the white
page) are not themed.

## Licence

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). The fonts in `fonts/` are under the SIL Open Font
License 1.1 ([fonts/LICENSE-Liberation.txt](fonts/LICENSE-Liberation.txt)).

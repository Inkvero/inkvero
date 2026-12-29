# @inkvero/pdf-viewer

A read-only PDF viewer for React: pages, zoom, page navigation, thumbnails, bookmarks, a comments list, text
search, text selection and copy, print, download of the original file, and a password prompt for protected
files. Everything runs in the browser; the document is never uploaded.

It is built on [PDF.js](https://mozilla.github.io/pdf.js/) and contains no editing code: no pdf-lib, no OCR, no
fonts. For editing, see [`@inkvero/pdf-editor`](../pdf-editor/README.md).

## Install

```sh
npm install @inkvero/pdf-viewer
```

`react` and `react-dom` (18 or later) are peer dependencies; `pdfjs-dist` is installed with the package.

## Runtime files

PDF.js runs its parser in a web worker and reads character maps, standard fonts and image decoders at run time.
Copy them into a folder your app serves, for example in a Vite or Next.js app:

```sh
npx inkvero-copy-assets public/inkvero
```

That writes `public/inkvero/pdfjs/`. Run it again after updating the package (a `postinstall` or `predev` script
is a good place). The viewer looks for the files at `inkvero/` relative to the page by default; pass `assets` when
they live elsewhere.

## Usage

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

The viewer fills the element it is placed in: give that element a height.

### Props

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `file` | `File \| Blob \| ArrayBuffer \| Uint8Array \| string \| URL` | | The document. A string or URL is fetched. Without one an empty state shows. |
| `fileName` | `string` | from the File or URL | Name used for downloads. |
| `assets` | `string \| InkveroAssets` | `"inkvero/"` | Base folder of the runtime files, or each location: `{ pdfjs, pdfjsWorker }`. |
| `initialPage` | `number` | `1` | Page shown first. |
| `initialZoom` | `number \| "fit-width" \| "fit-page"` | `"fit-width"` | Fit width is capped at 150%. |
| `toolbar` | `boolean \| ToolbarItem[]` | `true` | Hide it, or pick and order the parts: `"sidebar"`, `"pages"`, `"zoom"`, `"search"`, `"print"`, `"download"`. |
| `sidebar` | `boolean \| "thumbnails" \| "bookmarks" \| "comments"` | `true` (thumbnails) | Start with the sidebar on a view, or closed. |
| `webAssembly` | `boolean` | `true` | With `false` the viewer never compiles WebAssembly. With the prop unset under such a policy the refused compile happens in pdf.js's worker, so a `securitypolicyviolation` listener in your page sees nothing; it shows as a console warning from the worker, and pdf.js then falls back to JavaScript by itself. See [Under a strict content security policy](https://github.com/Inkvero/inkvero/blob/main/docs/getting-started.md#under-a-strict-content-security-policy). |
| `onDocumentLoad` | `(info: { name, pageCount, title? }) => void` | | |
| `onPageChange` | `(page: number) => void` | | 1-based. |
| `onError` | `(error: ViewerError) => void` | | Failures, each with a stable `code` (see [Errors](#errors)). A document that cannot be opened also shows its message in the viewer. |
| `labels` | `Partial<ViewerLabels>` | English | The viewer's texts, for another language (see [Texts and languages](#texts-and-languages)). A missing key shows the English default. |
| `className`, `style` | | | On the root element. |

### Handle

```tsx
const viewer = useRef<PdfViewerHandle>(null);
// <PdfViewer ref={viewer} … />
viewer.current?.goToPage(3);
viewer.current?.setZoom('fit-page'); // or a number, 1 = 100%
const matches = await viewer.current?.search('invoice'); // shows the first match; '' clears
viewer.current?.print();
viewer.current?.download();
viewer.current?.getCurrentPage(); viewer.current?.getPageCount();
```

### Keyboard

While focus is inside the viewer: Ctrl/⌘ F (search), Ctrl/⌘ + / − / 0 (zoom, fit width), Ctrl/⌘ P (print the
original file), Ctrl/⌘ S (download), ← / → (previous / next page), and the usual scrolling keys. Ctrl/⌘ + wheel
zooms. Nothing is attached to the window: the host page keeps its own shortcuts.

## Texts and languages

Every text the viewer shows or speaks (visible text, tooltips, placeholders, accessible names, announcements, the
loading, empty, status and error texts) can be given through `labels`. Keys you leave out stay English. Texts with a
number or a name are functions with named arguments; numbers are plain numbers, so plural forms are yours.

```tsx
import { PdfViewer, type ViewerLabels } from '@inkvero/pdf-viewer';

const german: Partial<ViewerLabels> = {
  search: 'Text suchen',
  searchStatus: (current, total) => `${current} von ${total}`,
  commentCount: (count) => (count === 1 ? '1 Kommentar' : `${count} Kommentare`),
};

<PdfViewer file={file} labels={german} />;
```

`ViewerLabels` lists every key and `defaultViewerLabels` holds the English texts; a set typed as
`Required<ViewerLabels>` turns a key added later into a type error. The full key table is in the
[Viewer guide](https://github.com/Inkvero/inkvero/blob/main/docs/viewer.md#every-key). Without `labels` the viewer
shows and announces exactly what it did before.

### Errors

`onError` receives a `ViewerError`, an `Error` with a stable `code`, closed `details` and, where something was thrown,
the original value in `cause`. Its `message` is the text the labels give (the English message by default), and its
`name` stays `"Error"`.

| `code` | When | `details` |
| --- | --- | --- |
| `LOAD_FAILED` | The document could not be loaded: an HTTP error, an input of no supported type, a network failure, anything else while loading | `status` for an HTTP error; `reason: 'input'` for an unsupported input |
| `INVALID_PDF` | The bytes are not a PDF that PDF.js can read | |
| `PASSWORD_REQUIRED` | The user cancelled the password prompt | |
| `PRINT_BLOCKED` | Printing failed: the browser refused it, the print preview did not load, or something else went wrong | `reason: 'not-loaded'` or `'failed'` for the last two |
| `RENDER_FAILED` | A page could not be drawn (once per page and document) | `page` (from 1) |

## Styles

`@inkvero/pdf-viewer/style.css` styles only elements inside the viewer's root (`.inkvero.inkvero-viewer`); it has no
global rules. Colours are custom properties on the root; see [Theming](#theming).

## Theming

The components use the Inkvero palette and stay light (they set `color-scheme: light` and have no dark theme yet).
Every colour is a custom property on the root element (`.inkvero.inkvero-viewer`), so a host re-themes them by setting the
properties on its own selector for the component, which wins over the defaults:

```css
.my-app .inkvero-viewer {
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

## Several viewers on one page

Supported: each `<PdfViewer>` keeps its own document, zoom, search and sidebar state. They share the one PDF.js
worker location of the page (`GlobalWorkerOptions.workerSrc`): the first viewer to load a document sets it unless
the host set it before.

## Notes and limits

- Print and download use the original bytes. Printing goes through the browser's own PDF viewer in a hidden
  frame; when the browser has none or blocks it, `onError` is called with the code `PRINT_BLOCKED` and a message
  suggesting a download.
- Links in the document are followed (web addresses open in a new tab). Form fields are shown as drawn, not
  fillable; JavaScript in the document never runs.
- Search matches case-insensitively and treats any run of white space as one space. Match boxes are
  approximated from the text item's width (PDF.js does not report each glyph's position).

## Licence

Apache-2.0. See [LICENSE](LICENSE).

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
| `sidebar` | `boolean \| "thumbnails" \| "bookmarks" \| "comments"` | `true` (thumbnails) | The start value: the sidebar on a view, or closed. Read once at mount; later changes are ignored, and it is not read while `sidebarState` is given. |
| `sidebarState` | `SidebarState` | | Controlled sidebar: while it is not `undefined`, the viewer draws exactly this state (see [Your own sidebar button](#your-own-sidebar-button)). |
| `webAssembly` | `boolean` | `true` | With `false` the viewer never compiles WebAssembly. With the prop unset under such a policy the refused compile happens in pdf.js's worker, so a `securitypolicyviolation` listener in your page sees nothing; it shows as a console warning from the worker, and pdf.js then falls back to JavaScript by itself. See [Under a strict content security policy](https://github.com/Inkvero/inkvero/blob/main/docs/getting-started.md#under-a-strict-content-security-policy). |
| `onDocumentLoad` | `(info: { name, pageCount, title? }) => void` | | |
| `onPageChange` | `(page: number) => void` | | 1-based. |
| `onSearchChange` | `(state: SearchState) => void` | | Every change of the search, from the built-in box or the handle, in order (see [Your own search field](#your-own-search-field)). |
| `onSidebarChange` | `(state: SidebarState) => void` | | The sidebar changed (or, with `sidebarState`, is asked to change) from the built-in button and tabs or the handle (see [Your own sidebar button](#your-own-sidebar-button)). |
| `onZoomChange` | `(zoom: ViewerZoom, scale: number) => void` | | The zoom mode (a number or `"fit-width"` / `"fit-page"`) or the factor pages are drawn at changed, from any source: once per change. Several changes in one task are reported once, with the last factor. |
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
viewer.current?.searchNext(); viewer.current?.searchPrevious(); // the new 0-based index, -1 without matches
viewer.current?.clearSearch();
viewer.current?.getSearchState(); // { query, count, index, searching }
viewer.current?.getSidebar(); // { open, view }
viewer.current?.setSidebar('bookmarks'); // or true / false
viewer.current?.getZoom(); // { zoom, scale }
viewer.current?.print();
viewer.current?.download();
viewer.current?.getCurrentPage(); viewer.current?.getPageCount();
```

| Method | Returns | |
| --- | --- | --- |
| `goToPage(page)` | | Scroll to a page (1-based). |
| `setZoom(zoom)` | | A number (1 = 100%, from 0.25 to 4) or `"fit-width"` / `"fit-page"`. With the zoom already shown (the same mode and factor) it changes nothing. |
| `search(query)` | `Promise<number>` | Search and show the first match on or after the current page (else the first); resolves with the number of matches. |
| `searchNext()` | `number` | Show the next match, after the last the first; the new 0-based index, or -1 without matches. |
| `searchPrevious()` | `number` | Show the previous match, before the first the last; the new index, or -1. |
| `clearSearch()` | | As `search('')`, and the built-in search box is emptied. |
| `getSearchState()` | `SearchState` | The search now: `query` (as given, `''` without a search), `count` (0 while searching), `index` (0-based, -1 without a match), `searching`. |
| `getSidebar()` | `SidebarState` | The sidebar now: `open` and `view` (see [Your own sidebar button](#your-own-sidebar-button)). |
| `setSidebar(sidebar)` | | `true` opens the sidebar on its current view, `false` closes it, a view (`"thumbnails"`, `"bookmarks"`, `"comments"`) opens it on that view. Any other value is ignored. |
| `getZoom()` | `{ zoom, scale }` | The zoom mode as set and the factor pages are drawn at, as shown. |
| `print()` | `Promise<void>` | Print the original file. |
| `download()` | | Save the original file. |
| `getCurrentPage()` | `number` | The page shown now (1-based; 0 while nothing is open): the page under the reading line, about a third down the view; in `"fit-page"`, after a jump, the page jumped to until the reader scrolls (or, once the search is cleared or the zoom is set again, until the viewer's size changes). |
| `getPageCount()` | `number` | |

### Your own search field

The built-in search box and the handle share one search state, so either can start a search and the box always shows
the current one. A host with its own field hides the box with a toolbar list without `"search"` (or `toolbar={false}`)
and drives the search through the handle:

- `search(query)` searches the whole document and then shows the first match on or after the current page, else the
  first. Matching ignores case, and any run of white space matches any other. An empty or blank query clears.
  A query longer than 1,000 characters finds nothing and reads no page.
- `searchNext()` and `searchPrevious()` wrap at both ends and return the new index; with one match they scroll back to
  it and report nothing; without matches, or while a search runs, they return -1.
- While a search runs, `searching` is `true` and `count` is 0. A search that is replaced, cleared or stopped by a new
  document resolves 0; the state always describes the current one.
- `onSearchChange` is called once per change of the state, in order, including "searching" and "no matches". It
  reports every state, even one the screen does not show: a search that finishes within one render may be shown
  by its result only, while `onSearchChange` still reports the running state first. Nothing moves the focus or
  scrolls your page: only the viewer's own scroll area moves.
- Without the built-in box the viewer still announces the status to screen readers, in a visually hidden live
  region with the labels' texts (`searching`, `searchStatus`, `noMatches`). The region writes a status only when its
  text changes, so a result equal to the status already shown is not announced again. Do not announce the same status
  yourself.

<!-- example: packages/pdf-viewer/test/examples/own-search.tsx -->
```tsx
import { useRef, useState, type JSX } from 'react';
import { PdfViewer, type PdfViewerHandle, type SearchState } from '@inkvero/pdf-viewer';

// A document reader with its own find field and zoom display; the viewer's toolbar has no search box.
export function Reader({ file }: { file: string }): JSX.Element {
  const viewer = useRef<PdfViewerHandle>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<SearchState | null>(null);
  const [percent, setPercent] = useState(100);

  const status = !search || !search.query ? ''
    : search.searching ? 'Searching…'
      : search.count ? `${search.index + 1} of ${search.count}` : 'No matches';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 600 }}>
      <form onSubmit={(e) => { e.preventDefault(); void viewer.current?.search(query); }}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find in document" />
        <button type="button" disabled={!search?.count} onClick={() => viewer.current?.searchPrevious()}>Previous</button>
        <button type="button" disabled={!search?.count} onClick={() => viewer.current?.searchNext()}>Next</button>
        <button type="button" onClick={() => { setQuery(''); viewer.current?.clearSearch(); }}>Clear</button>
        <span>{status}</span>
        <span>{percent}%</span>
      </form>
      <PdfViewer
        ref={viewer}
        file={file}
        toolbar={['pages', 'zoom']}
        onSearchChange={setSearch}
        onZoomChange={(_zoom, scale) => setPercent(Math.round(scale * 100))}
      />
    </div>
  );
}
```

### Your own sidebar button

The built-in sidebar button and tabs and the handle drive one sidebar state, `SidebarState` (`{ open, view }`). A host
with its own button hides the toolbar (or leaves `"sidebar"` out of the list) and drives the sidebar through
`setSidebar()` and `getSidebar()`. There are two ways to hold the state, and `onSidebarChange` means something
different in each:

- Uncontrolled (no `sidebarState`): the viewer holds the state, and `onSidebarChange` says it **changed**. It is called
  once per change, in order, after the render that includes it. Changes made together (two `setSidebar()` calls in one
  timer, say) are drawn once and still called one by one, so a call can carry a state that was never drawn.
- Controlled (`sidebarState` given): the host holds the state, and `onSidebarChange` says it was **asked for**. It is
  called at once (inside the `setSidebar()` call or the click), once per request that differs from the current state.
  Within one task each request is computed from the previous one, so `setSidebar(true); setSidebar(false)` in one
  timer asks "open" and then "closed". The viewer changes nothing until the host sets `sidebarState`.

In both modes the state passed is frozen and is the same kind of value `getSidebar()` returns.

- `setSidebar(true)` opens on the current view (unlike the `sidebar` prop, where `true` means thumbnails), `false`
  closes, and a view opens on that view. Any other value is ignored: no change, no call, no error. It works without a
  document: the state changes, and the sidebar is drawn once a document is shown.
- `getSidebar()` returns the state now, also right after `setSidebar()` and inside `onSidebarChange`. With
  `sidebarState` it is the state as last drawn.
- Nothing is called for the start value at mount, for a document change, or when a prop changes (`sidebar`,
  `sidebarState`, `toolbar`, the file).
- The `sidebar` prop is only the start value and is read once at mount; it is not used with `sidebarState`.
- While `sidebarState` is not `undefined`, the viewer draws exactly it. A value with bad fields is drawn as open only
  when `open === true`, and an unknown view as thumbnails.
- A host that does not update its `sidebarState` in `onSidebarChange` leaves the viewer unchanged: the built-in button
  and tabs then do nothing.
- Setting `sidebarState` back to `undefined` keeps the state last drawn, and the viewer holds it itself from then on.
  Nothing is called for the switch, in either direction.
- No call through the handle moves the focus, with one exception: when a change removes the part that has the focus (a
  close while the focus is inside the sidebar, or a view change while the focus is inside the old pane), the focus
  moves to the pages (the scroll area) on a close and to the newly selected tab on a view change, without scrolling the
  page. A host button that calls `setSidebar()` keeps its focus.
- The thumbnail list keeps the current page in view by scrolling only itself, never the page around the viewer.

Known limits:

- Closing the sidebar unmounts it, so the bookmarks' expanded rows and the comments' filter text start afresh when it
  opens again.
- The state is kept across a document change. While no document is shown the sidebar is not drawn and the button is
  disabled, so `getSidebar().open` can be `true` while nothing is drawn.
- In controlled mode `getSidebar()` lags the host's `setState` until the viewer is drawn with the new prop.
- In a fit zoom mode, opening or closing the sidebar may change the zoom and call `onZoomChange` too. On a narrow
  viewer the sidebar is an overlay and changes no zoom.

The viewer holds the state, and the host's button and view picker call the handle:

<!-- example: packages/pdf-viewer/test/examples/own-sidebar.tsx -->
```tsx
import { useRef, useState, type JSX } from 'react';
import { PdfViewer, type PdfViewerHandle, type SidebarState, type SidebarView } from '@inkvero/pdf-viewer';

// A document reader with its own "Contents" button and view picker; the viewer shows no toolbar and holds the sidebar.
export function Reader({ file }: { file: string }): JSX.Element {
  const viewer = useRef<PdfViewerHandle>(null);
  // the same start as the `sidebar` prop below: nothing is called for it at mount
  const [side, setSide] = useState<SidebarState>({ open: false, view: 'thumbnails' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 600 }}>
      <div>
        <button type="button" aria-pressed={side.open} onClick={() => viewer.current?.setSidebar(!side.open)}>Contents</button>
        <select value={side.view} aria-label="Contents view" onChange={(e) => viewer.current?.setSidebar(e.target.value as SidebarView)}>
          <option value="thumbnails">Pages</option>
          <option value="bookmarks">Bookmarks</option>
          <option value="comments">Comments</option>
        </select>
      </div>
      <PdfViewer ref={viewer} file={file} toolbar={false} sidebar={false} onSidebarChange={setSide} />
    </div>
  );
}
```

The host holds the state: the viewer draws `sidebarState` and asks for every change through `onSidebarChange`:

<!-- example: packages/pdf-viewer/test/examples/controlled-sidebar.tsx -->
```tsx
import { useState, type JSX } from 'react';
import { PdfViewer, type SidebarState, type SidebarView } from '@inkvero/pdf-viewer';

// The same reader holding the sidebar's state itself: the viewer draws `side` and asks for every change.
export function Reader({ file }: { file: string }): JSX.Element {
  const [side, setSide] = useState<SidebarState>({ open: false, view: 'thumbnails' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 600 }}>
      <div>
        <button type="button" aria-pressed={side.open} onClick={() => setSide((s) => ({ ...s, open: !s.open }))}>Contents</button>
        <select value={side.view} aria-label="Contents view" onChange={(e) => setSide({ open: true, view: e.target.value as SidebarView })}>
          <option value="thumbnails">Pages</option>
          <option value="bookmarks">Bookmarks</option>
          <option value="comments">Comments</option>
        </select>
      </div>
      {/* A host that does not call setSide in onSidebarChange keeps the viewer's own button and tabs from changing anything. */}
      <PdfViewer file={file} sidebarState={side} onSidebarChange={setSide} />
    </div>
  );
}
```

### Keyboard

While focus is inside the viewer: Ctrl/⌘ F (search, when the toolbar shows the search box; without it the key is
left to your page and the browser), Ctrl/⌘ + / − / 0 (zoom, fit width), Ctrl/⌘ P (print the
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

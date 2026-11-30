# Getting started

This guide adds the Inkvero viewer or editor to a React app. The components run entirely in the browser: no server, no upload, no API key.

> The packages are not on npm yet. Until the first release, build them from the repository (`npm ci && npm run build:packages`) and install them from the packed tarballs (`npm pack -w @inkvero/pdf-viewer`, `npm pack -w @inkvero/pdf-editor`).

The full list of props, the ref handles and the events are in each package's README: [`@inkvero/pdf-viewer`](../packages/pdf-viewer/README.md), [`@inkvero/pdf-editor`](../packages/pdf-editor/README.md). This page covers the steps that are the same for both.

## 1. Install

```sh
# Viewer only
npm install @inkvero/pdf-viewer

# Editor
npm install @inkvero/pdf-editor
# OCR language data, optional: install the languages you want to offer
npm install @tesseract.js-data/eng @tesseract.js-data/deu
```

`react` and `react-dom` 18 or later are peer dependencies; install them if your app does not have them yet. PDF.js (and for the editor pdf-lib, fontkit, tesseract.js and node-forge) are installed with the package.

## 2. Serve the assets

Some files are loaded at run time instead of being bundled, so that the first page shows quickly and the heavy parts are fetched only when needed:

| Folder | Package | Size (approx.) | Loaded when |
| --- | --- | --- | --- |
| `pdfjs/`: PDF.js worker, character maps, standard fonts, image decoders, colour profiles | both | a few MB | a document is opened (maps, fonts and decoders only if the document needs them) |
| `fonts/`: Liberation fonts and their licence | editor | 4.4 MB | text in a Liberation face is shown or saved |
| `ocr/`: tesseract.js worker, engine and language data | editor | about 17 MB | OCR is started (a browser loads about 8 MB of it) |

Both packages ship a command that copies them from the installed packages into a folder your app serves:

```sh
npx inkvero-copy-assets public/inkvero
```

| Option | Effect |
| --- | --- |
| `--no-ocr` | Leave out the OCR engine and language data (OCR then fails; nothing else is affected) |
| `--no-fonts` | Leave out the Liberation fonts (text in those faces then cannot be saved) |
| `--lang eng,deu` | Copy only these OCR languages (each needs its `@tesseract.js-data/<lang>` package installed) |

Run it again after every update of the packages; a `postinstall` or `predev` script is a good place:

```json
{
  "scripts": {
    "postinstall": "inkvero-copy-assets public/inkvero"
  }
}
```

Add the folder (`public/inkvero/`) to your `.gitignore`. Keep the licence files the command copies with the assets: they are part of what you redistribute (see [Third-party licences](third-party-licenses.md)).

The components look for the files at `inkvero/` **relative to the page**. If they live elsewhere, or your app has routes at several depths, pass an absolute location with the `assets` prop: `assets="/inkvero/"`. `assets` also takes an object with each location on its own (`{ pdfjs, pdfjsWorker }` for the viewer, plus `fonts` and `ocr` for the editor).

The files must be served from your own origin, or one your Content Security Policy allows for scripts, workers and WebAssembly. Nothing is fetched from a CDN.

## 3. First render with Vite

```tsx
// src/App.tsx
import { useState } from 'react';
import { PdfViewer } from '@inkvero/pdf-viewer';
import '@inkvero/pdf-viewer/style.css';

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
      <input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <div style={{ flex: 1, minHeight: 0 }}>
        {file && <PdfViewer file={file} assets="/inkvero/" />}
      </div>
    </div>
  );
}
```

The component fills the element it is placed in, so give that element a height.

For the editor, render `<PdfEditor assets="/inkvero/" />` from `@inkvero/pdf-editor` and import `@inkvero/pdf-editor/style.css`. Without a `file` prop it shows its own open / new document screen. Pass `onSave` to receive the saved PDF bytes instead of a browser download, and `features` to hide parts you do not want (for example `features={{ ocr: false, sign: false }}`).

**One editor per page:** only one `<PdfEditor>` can be mounted at a time. Several `<PdfViewer>`s can be used on the same page, also next to an editor.

## 4. First render with Next.js

The components use browser APIs (canvas, Web Workers, IndexedDB), so they must render on the client only. In the App Router, put them in a client component and load it without server rendering:

```tsx
// app/editor/PdfEditorClient.tsx
'use client';

import { PdfEditor } from '@inkvero/pdf-editor';
import '@inkvero/pdf-editor/style.css';

export default function PdfEditorClient() {
  return (
    <div style={{ height: '100vh' }}>
      <PdfEditor assets="/inkvero/" />
    </div>
  );
}
```

```tsx
// app/editor/page.tsx
'use client';

import dynamic from 'next/dynamic';

const PdfEditorClient = dynamic(() => import('./PdfEditorClient'), { ssr: false });

export default function Page() {
  return <PdfEditorClient />;
}
```

Copy the assets into `public/inkvero` as in [step 2](#2-serve-the-assets); Next.js serves `public/` from the site root, so `assets="/inkvero/"` finds them on every route.

## 5. Theming

The stylesheets style only elements inside the component's root and have no global rules. Colours are CSS custom properties named `--inkvero-*`, set on the root element, so you can override them from a class of your own. The available properties are listed in the **Theming** section of each package README: [viewer](../packages/pdf-viewer/README.md#theming), [editor](../packages/pdf-editor/README.md#theming).

The editor's menus and pop-ups use fixed positioning: do not place it inside an element with a CSS `transform`, `filter` or `contain`.

## Next steps

- [Viewer guide](viewer.md) and [Editor guide](editor.md): what users can do with each component.
- [Features](features.md) and [Known limits](known-limits.md).
- Try both in the [playground](https://inkvero-playground.vercel.app).

# Getting started

This guide adds the Inkvero viewer or editor to a React app. The components run entirely in the browser: no server, no upload, no API key.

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

The files must be served from your own origin, or one your Content Security Policy allows for scripts, workers and WebAssembly. Nothing is fetched from a CDN. For a policy that allows no WebAssembly, see [Under a strict content security policy](#under-a-strict-content-security-policy).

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

## Under a strict content security policy

The viewer can run on a page whose policy allows no inline code, no `eval` and no WebAssembly, and the editor can open and show documents there (its editing features were not checked under such a policy). Both are checked in Chromium, WebKit and Firefox under this policy, sent as a response header on every response, the page, the worker and the data files included:

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'
```

The check is `npm run check:csp`, described in [Testing](testing.md). It also compares the first page of every test document with the same page served without a policy.

### What works with nothing to set

Documents whose pages need no WebAssembly open and behave as without a policy: embedded TrueType and CFF fonts, the standard fonts, JPEG and PNG images, vector graphics, transparency. Paging, zoom, thumbnails, bookmarks, search, text selection, links and download were checked on a document of 100 pages and gave the same results as without a policy; the 100 pages include scan pages, and those do cost a violation each time pdf.js tries WebAssembly for them, as the next section describes. Opening a password-protected document, with a wrong and then the right password, was checked on a separate one-page encrypted document and also behaved as without a policy.

### What pdf.js tries to compile

pdf.js uses WebAssembly for six kinds of content:

- ICCBased colour spaces (colour management)
- DeviceCMYK, including CMYK JPEG images
- JPEG 2000 images
- JBIG2 images
- CCITT fax images
- Type 4 (PostScript calculator) functions

Under the policy above the browser refuses the compile and pdf.js falls back to a decoder in JavaScript by itself. The page still shows, but each document with one of these kinds costs one policy violation (`script-src`, for `'wasm-unsafe-eval'`). The refused compile happens in pdf.js's worker, so a `securitypolicyviolation` listener in your page sees nothing. It shows as a console warning from the worker, and a policy with a `report-uri` or `report-to` endpoint receives it as a report. Colour-managed content then renders with the differences in the table under [What it costs](#what-it-costs). WebKit gives only a console line for a refused compile in a worker, no violation event and no report, so silence there is not proof that nothing was refused.

### `webAssembly={false}`

```tsx
<PdfViewer file={file} webAssembly={false} />
<PdfEditor webAssembly={false} />
```

With `webAssembly={false}` the component never compiles WebAssembly: it asks pdf.js for its JavaScript decoders from the start, so the six kinds above cost no violation. In the editor, OCR is then off as well, as with `features={{ ocr: false }}`, because its engine exists only as WebAssembly. Only the boolean `false` turns WebAssembly off. The default is `true`, and with the prop unset or `true` pdf.js is opened exactly as before. Set the prop before a document is opened: the viewer opens the document again when it changes, but the editor does not reopen a document that is already open. With the prop set, the check saw no WebAssembly attempt on any test document in any of the three browsers.

Each component opens its own pdf.js worker, so two components with different values share nothing. If your page sets one worker port for all of them (`GlobalWorkerOptions.workerPort`), the worker is shared and the value cannot differ per component: use the same value on every component.

### What it costs

**Colour.** pdf.js manages colour only with WebAssembly. Without it an ICC profile in a PDF is ignored, and DeviceCMYK and CMYK JPEG images use the plain conversion formula. RGB content and JPEG images in RGB are unchanged. The table compares the first page of five test documents, shown with `webAssembly={false}` under the policy above, against the same page shown with WebAssembly and no policy. The documents are written by `scripts/csp-test-documents.mjs` in the repository (the profiles are small matrix profiles written by the same script, each with a plain gamma 2.2 curve except `iccsrgbcurve`, which has the official sRGB curve (gamma 2.4 with a linear segment); the curves of the Adobe RGB and Display P3 rows are not the official ones either, and the sRGB row with the plain curve is not what a real sRGB profile costs: that is the first row), and `npm run check:csp` asserts every figure in the table in Chromium, WebKit and Firefox. The figures are the largest over Chromium 160, WebKit 27.2 and Firefox 162; they are equal in all three except Display P3, which measures 116 in Chromium and Firefox and 117 in WebKit. The pages hold saturated test colours and a photograph-like image, so the shares in the last column depend on how much of each page is coloured.

| Test document | Largest channel difference (of 255) | Share of the page's pixels that differ |
| --- | --- | --- |
| `iccsrgbcurve`: ICCBased, sRGB primaries, the official sRGB curve | 1 | 17.8 % |
| `iccsrgb`: ICCBased, sRGB primaries, a plain gamma 2.2 curve (not the official sRGB curve) | 10 | 45.6 % |
| `iccbased`: ICCBased, Adobe RGB (1998) colorants, gamma 2.2 | 143 | 45.7 % |
| `iccp3`: ICCBased, Display P3 primaries, gamma 2.2 | 117 | 45.7 % |
| `devicecmyk`: DeviceCMYK fills and image | 47 | 45.7 % |

Other wide-gamut and CMYK content shifts in the same way, by an amount that depends on the profile: ICC CMYK profiles and CMYK JPEG images were not measured.

Black and K-only greys in CMYK become slightly lighter and bluer: K 100 % goes from RGB 34, 31, 33 to 44, 46, 53. A profile that sits only inside a JPEG is applied or not by the browser's own decoder, whatever this prop says. The plain sentence: colour-managed display needs WebAssembly.

**Speed.** The JavaScript decoders give the same pixels as the WebAssembly ones. The figures here are indicative measurements, made once by hand on a computer with an Apple M1 chip in December 2026; no script in the repository produces them. For an A4 page at 300 dpi, JBIG2 and CCITT take up to about 150 ms longer. JPEG 2000 is about 4 to 6 times slower: about 1.2 s for a greyscale page and about 3 s for a colour page, against about 0.25 s and 0.5 s with WebAssembly. These are measurements of a plain generic JBIG2 region and plain CCITT; a scanner's JBIG2 with symbol dictionaries was not measured.

**Console output.** Even with WebAssembly off, pdf.js writes a warning to the console from its worker for each document with a Type 4 function, in every browser:

```
Warning: Failed to compile PostScript function to wasm, falling back to JS
```

It is not a policy violation and the result is correct. In Firefox, each page pdf.js draws also logs `The execution of microtasks on this page was reordered to avoid unsafe execution.` (shown as a JavaScript warning). It is Firefox's own warning for a stream pdf.js uses, appears with or without a policy, and is not a violation. A host whose tests fail on console output can allow these two lines.

### What the viewer needs from a policy

- **Styles:** the viewer adds no `<style>` element and no `style` attribute in markup. Its stylesheet is a file you
  serve (`style.css`), and the sizes and positions it sets at run time go through React's `style` prop, which writes
  them with the CSSOM; `style-src` does not govern that. So `style-src 'self'` is enough, as in the policy above.
- **Scripts and the worker:** `script-src 'self'` (the pdf.js worker falls under `worker-src`, which falls back to
  `script-src`), with the assets served from your own origin.
- **Fonts and pictures:** `font-src 'self'` for the fonts pdf.js loads from the assets, and `img-src 'self' data: blob:`.
- **Printing:** `frame-src blob:` (or a `default-src` that allows `blob:`); without it the print frame is refused, as
  the next section describes.

`npm run check:csp` runs the viewer under the policy above in Chromium, WebKit and Firefox, so a viewer that needed
more (an inline style element, say) would show violations there.

### Printing and where the assets come from

Printing goes through a hidden frame that shows the document from a `blob:` URL. Under the policy above that frame falls under `default-src` and is refused, whatever the prop says. Chromium reports it through `onError` (code `PRINT_BLOCKED`, "This browser blocked printing. Download the PDF and print it instead."). WebKit and Firefox do not report it reliably, so the user may see nothing happen. Download is not affected and saves the original bytes.

Serve the assets from your own origin. A worker loaded from another origin is started from a `blob:` URL, which this policy does not allow.

### Version checked

This was checked with pdf.js 6.5.438 (`pdfjs-dist`), Chromium 160, WebKit 27.2 and Firefox 162. The prop relies on pdf.js's `useWasm` option of that version. The packages accept any `pdfjs-dist` 6.x, so a scheduled run checks the newest 6.x every week; a later release that adds a use of WebAssembly this option does not govern would show there first.

## Next steps

- [Viewer guide](viewer.md) and [Editor guide](editor.md): what users can do with each component.
- [Features](features.md) and [Known limits](known-limits.md).
- Try both in the [playground](https://inkvero-playground.vercel.app).

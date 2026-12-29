# Testing

```sh
npm test                               # everything (scripts/run-tests.mjs)
node scripts/run-tests.mjs export crypt   # only test-export.mjs and test-crypt.mjs
node scripts/run-tests.mjs --no-smoke  # skip the component smoke tests
node scripts/run-tests.mjs --verbose   # show every script's full output
npm run test:smoke                     # only the component smoke tests (vitest in each package)
npm run check:bundle                   # after npm run build:packages: checks the built packages
```

Node `^22.22.2 || ^24.15.0 || >=26` is required (`.nvmrc` pins 26).

## What `npm test` runs

`scripts/run-tests.mjs` runs, in order:

1. **Every Node test script**, `scripts/test-*.mjs`, one per area. They load the real source modules with Node's built-in TypeScript type stripping and a small resolve hook that stands in for the bundler, so no build step is needed. Each prints its checks and a summary line.
2. **CSS scope**: every rule of both packages' stylesheets must be scoped under the component's root class (`.inkvero.inkvero-viewer` or `.inkvero.inkvero-editor`), so nothing leaks into the host page.
3. **copy-assets**: the `inkvero-copy-assets` script ships in both packages and the two copies must be identical.
4. **Smoke tests**: `vitest run` in `packages/pdf-viewer` and `packages/pdf-editor` (`test/smoke.test.tsx`, React Testing Library on jsdom): the components mount, take their props and expose their handles.

It prints one line per suite, with its passed, failed and skipped checks and its time:

```
test-export.mjs            ok    515 passed, 1 skipped  (18.8 s)
test-redact.mjs            ok    127 passed  (3.0 s)
```

and ends with one summary line: how many test scripts ran and passed, how many other suites (CSS scope, copy-assets, smoke tests) ran, the total of checks passed, how many groups of checks were skipped for a missing tool or file, and either `no failures` or `N suite(s) FAILED:` followed by their names. The failing checks are printed under the suite's line, and with `--verbose` or in CI the `SKIP` lines are printed too. The exit code is non-zero when any suite fails.

`npm run check:bundle` is separate because it needs built packages (`npm run build:packages`): it checks that the viewer's `dist/` imports nothing but `react`, `react/jsx-runtime` and `pdfjs-dist` and contains no editor code, that neither package imports the private `@inkvero/core` at run time, and prints the size of both packages (raw and gzip).

## Optional tools and files

Several scripts compare Inkvero's output with independent tools, or use real-world PDFs. **When something is missing, the checks that need it are skipped, never failed**: the script prints a `SKIP` line naming what is missing (`SKIP  redaction checks (missing: pdfimages)`) and the runner counts it under "skipped".

| Tool or file | Used for | Install |
| --- | --- | --- |
| [Poppler](https://poppler.freedesktop.org): `pdftoppm`, `pdftotext`, `pdfimages`, `pdffonts`, `pdfinfo`, `pdfdetach`, `pdfsig` | Rendering saved files, extracting their text, images, fonts and attachments, verifying signatures with a second implementation | `brew install poppler` / `apt-get install poppler-utils` |
| OpenSSL | Making test certificates and verifying the signature blobs | Usually preinstalled |
| libjpeg tools (`cjpeg`, `djpeg`) | Standing in for the browser's JPEG encoder and decoder in the reduced-size tests | `brew install jpeg` / `apt-get install libjpeg-turbo-progs` |
| `unzip` | Checking the ZIP files Split and Export as images write | Usually preinstalled |
| The GNU Bash manuals in `/usr/share/doc/bash/` (`article.pdf`, `bashref.pdf`, `builtins.pdf`, `rose94.pdf`, …) | Real-world fonts that generated fixtures do not have: Type 1C subsets, TeX fonts without space glyphs, text inside form XObjects | Ship with macOS. Set `INKVERO_BASH_DOC` to use another folder (or an empty one, to try the skips). Not redistributed here. |
| git | A few checks compare a module with its committed version | Skipped in a checkout without commits |

Tools are looked up on `PATH` (`scripts/lib/tools.mjs`). CI installs Poppler, the libjpeg tools and `unzip` on Ubuntu, so only the checks that need the Bash manuals are skipped there. Before changing the export, rewrite, redaction, compression or signing engines, run the suite on a machine that has everything (macOS with Poppler and libjpeg from Homebrew).

## What each script covers

| Script | Covers | Optional |
| --- | --- | --- |
| `test-export` | The export engine: objects, fonts, forms, links, rotation and crop, outline | Bash manuals, git |
| `test-rewrite` | *Rewrite text* replace and the content-stream reader, on real-world files and generated form, Type 3 and vertical-text fixtures; the file does not grow | Poppler (whole script), Bash manuals |
| `test-reflow` | *Edit text* lift, the *Cover* rewrap and push-down | Bash manuals, git |
| `test-replace-geom` | Search and Cover boxes on deskewed pages | |
| `test-formsearch` | Find and replace in form field values | |
| `test-redact` | Redaction: text, images, paths, annotations, fields, font cleaning, the raster fallback, document cleaning, the app side | Poppler (whole script), Bash manuals |
| `test-crypt` | Password security: the primitives, every revision on committed fixtures, AES-256 writing | Poppler, Bash manuals |
| `test-sign` | Digital signatures: RSA and EC signing, checking, tamper detection, stale signatures | Poppler (`pdfsig`), OpenSSL, Bash manuals |
| `test-signature` | The signature picture helper: pixels, strokes, faces, background removal, the saved list | |
| `test-geom` | Deskew geometry: matrices, `skewPages`, grow | |
| `test-deskew` | Skew detection on generated scans | Poppler and Bash manuals (whole script) |
| `test-ocr` | The OCR text layer geometry, and a real recognition run with the bundled engine (`--no-tesseract` skips it) | Poppler, Bash manuals |
| `test-annots` | Existing annotations: placement, conversion, hiding in PDF.js, export | |
| `test-comments` | The comments panel list | |
| `test-forms` | Tab order, calculated fields, a form's own calculations and formats, the caret annotation | |
| `test-decor` | Headers, footers, page numbers and watermark: layout, state, export | |
| `test-outline` | Bookmark tree operations | |
| `test-files` | Images to pages, pages to images, split, ZIP | Poppler and `unzip` (whole script) |
| `test-compress` | Reduced-size download | Poppler and libjpeg tools (whole script), Bash manuals |
| `test-ranges` | Page-range parsing for Extract and Split | |
| `test-select` | Multiple selection: group move, align, distribute, resize, restyle | |
| `test-textline` | The line a triple-click selects | Bash manuals |
| `test-autosave` | Recovery copies: helpers, several tabs over an in-memory IndexedDB | |
| `test-touch` | Pinch maths, tap / double-tap / long-press, hit sizes | |
| `test-viewer` | The viewer's document logic: loading with and without a password, page sizes, search matches and boxes, bookmarks, comments with replies, links | |
| `test-labels` | No text of the viewer is written outside `packages/pdf-viewer/src/labels.ts`: no JSX text, no string with a letter outside a closed set of places (imports, keys, types, comparisons, class names and other attributes that are never shown, style objects, lower-case tokens, and these platform calls by argument position: the first argument of `getContext`, `matches`, `closest`, `querySelector`, `querySelectorAll` and `setData`, the second and third of `window.open`, the right side of an assignment to `.className`, the `rootMargin` of the options of `new IntersectionObserver`, and the colour template `cssColor` in `doc.ts`), and no literal at all where text is shown or spoken, even in one of those places. It first checks itself on the 0.3.0 sources and on five planted literals | git (the 0.3.0 check: skipped locally when the tag `v0.3.0` is missing, a failure when `CI` is set) |

Test outputs (rendered pages, saved PDFs) go to `node_modules/.tmp/`, so they never end up in a commit.

## Fixtures

- Most fixtures are generated by the tests themselves with pdf-lib, or by helper scripts in `scripts/` (for example `make-skewed.mjs` for tilted scans).
- Small committed fixtures live in `scripts/fixtures/`. Only add files you made yourself, or files whose licence allows redistribution, and say where they come from in the pull request.
- Do not commit third-party PDFs (manuals, forms from other products, real documents). If a test needs such a file, read it from where it is installed and skip when it is missing (`needs()` in `scripts/lib/tools.mjs`).

## Checking in a browser

Beyond the smoke tests and the two browser checks below (content security policy, labels), the UI (pointer handling, rendering, dialogs) has no automated browser tests yet. Before opening a pull request that changes it, run `npm run dev` and check the change by hand in the development app. In the pull request, say which browser you used; checks in Safari and Firefox are especially welcome, since the project is verified in Chrome only so far.

### Content security policy check

`npm run check:csp` runs Chromium and WebKit by default, and Firefox when you name it with `--browsers`. It opens the viewer and the editor in real browsers on a page served with a strict content security policy: the policy is sent as a response header on every response, the page's own files and the pdf.js worker included. It needs the built packages and Playwright's browsers:

```sh
npm run build:packages
npx playwright-core install --with-deps chromium-headless-shell webkit firefox   # once
npm run check:csp                                  # Chromium and WebKit
npm run check:csp -- --browsers chromium,webkit,firefox   # all three
npm run check:csp -- --browsers firefox --docs jbig2,type4
```

The policy is `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`. The test documents are generated at run time by `scripts/csp-test-documents.mjs` (fonts from `packages/pdf-editor/fonts` and the `source-sans` development dependency, both under the SIL Open Font License; everything else is made by the script), and the host page is `scripts/csp-host/`.

For each document the check reports the WebAssembly attempts (an init script wraps the `WebAssembly` entry points in the page, and the check's server puts the same wrapper in front of the pdf.js worker's file), the `.wasm` files requested, the `securitypolicyviolation` events, the reports of a Report-Only twin of the policy (Chromium sends a worker's violations as reports) and the console lines about the policy, and compares the first page's pixels with the same page served without a policy.

- Documents that need no WebAssembly (embedded TrueType and CFF fonts, the standard 14 fonts, JPEG, PNG with and without alpha, vector graphics, a transparency group, an sRGB output intent) must show none of it and be pixel-equal.
- Documents pdf.js decodes with WebAssembly when it can (ICCBased colour with a matrix profile, DeviceCMYK, JPEG 2000, JBIG2, CCITT, a Type 4 function) must show an attempt, and the browser's refusal of it: a violation event, a report, or a console line (pdf.js's own "failed to compile" line counts, since WebKit shows nothing else for a Type 4 function). Without the attempt the check could not tell a viewer that avoids WebAssembly from one that is not asked to; without the refusal it could not tell that the policy is enforced at all (add `'wasm-unsafe-eval'` to the policy in a local copy and the check fails). The refusal is required for all six kinds; for a Type 4 function, which pdf.js compiles from memory with no request, the only trace in WebKit is pdf.js's own "failed to compile" line. Pages with ICCBased or DeviceCMYK colour may differ from the unrestricted rendering, because colour management is done in WebAssembly; the check does not fail on that, but with the prop set it measures the largest channel difference against the page with WebAssembly on and no policy and fails if it exceeds the figure in [Getting started](getting-started.md#what-it-costs).
- A document of 100 pages with scan pages is paged through, zoomed, searched, selected and copied from, followed through a link, and downloaded; every page's pixels equal those without the policy.
- The check runs twice: once with the prop unset, where the documents above must show an attempt, and once with `webAssembly={false}`, where no document may show a WebAssembly attempt, a violation or a report, and every page must equal the same page without a policy and with the prop set. `--half unset` or `--half set` runs one of the two; `--props '{...}'` runs a single half with those props for the viewer and the editor and expects no WebAssembly attempt.
- The editor opens the same documents in both halves (first page only), and a separate one-page password-protected document is opened with a wrong and then the right password. Printing is recorded, not asserted: under this policy the browser refuses the frame printing uses.

WebKit raises no `securitypolicyviolation` event and sends no report for a compile that a worker's policy refuses; it prints a console line instead. Zero events in WebKit therefore proves less than zero events in Chromium, which is why the check counts the attempts themselves and the console lines as well.

### Labels check

`npm run check:labels` opens the built viewer in Chromium on a page served with the same strict policy, walks it through every state (empty, loading, the password prompt, every kind of load error, the toolbar, search, each sidebar view, links, printing) on documents it generates, and does so twice: as an Apple device and as another system, so both forms of the shortcut tooltips are seen. It needs the built packages and Chromium, and fetches the released `@inkvero/pdf-viewer` it compares with (`--base <version>`, default 0.3.0) with `npm pack`:

```sh
npm run build:packages
npx playwright-core install --with-deps chromium-headless-shell   # once
npm run check:labels
npm run check:labels -- --self-check --work /some/folder
```

- **Texts:** with a label set in which every text is a marker, no text holding a letter may remain once the markers are removed: in the text and shown attributes ever written under the viewer (a recorder is installed before it mounts, so short states are caught), in Chromium's accessibility tree, in the live regions and in the messages given to `onError`. The documents' own data is written as markers too. Excepted by place only: the page's own text, a web link's address, and what the check types into the two search fields.
- **Keys:** every key of `ViewerLabels` must show its marker somewhere; `errorPrintNotLoaded` and `errorRender` are reached in the component tests instead.
- **Errors:** every error given to `onError` has a code, details with closed values only, and a cause where something was thrown, and none is given while the password prompt is open.
- **Changed labels:** after a new label set is passed to a mounted viewer, every place shows it.
- **Same as released:** without labels, each state must show and announce what the released build does (elements, attributes and text, the accessibility tree, the live regions, the errors), apart from how text is split into text nodes and the new error fields and calls.
- **Accessibility:** with a German label set, axe-core must find no violation that the released build without labels does not have.
- `--self-check` also runs the marker walk on the released build, which ignores labels: it must find a text outside a marker in every state, or the check would prove nothing.

The host page is `scripts/labels-host/`; the report is written to `report.json` in the working folder (`--work`, default `node_modules/.tmp/labels-check`).

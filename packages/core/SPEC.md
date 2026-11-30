# Inkvero: coordinate model and object rendering

How the editor (`packages/pdf-editor/src`) places what it draws on a page, and how each kind of object looks in the
editor and in the saved PDF. Read this before changing `components/PageView.tsx`, `export.ts` or `replace.ts`.
The viewer (`packages/pdf-viewer`) uses only the part about pdf.js text layers: it shows pages as they are, with no
objects, user rotation, crop or skew.

## Where things live
- `packages/pdf-editor/src/types.ts`  data model (`PageRec`, `Obj`, `DocState`, `UI`) and the shared text-layout constants
- `packages/pdf-editor/src/store.ts`  the undoable document store: `useStore(sel)`, `getState`, `setDoc`, `setUI`,
  `checkpoint(key?)`, `undo` / `redo`, `resetDoc`, `addObj` / `updateObj` / `replaceObj` / `removeObj`, `uid`
- `packages/pdf-editor/src/pdf.ts`    loaded files (`sources[]`, `addSource`, `addBlankSource`, `getPage`), page sizes
  (`baseSize`, `fullSize`, `viewSize`), `makeViewport`, the skew helpers
- `packages/pdf-editor/src/geom.ts`   object geometry: `moveObj`, `setBox`, `withPts`, `ptsBox`, `localSize`,
  `arrowHead`, `GLYPHS`; the matrix helpers come from `packages/core/src/matrix.ts`
- `packages/pdf-editor/src/ops.ts`    object and page operations: `makeObj`, `styleObj`, `deleteObj`, `duplicateObj`,
  `rotatePage`, `deletePage`, `movePage`, `insertBlankAfter`, `cropPage`, `resetCrop`, `skewPages`
- `packages/pdf-editor/src/export.ts` `buildPdf(): Promise<Uint8Array>`, the saved file (pdf-lib)

## Coordinate model
Every `Obj` lives in its page's **visible display space**: origin top-left of the page as shown (after user
rotation and crop), y down, 1 unit = 1 PDF point, independent of zoom. `x,y,w,h` is the axis-aligned bbox.
`rot` only rotates the *content* of text/image/check inside that bbox (local box `localSize(o)`, centred,
rotated clockwise). Lines/arrows/freehand carry absolute `pts`; their bbox is derived (`withPts`).
A page may also carry `skew` (deskew, a small angle in degrees, clockwise as displayed). Order: PDF user space
-> `/Rotate` + `rot` -> **skew** (rotation of the content about the centre of the source page; by default the page
box is unchanged, corners that leave it are clipped, the wedges are white; with `grow` the full page becomes the
bounding box of the turned page, the source page centred in it with margins `growOf(rec)`, and the export enlarges
MediaBox/CropBox to match) -> `crop` -> visible display space. `baseSize` is the source page's size (with `rot`),
`fullSize` includes the margins; `makeViewport` adds them as an offset, `userSkew` ignores them. So
objects and the crop live in the *straightened* space and are never tilted. `makeViewport` knows nothing of
skew: render with `page.render({ transform: skewTransform(rec, scale) })`, map points with
`pageMatrix(page, rec, scale)`, export by wrapping the page content in `userSkew(page, rec)`. Change skew and grow only
through `skewPages` / `skewPage` (ops.ts), which carry objects and crop along. Read it with `skewOf(rec)`.
The editor draws a scale-1 overlay and applies CSS `transform: scale(zoom)`.

## How each object type looks (editor and exported PDF must match)
- text: lines split on `\n`, no wrapping, font `CSS_FONT[o.font]`, `o.size`px, line-height `TEXT_LINE`,
  padding `TEXT_PAD`, colour `o.color`, bold/italic. bbox is measured from the DOM.
- whiteout: rect filled `o.fill` (white). rect / ellipse: optional fill `o.fill`, stroke `o.color` width `o.stroke` (0 = none).
- line / arrow: stroke `o.color`, width `o.stroke`, round caps; arrow = shaft to `arrowHead().base` + filled triangle.
- freehand: polyline through `pts`, round caps and joins.
- image: `o.src` stretched over the local box. check: `GLYPHS[o.glyph]` in the local box, colour `o.color`.
- highlight: rect filled `o.color`, 40% opacity, multiply blend. underline: line along the bbox bottom edge;
  strike: line through the bbox vertical middle (both `o.color`, width `o.stroke`).
- link: invisible in the PDF (link annotation); editor shows a dashed blue box. `o.text` = URL or page number.
- field: an AcroForm field in the PDF; editor shows a placeholder box labelled with kind + name.
- note: sticky-note icon `NOTE_SIZE` square in `o.color`; `o.text` is the comment (PDF Text annotation).

## Page surface contracts
- `PageView` (`components/PageView.tsx`) renders one page: its root element has `id={"page-" + rec.id}`, class
  `page`, and CSS size `viewSize(rec) * zoom`.
- The scroll container of the pages has `id="viewer"`; `actions.ts` (`scrollToPage`, `fitWidth`, `setZoom`) finds the
  pages through these ids. Components under `components/` that draw on a page do not import `actions.ts`.
- The editor draws its overlay at scale 1 and applies CSS `transform: scale(zoom)`; the same holds for the pdf.js
  text layer (`components/TextLayer.tsx`, and `Page.tsx` in the viewer): pdf.js lays the spans out in the page's
  unrotated box, and one CSS matrix (flip, viewport, skew) takes that box into the layer's display space.

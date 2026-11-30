# Inkvero brand assets

The mark is a white document with a folded corner, a fountain-pen nib drawn across the page and an ink wave that sweeps out under it. It sits on a rounded tile with a purple-to-blue gradient. `brand-board-reference.png` is the reference board the SVGs were drawn from.

All SVGs are hand-built from plain paths with a `viewBox`. They embed no raster images and need no fonts, because the wordmark and tagline are converted to outlines.

## Files

| Path | Use |
| --- | --- |
| `mark/inkvero-mark.svg` | White mark for coloured or dark backgrounds (the nib and ink are cut out). |
| `mark/inkvero-mark-primary.svg` | Outline mark in the primary gradient for light backgrounds. |
| `mark/inkvero-mark-mono.svg` | Outline mark in `currentColor`, for one-colour use (UI, print, embossing). |
| `icon/inkvero-icon.svg` | App icon: gradient tile and white mark. The default everywhere. |
| `icon/inkvero-icon-light.svg` | Light tile with the outline mark. |
| `icon/inkvero-icon-dark.svg` | Navy tile with the white mark. |
| `icon/inkvero-icon-small.svg` | Simplified icon for 16 to 32 px: a bigger page, a solid nib and no slit. |
| `icon/favicon.svg`, `icon/favicon.ico` | Favicons. The `.ico` holds 16 and 32 (small icon) and 48 (full icon). |
| `icon/png/inkvero-icon-{16…512}.png` | Raster exports. 16 and 32 come from the small icon. |
| `icon/png/apple-touch-icon.png` | 180 × 180, full-bleed and opaque (iOS rounds the corners itself). |
| `icon/png/inkvero-icon-maskable-512.png` | Full-bleed, with the mark inside the central 80 % safe zone (`"purpose": "maskable"`). |
| `logo/inkvero-logo.svg` | Lockup: icon and dark wordmark, for light backgrounds. |
| `logo/inkvero-logo-dark.svg` | Lockup for dark backgrounds: white mark and white wordmark. |
| `logo/inkvero-wordmark.svg` | Wordmark on its own (`#0F172A`). |
| `social/og-image.svg`, `social/og-image.png` | Open Graph card, 1200 × 630. |
| `social/github-social-preview.png` | GitHub social preview, 1280 × 640. |
| `feature-icons/*.svg` | 24 × 24 outline icons with a 2 px stroke in `currentColor`: edit, text, image, insert-page, organize, crop, sign, protect, annotate, merge, split, convert, print, redact, ocr, deskew, forms, bookmark, comment, search, compress, watermark, header-footer. |
| `tokens/inkvero-colors.css`, `tokens/inkvero-tokens.json` | Palette, icon gradient, and light / dark semantic aliases. |

## Clear space and minimum size

- **Clear space:** keep at least 25 % of the icon's height free on every side of the icon and the lockups. In a lockup that is the gap between the icon and the wordmark.
- **Icon:** use the full icon from 48 px up. From 16 to 32 px, use `inkvero-icon-small.svg`.
- **Lockup:** 24 px tall at the smallest on screen, 8 mm in print. Below that, use the icon alone.
- **Wordmark:** 80 px wide at the smallest.

## Palette

| Name | Hex | Role |
| --- | --- | --- |
| Primary | `#6C4CF6` | Brand colour, outline mark, focus |
| Primary deep | `#6042E8` | Links, pressed states |
| Accent | `#06B6D4` | Secondary emphasis |
| Highlight | `#EC4899` | Sparing highlights |
| Text | `#0F172A` | Body text, wordmark on light backgrounds |
| Subtle | `#64748B` | Secondary text |
| Surface | `#F1F5F9` | Light panels |
| Navy | `#0E162D` | Dark tile and dark surfaces |
| Icon gradient | `#C455EA` → `#6846E5` → `#1B90F0` | Tile, 135° (full stop list in the tokens) |

## Typography

Use Inter for the interface and documents, with Plus Jakarta Sans as the alternative. The wordmark is Inter Display ExtraBold with slightly tightened tracking, converted to outlines. Don't retype it.

## Do and don't

- Do use the gradient icon by default, the white mark on brand or dark colours, and the outline mark on light ones.
- Do scale the files proportionally and keep the clear space.
- Don't recolour, restyle, outline, add shadows to or rotate the mark or the wordmark.
- Don't change the spacing or proportions of the lockup, or set the name in another typeface.
- Don't put the mark on busy images or on backgrounds with low contrast.

## Licence

Brand assets © the Inkvero project. The Inkvero name and logo may be used to refer to the project; do not use them in a way that suggests endorsement.

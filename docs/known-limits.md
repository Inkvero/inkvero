# Known limits

What Inkvero does not do, or does only partly. The security-relevant sections ([Redaction](#redaction), [Digital signatures](#digital-signatures), [Passwords and encryption](#passwords-and-encryption), [Recovery copies](#recovery-copies)) are written to be precise: please read them before relying on these features. If you find a limit that is not listed here, or a statement here that is wrong, please [open an issue](https://github.com/Inkvero/inkvero/issues) (or, for a security problem, follow [SECURITY.md](../SECURITY.md)).

- [Browsers and devices](#browsers-and-devices)
- [Redaction](#redaction)
- [Digital signatures](#digital-signatures)
- [Passwords and encryption](#passwords-and-encryption)
- [Recovery copies](#recovery-copies)
- [Find and replace, and editing text](#find-and-replace-and-editing-text)
- [Fonts and scripts](#fonts-and-scripts)
- [OCR](#ocr)
- [Existing annotations](#existing-annotations)
- [Forms](#forms)
- [Pages and deskew](#pages-and-deskew)
- [Headers, footers and watermark](#headers-footers-and-watermark)
- [Bookmarks and links](#bookmarks-and-links)
- [Images, reduced size and split](#images-reduced-size-and-split)
- [Selection and touch](#selection-and-touch)

## Browsers and devices

- Verified in desktop **Chrome** only. Safari and Firefox are expected to work but have not been verified.
- Touch input has been tested with simulated touch events, not on real tablets or phones. There is no touch way yet for arrow-key nudges, select all, copying objects between pages, or dragging bookmarks.

## Redaction

What applying a redaction does is described in [Features: Redaction](features.md#redaction). What it does **not** do:

- **Partly covered letters.** A letter is removed when a box covers a quarter of it or more (or its centre). Letters a box only grazes stay.
- **Width of the removed text.** The rest of the line does not move, so where the next letter starts still shows how wide the removed text was. No number in the file equals the removed width, but the layout itself gives it away.
- **Letter shapes in fonts.** In the fonts that showed removed text, the shapes of letters that only the removed text used are emptied for TrueType and CID-keyed CFF fonts embedded as Type0 (common in modern files). Older kinds (simple TrueType, Type 1 and Type 1C, typical of TeX and groff output) keep those shapes; the notice says so. Font width tables are not changed.
- **Vector graphics.** Paths lying entirely inside a box are removed. Paths only partly under a box, shadings and vector patterns stay in the file, covered by the black box. Clipping paths are never changed.
- **Images.** Pixels under the box are set to zero in the image data. A small inline image the box touches that cannot be decoded is removed whole. JPEG 2000, JBIG2 and CCITT images under a box cause the page to be turned into an image instead.
- **Pages turned into images.** A page that cannot be edited with certainty (for example Type 3 fonts, tiling patterns that draw text or images, or a graphic painted twice that would need different edits) is replaced by a rendered image of the page (about 200 dpi) with the boxes burnt in. Its text is no longer selectable until you run OCR.
- **Form fields.** A field with a widget under a box is emptied. If the same field also has widgets elsewhere, those stay but lose the value.
- **Document-level data.** Bookmarks, named destinations, page labels and form-field scripts are **never** changed. Document properties, metadata, attachments and document scripts are removed only when *Also clean document properties* is ticked. After applying, the notice lists bookmarks, field values and comments that still contain a removed word, so you can deal with them by hand.
- **Undo.** Until the document is closed, undo brings the unredacted content back. Marks that have not been applied yet remove nothing: the content under them is still in the document and in its recovery copy (see [Recovery copies](#recovery-copies)).
- **Cover and whiteout are not redaction.** *Cover* replace and the whiteout tool only paint over content: the old text and images can still be extracted from the saved file. Use *Redact*, or *Rewrite* for a search-and-replace that really changes the text (except in hidden text, such as a scan's searchable text layer, which *Rewrite* leaves alone).

## Digital signatures

- **Format.** Signatures are written as `adbe.pkcs7.detached` (a detached CMS / PKCS#7 signature over the byte range of the file), not as PAdES / `ETSI.CAdES.detached`.
- **Signing time** comes from the computer's clock. No timestamp from a timestamp authority is added.
- **No long-term validation.** No revocation information (OCSP, CRL) or long-term validation data is added, because nothing is fetched from the network.
- **Checking is limited to integrity.** The *Signed* chip tells whether the file still matches each signature (the digest over the signed byte range, and the signature over it with the signer's public key). It also notes whether the signing time lies inside the certificate's validity and whether the certificate is self-signed. It does **not** tell who the signer is: there are no trusted root certificates, and the certificate is not checked for trust or revocation.
- **Key types.** RSA keys sign with PKCS#1 v1.5 and SHA-256. EC keys sign on P-256, P-384 and P-521 only. Ed25519, Ed448, brainpool, secp256k1, DSA and GOST keys can neither sign nor be checked. RSA-PSS signatures are checked but not produced.
- **One signature per download.** Signing an already signed file replaces its signature. Changing a signed document and saving it removes the old signature (you are told first).
- **Not combined** with a password or a reduced-size download.
- The visible signature box has a fixed size and uses Helvetica only.

## Passwords and encryption

- **Reading**: the standard password security of PDF 1.1 to 2.0 (RC4 40 to 128 bit, AES-128, AES-256). Certificate (public-key) encryption is refused.
- **Decrypted on open.** A protected file is decrypted once, when it is opened. Its permission restrictions (no printing, no copying, no editing, …) are therefore **not enforced** by the editor.
- **Saved without a password** unless you choose *Download with password…*. That writes AES-256 (revision 6) with the one password you enter as both the open and the owner password, and with every permission granted.
- **Extract and print** are never encrypted.
- While the document has unsaved changes, its recovery copy holds the **decrypted** file (see the next section).

## Recovery copies

- While a document has unsaved changes, a copy of it is kept in the browser's IndexedDB storage, one per tab, so that a closed, reloaded or crashed tab can be restored. The copy includes the PDFs the document was built from, a password-protected one in **decrypted** form. Redaction marks that have not been applied yet are stored as marks, so the content under them is still in the copy until you apply them.
- The app that embeds the editor can turn recovery copies off (`recovery={false}`).
- It never leaves the computer. It is deleted when you download the document or choose *Discard* on the recovery banner. Copies of up to five closed tabs are kept; older ones are deleted at startup.
- It is not written where the browser blocks storage (for example some private windows) or when it does not fit; the tab tells you once.
- When another Inkvero tab is open, the recovery banner can take up to about two seconds to appear.
- Other things kept in the browser: up to 10 saved signature pictures, the name you use for replies, and a few settings. None of them leaves the computer.

## Find and replace, and editing text

- **Letters the font lacks.** Embedded fonts are usually subsets: a replacement can only use letters the document already draws in that font. *Rewrite* skips such matches and names the missing letter. *Cover* keeps the document's font and sets only the missing letters in a similar standard font, and reports how many replacements that touched. A non-embedded font of the standard 14 or of their usual Windows names (Times New Roman, Arial, Courier New) offers its whole encoding. A letter keeps the width the file's `/Widths` gives it; where `/Widths` gives 0 to a code the document never draws (a placeholder some writers use), the letter gets its standard width and the edited file writes that width into `/Widths`. Codes outside `FirstChar`..`LastChar`, or past the end of a short `/Widths`, are treated as missing, and so is a code the document draws with width 0 under another character.
- **Long lines.** *Rewrite* never rewraps: a longer replacement runs past the right margin. *Cover* rewraps the paragraph and moves the text below it down when needed, but on a page that is already full there is nowhere to move it: the longer line then runs past the right margin and is reported. Text moves only within its page; flowing text onto the next page is not supported.
- **Lists in Cover's rewrap.** A bullet in front of a line's text ("•", "▪", "◦" and similar marks, or any character in a symbol font such as Symbol or Wingdings, followed by a space) stays where it is, and the item's text is rewrapped beside it. Numbered list items ("1.", "a)") and items marked with an ASCII hyphen or asterisk are not treated as list items: their number or hyphen is rewrapped as part of the text, so a continuation line can start under it rather than under the text.
- Moved and edited text is set ragged right, even when the original was justified.
- *Cover* skips text shown at a slant.
- *Rewrite* leaves alone: Type 3 fonts, vertical text, hidden text (text render modes 3 and 7, such as a scan's searchable text layer), matches inside a ligature, text in annotation appearances, tiling patterns, inline forms, and a shared graphic whose uses would need different edits. It reports how many matches it left.
- **Counts differ by method.** *Rewrite* and *Cover* find text in different ways and may count letter-spaced text differently: *Rewrite* reads the page's text operators and finds a word whose letters are set apart, *Cover* uses the page's text as the viewer extracts it, which can split such a word into single letters. The find panel counts with the method that is chosen.
- *Rewrite* also changes the page's own text under a line made editable with *Edit text*, where the patch hides it, so the old words leave the file there too. Those hidden matches are not in the find count or in the number replaced.
- *Rewrite* moves a footnote mark, superscript or subscript (a smaller run raised or lowered on its line) together with the text it follows and what comes after it, so a longer or shorter replacement keeps the gaps around the mark. A match never spans a mark's edge.
- A line that runs under a table cell's border is reported only as past the paragraph edge. Centred and right-aligned lines keep their start, not their alignment, when the replacement changes their width.
- Find and replace does not find a match that runs across a line break or over a hyphen at the end of a line, and *Cover* does not yet count, highlight and replace from the same reading of the page as *Rewrite*.
- In find and replace over form fields, only text field values are covered (not dropdown, list, checkbox or password values); read-only fields are left as they are.
- **Edit text** lifts a line or paragraph into a text box placed over a patch: like *Cover*, the original stays in the file underneath. While a box is being edited the browser picks fallback letters itself, so widths can differ slightly until the box loses focus. After *Edit text*, a line's pieces can be separate text boxes, and *Rewrite* does not move one box when the text of another changes.
- In a small-caps font, a missing lower-case letter is set as a capital at a smaller size.

## Fonts and scripts

- The bundled fonts cover Latin (with its extensions), Greek and Cyrillic.
- Text you type in scripts they do not cover (Chinese, Japanese, Korean, emoji, …) or that needs shaping (Arabic, Hebrew, combining accents) is saved as a sharp image of the text rather than as selectable text.

## OCR

- English and German only, and only the languages whose `@tesseract.js-data/*` package the app installed and copied.
- A page is read as it is shown: a sideways scan must be rotated upright first.
- Words the engine is unsure of (confidence under 45%) are left out.
- The invisible text uses Helvetica's character set (WinAnsi: Western European letters); other characters are dropped.
- Recognising a page that already has text adds the new text on top, so search may find a word twice.
- It takes a few seconds per page (the first page after the page loads takes longer while the engine starts). The OCR files add about 17 MB to the assets; a browser loads about 8 MB of them, on first use.

## Existing annotations

- Stamps, polygons, polylines, squiggly underlines and file attachments can be commented on and deleted but not turned into editable objects.
- A text box's (FreeText) text is changed through *Make editable*, not edited in place.
- Two copies of the same source page share deletions, edits and replies.

## Forms

- A document's own scripts are never run. Calculations and formats beyond the standard ones (sum, product, average, minimum, maximum, simple arithmetic; number, percent, date, time, special formats; range hints) are left alone, and such fields stay typeable.
- List boxes you add allow one selection; list boxes already in the file keep multiple selection.
- Form fields of an added PDF stay fillable, but its signature fields are flattened into the page, and a field that cannot be carried over is flattened. XFA forms are not carried over.

## Pages and deskew

- Deskew either keeps the page size (corners that turn out of the page are cut, the wedges are white) or grows the page box.
- "Apply this angle to all pages" turns every page by the change shown on the current page, not to the absolute angle.
- On a straightened page, a few existing annotations stay upright in the saved file while the editor shows them turned: text boxes without an appearance stream that carry their own rotation or non-Western text, and widgets that are locked. Line endings of annotations without an appearance stream are not drawn.

## Headers, footers and watermark

- One setting per document. Once saved, they are ordinary page content.
- A watermark behind the content is hidden wherever the page paints its own background (scans, many exported PDFs), although the editor still shows it there.
- Watermark text and tall pictures are not fitted to the page.

## Bookmarks and links

- When links or bookmarks point at removed pages they are dropped. References to pages in other places (article threads, page actions) are left alone.
- Merged documents lose the per-file headings of their outlines once the outline is edited.

## Images, reduced size and split

- Images that become pages read their resolution from JFIF, PNG pHYs or EXIF; an image without that information is placed at 72 dpi.
- **Export as images** limits each picture to about 40 megapixels: a very large page is exported at a lower resolution than chosen.
- **Reduced size** leaves untouched: 1-bit, stencil, colour-key, small and few-colour images, JPEG 2000 / JBIG2 / CCITT images, and images also used in annotations or patterns. Fonts are never changed.
- **Split** builds ZIPs in memory without ZIP64, which limits very large outputs. Splitting at bookmarks uses levels 1 to 3.

## Selection and touch

- Align works across pages; distribute and group resize are off while a selection spans pages.
- Text under a whiteout can still be selected by dragging into it from the side. Text in form fields and annotations is not selectable.

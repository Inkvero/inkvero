# Features

Everything Inkvero does, grouped by task. The viewer (`@inkvero/pdf-viewer`) has the features under [Reading](#reading); the editor (`@inkvero/pdf-editor`) has all of them. What each feature does not do is in [Known limits](known-limits.md).

All of it runs in the browser. Nothing is uploaded.

- [Reading](#reading)
- [Opening, creating and combining](#opening-creating-and-combining)
- [Pages](#pages)
- [Page numbers, headers, footers and watermark](#page-numbers-headers-footers-and-watermark)
- [Adding content](#adding-content)
- [Editing the document's text](#editing-the-documents-text)
- [Find and replace](#find-and-replace)
- [Fonts](#fonts)
- [Annotations and comments](#annotations-and-comments)
- [Forms](#forms)
- [Signature helper (picture)](#signature-helper-picture)
- [Redaction](#redaction)
- [OCR](#ocr)
- [Digital signatures](#digital-signatures)
- [Passwords](#passwords)
- [Saving in other forms](#saving-in-other-forms)
- [Recovery](#recovery)
- [Touch screens](#touch-screens)

## Reading

- **Pages and zoom.** Continuous scrolling through all pages, zoom in and out, fit to width.
- **Thumbnails** of every page; click to jump.
- **Search** across the document, stepping through the hits.
- **Text selection.** Select and copy the document's own text with the Select tool. Triple-click selects the whole visible line.
- **Bookmarks panel.** Shows the document's outline and jumps to a page. In the editor, bookmarks can be added, renamed, deleted, indented, outdented and reordered (also by dragging). Saved files keep their bookmarks; bookmarks and links that pointed at removed pages are dropped.
- **Comments panel.** Every comment and mark-up in page order, the PDF's own with their replies and the ones you add, with search, click to jump and select, and (in the editor) delete.
- **Print and download.**
- **Password-protected files** open after asking for the password (see [Passwords](#passwords)).

## Opening, creating and combining

- Open a PDF, or start from a blank A4 or Letter page.
- **Add PDF** appends the pages of another PDF. Form fields of the added PDF stay fillable and keep their calculations; a field whose name is already taken is renamed (for example `name_2`).
- **Images as pages.** Open and Add PDF also take JPEG, PNG, WebP, GIF and BMP images: each becomes a page. The page size follows the image's resolution (JFIF, PNG pHYs or EXIF), and an EXIF-rotated phone photo is turned upright. Images dropped on the start screen also become pages.

## Pages

- Rotate, move, delete, insert a blank page, drag thumbnails to reorder.
- **Crop** a page, and reset the crop.
- **Deskew** a tilted scan: one page or all pages, by automatic detection, by a slider, or by drawing along a line of text. Either keep the page size (corners that turn out of the page are cut) or grow the page so no corner is cut. Objects on the page move with the paper. "Apply this angle to all pages" turns every page by the same change.
- **Extract** a range of pages as a new PDF.
- **Split** into several PDFs, saved as one ZIP: by ranges, every N pages, or at bookmarks (levels 1 to 3).

## Page numbers, headers, footers and watermark

- Six text slots (left, centre and right, at the top and the bottom) with the placeholders `{page}`, `{pages}`, `{date}` and `{file}`.
- Presets for "Page numbers" and "Page X of Y".
- Font, size, colour, bold and italic, margin, page range and start number; mirrored even pages for double-sided printing; an optional blank title page that is counted but not numbered.
- Long texts are shrunk, or cut with an ellipsis, so the three slots of a line never overlap.
- A **watermark** of text or a PNG / JPEG picture, with size, opacity, angle and page range, in front of or behind the page content.
- Previewed live, numbered by the current page order, and written into downloads, prints and extracted pages as ordinary page content.

## Adding content

- **Text** boxes with font, size, colour, bold, italic, rotation and line spacing.
- **Images**, also by pasting or dropping them onto a page.
- **Links** to a web address or to a page number.
- **Freehand** drawing, **whiteout**, **lines**, **arrows**, **rectangles**, **ellipses** and **check marks**.
- **Multiple selection**: Shift-click, drag a box, or Ctrl/Cmd+A (the page, then all pages), also across pages. Move, nudge with the arrow keys, resize, restyle, align, distribute, bring to front or send to back, copy, paste and delete several objects at once.
- Undo and redo for every change.

## Editing the document's text

The **Edit text** tool turns a line of the document (with Alt: a whole paragraph) into an editable text box, set in the document's own font. A paragraph in one font with even line spacing becomes one text box; a paragraph that mixes fonts becomes one box per style. Edited text is set ragged right.

## Find and replace

Ctrl+H opens find and replace across the whole document or the current page. It also finds and replaces in the values of text form fields. There are two methods, and both keep the original font of the text they touch:

- **Cover.** Each line with a match is patched over in the sampled background colour, from the first match onwards, and set again on top in the document's own font. When a replacement makes a line too long, the paragraph is rewrapped and the text below it moved down where there is room. In a bulleted list the bullet stays where it is: the item's text is rewrapped beside it, and its new lines start under the text, not under the bullet. The old text stays in the file underneath: Cover is not redaction.
- **Rewrite text.** The page's own text is edited, so the old text is gone from the file and no font is added. A longer replacement is not rewrapped. Matches in hidden text (text render modes 3 and 7, such as the searchable text layer of a scan) are left unchanged and listed as skipped; Cover changes what the page shows, and the hidden text keeps the old words.

In *Rewrite text*, a footnote mark, superscript or subscript on the line moves with the replaced text, so the gap before it and after it stays as it was.

The count and the highlights follow the chosen method, and switching method counts again. In *Rewrite text* they are the matches Replace all will change or report as skipped, including letter-spaced words (headings set with wide letter spacing, the text layer of some scans) that *Cover*'s search does not find; so the two methods may give different counts for the same search.

A line-end hyphen is dropped when the joined word occurs unhyphenated elsewhere in the document.

## Fonts

- For typed text: Helvetica, Times and Courier (the standard PDF fonts), and Liberation Sans, Serif and Mono, which ship with the editor and cover Latin with its extensions, Greek and Cyrillic.
- Text in a standard font that needs a letter the font lacks is set in the matching Liberation face, letter by letter.
- Only the letters that are used are embedded in the saved file, and the text stays selectable.
- Text in scripts the bundled fonts do not cover (for example Chinese, Japanese, Korean, Arabic, Hebrew, emoji) is saved as a sharp image of the text.

## Annotations and comments

- **Add**: sticky notes, "insert here" carets with a note, highlight, underline, strikeout, rectangles and ellipses.
- **Existing annotations**: click a comment, highlight, shape, stamp or link that is already in the PDF to select it. Delete removes it, with its pop-up and replies, from the page and the saved file.
- **Make editable** turns existing highlights, underlines, strikeouts, rectangles, ellipses, lines and arrows, drawings, text boxes, sticky notes and links into editor objects you can move and restyle.
- **Edit and reply**: a comment's text can be edited in place, and you can reply to it. Your name is asked once and remembered in the browser.

## Forms

- **Fill existing forms** in place: text, multi-line text, checkboxes, radio buttons, dropdowns and list boxes (including multi-select). They stay real form fields in the saved file.
- **Add form fields**: text, multi-line text, checkbox, radio, dropdown and list.
- **Tab order**: Tab and Shift+Tab move through the fields in reading order, in the editor and in the saved file.
- **Calculated fields**: a text field you add can be the sum, product, average, minimum or maximum of other fields. It updates live, and is written so that PDF viewers keep it up to date.
- **The form's own calculations**: a form's standard calculations (sum, product, average, minimum, maximum, and simple arithmetic between fields) update while you type.
- **Display formats and ranges**: the standard number, percent, date, time, zip code, phone and social security number formats, and range hints, are honoured.
- A document's own scripts are **never run**: only the standard calculations and formats above are recognised.

## Signature helper (picture)

- Draw your signature, type your name in a handwriting face, or import a PNG / JPEG (a white or light paper background can be removed).
- Place it as an image you can move and resize.
- Up to 10 signatures are kept for reuse in this browser only.
- This is a **picture** of a signature, not a certificate signature. For that, see [Digital signatures](#digital-signatures).

## Redaction

- Draw redaction boxes over anything that must go. Until they are applied, marks show the content through a red hatch.
- **Apply N redactions**, or any save, print or extract, applies them. Under each box this:
  - removes the text from the file, including invisible OCR text and text inside graphics the page reuses;
  - blanks the image pixels;
  - removes the annotations and form fields it touches;
  - paints the box solid black.
- The rest of the text stays where it was, selectable.
- A page that cannot be edited with certainty is turned into an image instead (its text is then no longer selectable; OCR brings it back).
- **Also clean document properties** removes document properties, metadata, attachments and scripts as well.
- Afterwards a notice lists bookmarks, field values and comments that still contain a removed word.

Read [Known limits: Redaction](known-limits.md#redaction) before relying on it.

## OCR

- Recognises the text of scanned pages, in English and/or German, one page or all.
- Runs on the user's computer with tesseract.js. The engine and language data are served with the editor; nothing is downloaded from elsewhere.
- The text is added as an invisible layer under the scan, so search, text selection, find and replace and the saved file all see it.
- Pages that already have text are skipped unless you ask otherwise.

## Digital signatures

- **Download signed…** signs the saved file with your certificate (.p12 / .pfx file): RSA keys, or EC keys on the curves P-256, P-384 and P-521.
- Invisible, or with a small visible box on a page.
- A **Signed** chip beside the file name lists the signatures a PDF already has and whether each still matches the file.
- Changing a signed document and saving it removes the old signature (you are told first). Downloading it unchanged gives back the original file, byte for byte.

## Passwords

- Password-protected PDFs open after asking for the password (user or owner password). A file with only an owner password opens without asking.
- **Download with password…** saves an AES-256 encrypted copy.
- A document opened from a protected file is saved without a password unless you set one.

## Saving in other forms

- **Export as images**: pages as PNG or JPEG at 72, 150 or 300 dpi, exactly as they will be saved (a ZIP for several pages).
- **Download reduced size**: images drawn larger than they are shown get fewer pixels, photos are stored as JPEG, duplicate data is merged. Text, fonts, forms and bookmarks stay as they are.
- **Extract** and **Split**: see [Pages](#pages).

## Recovery

Unsaved work is kept in the browser, one copy per tab, and offered again after a reload or crash. The embedding app can turn this off. See [Known limits: Recovery copies](known-limits.md#recovery-copies) for what is stored.

## Touch screens

- One finger scrolls, two fingers zoom, a double tap edits a text box or note, a long press picks up a thumbnail.
- "Select several" and "Whole paragraph" switches stand in for Shift and Alt.
- On narrow screens the side panel becomes a drawer.
- So far this has been tested with simulated touch events only.

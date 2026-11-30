// Fixture for scripts/test-annots.mjs: one of each kind of annotation the editor knows, on a normal, a rotated
// (/Rotate 90) and a cropped (/CropBox) page. Returns the bytes and the object numbers of interest.
import { PDFDocument, PDFName, PDFString, PDFHexString, StandardFonts } from 'pdf-lib';

export async function buildFixture() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  const c = d.context;
  const p0 = d.addPage([612, 792]), p1 = d.addPage([612, 792]), p2 = d.addPage([612, 792]);
  p0.drawText('Normal page', { x: 40, y: 750, size: 12, font: f });
  p1.drawText('Rotated page', { x: 40, y: 750, size: 12, font: f });
  p1.setRotation({ type: 'degrees', angle: 90 });
  p2.drawText('Cropped page', { x: 140, y: 650, size: 12, font: f });
  p2.setCropBox(100, 100, 400, 600);
  const ids = {};
  const add = (page, name, dict) => {
    const ref = c.register(c.obj({ Type: 'Annot', F: 4, ...dict }));
    page.node.addAnnot(ref);
    ids[name] = ref;
    return ref;
  };
  const T = (s) => PDFHexString.fromText(s);
  // ---- page 0: everything
  add(p0, 'hl', { Subtype: 'Highlight', Rect: [100, 600, 300, 640], C: [1, 1, 0], CA: 0.5,
    QuadPoints: [100, 640, 300, 640, 100, 625, 300, 625, 100, 620, 200, 620, 100, 600, 200, 600],
    Contents: T('Highlighted note'), T: T('Alice') });
  add(p0, 'ul', { Subtype: 'Underline', Rect: [100, 560, 250, 580], C: [0, 0, 1], QuadPoints: [100, 580, 250, 580, 100, 560, 250, 560] });
  add(p0, 'so', { Subtype: 'StrikeOut', Rect: [300, 560, 400, 580], C: [1, 0, 0], QuadPoints: [300, 580, 400, 580, 300, 560, 400, 560] });
  add(p0, 'sq', { Subtype: 'Square', Rect: [50, 400, 150, 460], C: [0, 0.5, 0], IC: [1, 1, 0.5], BS: { W: 3 } });
  add(p0, 'ci', { Subtype: 'Circle', Rect: [200, 400, 280, 460], C: [0, 0, 1], BS: { W: 2 } });
  add(p0, 'ar', { Subtype: 'Line', Rect: [295, 395, 405, 465], L: [300, 400, 400, 460], LE: [PDFName.of('None'), PDFName.of('OpenArrow')], C: [1, 0, 0], BS: { W: 2 } });
  add(p0, 'ar2', { Subtype: 'Line', Rect: [295, 295, 405, 365], L: [300, 300, 400, 360], LE: [PDFName.of('ClosedArrow'), PDFName.of('None')], C: [1, 0, 0], BS: { W: 2 } });
  add(p0, 'ln', { Subtype: 'Line', Rect: [445, 395, 555, 465], L: [450, 400, 550, 460], C: [0, 0, 0], BS: { W: 1 } });
  add(p0, 'ink', { Subtype: 'Ink', Rect: [50, 250, 200, 350], C: [0.5, 0, 0.5], BS: { W: 3 },
    InkList: [[60, 260, 100, 300, 140, 260], [150, 340, 190, 300]] });
  add(p0, 'ft', { Subtype: 'FreeText', Rect: [300, 200, 500, 250], DA: PDFString.of('/Helv 14 Tf 0 0 1 rg'),
    Contents: T('Free text\nsecond line') });
  const note = add(p0, 'note', { Subtype: 'Text', Rect: [500, 700, 520, 720], C: [1, 0.8, 0], Contents: T('Sticky comment'), T: T('Bob'), Name: PDFName.of('Comment') });
  const pop = add(p0, 'pop', { Subtype: 'Popup', Rect: [520, 620, 600, 720], Parent: note, Open: false });
  c.lookup(note).set(PDFName.of('Popup'), pop);
  add(p0, 'reply', { Subtype: 'Text', Rect: [500, 700, 520, 720], IRT: note, Contents: T('A reply'), T: T('Carol') });
  add(p0, 'url', { Subtype: 'Link', Rect: [50, 150, 150, 170], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/a') } });
  add(p0, 'dest', { Subtype: 'Link', Rect: [200, 150, 300, 170], Border: [0, 0, 0], Dest: [p2.ref, PDFName.of('XYZ'), null, null, null] });
  const ap = c.register(c.formXObject([], { BBox: [0, 0, 80, 30], Resources: {} }));
  c.lookup(ap).contents = new TextEncoder().encode('1 0 0 rg 0 0 80 30 re f');
  add(p0, 'stamp', { Subtype: 'Stamp', Rect: [400, 100, 480, 130], Name: PDFName.of('Approved'), AP: { N: ap } });
  d.getForm().createTextField('fld').addToPage(p0, { x: 400, y: 20, width: 100, height: 20 });
  // ---- page 1: rotated
  add(p1, 'r_hl', { Subtype: 'Highlight', Rect: [100, 600, 300, 620], C: [0, 1, 0], QuadPoints: [100, 620, 300, 620, 100, 600, 300, 600] });
  add(p1, 'r_sq', { Subtype: 'Square', Rect: [100, 100, 200, 150], C: [0, 0, 0], BS: { W: 1 } });
  add(p1, 'r_ln', { Subtype: 'Line', Rect: [0, 0, 612, 792], L: [100, 300, 200, 400], LE: [PDFName.of('None'), PDFName.of('ClosedArrow')], C: [0, 0, 1], BS: { W: 4 } });
  add(p1, 'r_note', { Subtype: 'Text', Rect: [300, 300, 320, 320], C: [0, 0, 1], Contents: T('Rotated note') });
  // ---- page 2: cropped
  add(p2, 'c_sq', { Subtype: 'Square', Rect: [150, 150, 250, 200], C: [1, 0, 0], BS: { W: 2 } });
  add(p2, 'c_ink', { Subtype: 'Ink', Rect: [140, 290, 260, 360], C: [0, 0, 0], BS: { W: 1 }, InkList: [[150, 300, 250, 350]] });
  return { bytes: await d.save(), ids: Object.fromEntries(Object.entries(ids).map(([k, r]) => [k, `${r.objectNumber}R`])) };
}

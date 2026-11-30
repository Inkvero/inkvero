// Password protection (packages/pdf-editor/src/crypt.ts, addSource in src/pdf.ts) in Node:
//   node scripts/test-crypt.mjs                  run the checks (outputs go to node_modules/.tmp/test-crypt)
//   node scripts/test-crypt.mjs --make-fixtures  regenerate scripts/fixtures/crypt/ (needs macOS swift + ONLYOFFICE)
//
// Three kinds of encrypted input:
//  1. REAL files from other writers, kept in scripts/fixtures/crypt/ (our own base.pdf, encrypted by them; written by
//     --make-fixtures): writer A = Apple's PDFKit/CoreGraphics (rc4-*-a.pdf: R3 RC4 40 and 128 bit, user + owner,
//     owner-only) and writer B = ONLYOFFICE's x2t converter (aes256-*-b.pdf: R6 AES-256, also a non-ASCII password).
//  2. Files encrypted here by an independent writer (Node's own md5/sha/aes, a separate RC4) for the revisions no
//     installed tool writes: R2, R4 RC4, R4 AESV2 (also with /EncryptMetadata false), R5, R6, each also packed in
//     object streams + an xref stream, plus owner-only variants. Poppler must open each one first, so the
//     fixture itself is checked by an independent reader before crypt.ts is.
//  3. What crypt.ts writes (encryptPdf, AES-256 R6), checked with Poppler and pdf.js and decrypted again.
// Content after decryption is compared with Poppler's reading of the ENCRYPTED file: text, rendered pixels,
// attachments; plus form value, Info title, XMP, a signature's /Contents and an image stream via pdf-lib.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import nodeCrypto from 'node:crypto';
import zlib from 'node:zlib';
import path from 'node:path';
import { bashDoc } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(root, 'scripts/fixtures/crypt');
const OUT = path.join(root, 'node_modules/.tmp/test-crypt');
mkdirSync(OUT, { recursive: true });
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
const assets = path.join(root, 'node_modules/pdfjs-dist') + '/';
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.endsWith('?url')) return { url: 'data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(legacyWorker)), shortCircuit: true };
    if (spec === 'pdfjs-dist') return { url: legacy, shortCircuit: true };
    if (spec.startsWith('.') && !path.extname(spec) && ctx.parentURL?.endsWith('.ts')) {
      const f = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec + '.ts');
      if (existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    const r = next(url, ctx);
    if (url.endsWith('/src/host.ts')) return { ...r, source: String(r.source).replace('resolveAssets();', `resolveAssets(${JSON.stringify({ pdfjs: assets, pdfjsWorker: legacyWorker })});`) };
    return r;
  },
});

const {
  PDFDocument, StandardFonts, PDFName, PDFDict, PDFArray, PDFRawStream, PDFHexString, PDFString, PDFWriter,
  PDFNumber, decodePDFRawStream,
} = await import('pdf-lib');
const c = await import('../packages/pdf-editor/src/crypt.ts');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const pdfjs = await import(legacy);

let failures = 0, passes = 0;
const ok = (cond, msg, extra = '') => { if (cond) passes++; else failures++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`); };
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (s) => new Uint8Array(Buffer.from(s.replace(/\s+/g, ''), 'hex'));
const { needs } = await import('./lib/tools.mjs');
// Poppler reads every encrypted file independently of crypt.ts; without it those cross-checks are skipped
const havePoppler = needs('Poppler cross-checks of the encrypted files', { tools: ['pdfinfo', 'pdftotext', 'pdftoppm', 'pdfdetach'] });
const pop = (tool, args) => spawnSync(tool, args, { encoding: 'latin1', maxBuffer: 1 << 28 });
const silence = async (fn) => { const w = console.warn, l = console.log; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; console.log = l; } };

// ---- 0. fixture: a plain PDF with text, a form field, an image, Info, XMP, an attachment, a signature dict ---------
function png(w, h) { // RGB, a colour gradient
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = x * 30; raw[o + 1] = y * 30; raw[o + 2] = 200; }
  const chunk = (type, data) => { const b = Buffer.alloc(8 + data.length + 4); b.writeUInt32BE(data.length); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const XMP = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>inkvero-xmp-marker</dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
const SIG_CONTENTS = '3082abcdef00112233445566778899';
async function makeBase() {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  const p1 = d.addPage([400, 300]);
  p1.drawText('Inkvero secret text', { x: 40, y: 240, size: 22, font });
  p1.drawText('Second line, page one', { x: 40, y: 200, size: 14, font });
  const f = d.getForm().createTextField('name');
  f.setText('Ada Lovelace');
  f.addToPage(p1, { x: 40, y: 120, width: 200, height: 24, font });
  const p2 = d.addPage([400, 300]);
  const img = await d.embedPng(png(8, 8));
  p2.drawImage(img, { x: 50, y: 50, width: 160, height: 160 });
  p2.drawText('Page two caption', { x: 230, y: 120, size: 12, font });
  d.setTitle('Quarterly report');
  d.setAuthor('Inkvero test');
  const meta = d.context.stream(XMP, { Type: 'Metadata', Subtype: 'XML' });
  d.catalog.set(PDFName.of('Metadata'), d.context.register(meta));
  await d.attach(Buffer.from('attached payload 42'), 'note.txt', { mimeType: 'text/plain', description: 'An attachment' });
  const sig = d.context.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, 10, 20, 30], Contents: PDFHexString.of(SIG_CONTENTS), Name: PDFString.of('Signer Name') });
  d.catalog.set(PDFName.of('InkveroSig'), d.context.register(sig));
  return d.save({ useObjectStreams: false });
}

// ---- --make-fixtures: real files from Apple's writer and ONLYOFFICE ---------------------------------------------
const SWIFT = `import Foundation
import PDFKit
import CoreGraphics
let a = CommandLine.arguments
let doc = PDFDocument(url: URL(fileURLWithPath: a[1]))!
var opts: [PDFDocumentWriteOption: Any] = [:]
if a[3] != "-" { opts[.userPasswordOption] = a[3] }
if a[4] != "-" { opts[.ownerPasswordOption] = a[4] }
opts[PDFDocumentWriteOption(rawValue: kCGPDFContextEncryptionKeyLength as String)] = Int(a[5])!
if !doc.write(to: URL(fileURLWithPath: a[2]), withOptions: opts) { exit(1) }
`;
const X2T = '/Applications/ONLYOFFICE.app/Contents/Resources/converter/x2t';
if (process.argv.includes('--make-fixtures')) {
  mkdirSync(FIX, { recursive: true });
  const base = path.join(FIX, 'base.pdf');
  writeFileSync(base, await makeBase());
  const swift = path.join(OUT, 'enc.swift');
  writeFileSync(swift, SWIFT);
  const writerA = (out, user, owner, bits) => execFileSync('swift', [swift, base, path.join(FIX, out), user, owner, String(bits)], { stdio: 'inherit' });
  writerA('rc4-40-a.pdf', 'user pw', 'owner pw', 40);
  writerA('rc4-128-a.pdf', 'user pw', 'owner pw', 128);
  writerA('rc4-128-owner-only-a.pdf', '-', 'owner pw', 128);
  // (Apple's writer refuses non-ASCII passwords: it logs an error and writes the file unencrypted)
  const writerB = (out, pw) => {
    const tmp = path.join(OUT, 'x2t-tmp'); mkdirSync(tmp, { recursive: true });
    const params = path.join(OUT, 'x2t.xml');
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    writeFileSync(params, `<?xml version="1.0" encoding="utf-8"?><TaskQueueDataConvert><m_sFileFrom>${esc(base)}</m_sFileFrom><m_sFileTo>${esc(path.join(FIX, out))}</m_sFileTo><m_nFormatTo>513</m_nFormatTo><m_sTempDir>${esc(tmp)}</m_sTempDir><m_sSavePassword>${esc(pw)}</m_sSavePassword></TaskQueueDataConvert>`);
    execFileSync(X2T, [params], { stdio: 'inherit' });
  };
  writerB('aes256-b.pdf', 'user pw');
  writerB('aes256-unicode-b.pdf', 'pässwörd€✓');
  console.log('fixtures written to', FIX);
  process.exit(0);
}

// ---- independent test writer (node:crypto) -------------------------------------------------------------------
function rc4n(key, data) { // a second, separately written RC4
  const S = [...Array(256).keys()]; let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + S[i] + key[i % key.length]) % 256; [S[i], S[j]] = [S[j], S[i]]; }
  const out = Buffer.alloc(data.length); let a = 0; j = 0;
  for (let n = 0; n < data.length; n++) { a = (a + 1) % 256; j = (j + S[a]) % 256; [S[a], S[j]] = [S[j], S[a]]; out[n] = data[n] ^ S[(S[a] + S[j]) % 256]; }
  return out;
}
const H = (alg, ...parts) => nodeCrypto.createHash(alg).update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const cbc = (bits, key, iv, data, pad) => { const x = nodeCrypto.createCipheriv(`aes-${bits}-cbc`, key, iv); x.setAutoPadding(pad); return Buffer.concat([x.update(data), x.final()]); };
function hash2B(pw, salt, udata) {
  let K = H('sha256', pw, salt, udata), E, i = 0;
  while (i < 64 || E[E.length - 1] > i - 32) {
    const K1 = Buffer.concat(Array(64).fill(Buffer.concat([Buffer.from(pw), K, Buffer.from(udata)])));
    E = cbc(128, K.subarray(0, 16), K.subarray(16, 32), K1, false);
    const mod = [...E.subarray(0, 16)].reduce((s, b) => s + b, 0) % 3;
    K = H(['sha256', 'sha384', 'sha512'][mod], E);
    i++;
  }
  return K.subarray(0, 32);
}
const PADN = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
const padpw = (s) => Buffer.concat([Buffer.from(s, 'latin1'), PADN]).subarray(0, 32);
const xorK = (k, i) => Buffer.from(k.map((b) => b ^ i));
/** spec: { R, V, bits, cfm: 'V2'|'AESV2'|'AESV3', user, owner, em (EncryptMetadata), objstm } */
async function testEncrypt(plain, spec) {
  const doc = await PDFDocument.load(plain, { updateMetadata: false });
  const ctx = doc.context;
  const { R, V } = spec;
  const P = -1340; // some restrictions, so the owner/user distinction is meaningful
  const id0 = nodeCrypto.randomBytes(16);
  const em = spec.em !== false;
  let fileKey, encEntries, method;
  if (R <= 4) {
    const n = R === 2 ? 5 : spec.bits / 8;
    let h = H('md5', padpw(spec.owner || spec.user));
    if (R >= 3) for (let i = 0; i < 50; i++) h = H('md5', h.subarray(0, n));
    const okey = h.subarray(0, n);
    let O = rc4n(okey, padpw(spec.user));
    if (R >= 3) for (let i = 1; i <= 19; i++) O = rc4n(xorK(okey, i), O);
    const pb = Buffer.alloc(4); pb.writeInt32LE(P);
    let k = H('md5', padpw(spec.user), O, pb, id0, R >= 4 && !em ? Buffer.from([255, 255, 255, 255]) : Buffer.alloc(0));
    if (R >= 3) for (let i = 0; i < 50; i++) k = H('md5', k.subarray(0, n));
    fileKey = k.subarray(0, n);
    let U;
    if (R === 2) U = rc4n(fileKey, PADN);
    else { let x = rc4n(fileKey, H('md5', PADN, id0)); for (let i = 1; i <= 19; i++) x = rc4n(xorK(fileKey, i), x); U = Buffer.concat([x, Buffer.alloc(16)]); }
    method = V === 4 ? (spec.cfm === 'AESV2' ? 'aes128' : 'rc4') : 'rc4';
    encEntries = { Filter: 'Standard', V, R, Length: R === 2 ? 40 : spec.bits, O: PDFHexString.of(hex(O)), U: PDFHexString.of(hex(U)), P };
    if (V === 4) Object.assign(encEntries, { CF: { StdCF: { CFM: spec.cfm, AuthEvent: 'DocOpen', Length: spec.bits / 8 } }, StmF: 'StdCF', StrF: 'StdCF' });
  } else {
    fileKey = nodeCrypto.randomBytes(32);
    const hash = R === 6 ? hash2B : (pw, salt, ud) => H('sha256', pw, salt, ud);
    const u = Buffer.from(spec.user.normalize('NFKC'), 'utf8'), o = Buffer.from((spec.owner || spec.user).normalize('NFKC'), 'utf8');
    const [uvs, uks, ovs, oks] = [0, 0, 0, 0].map(() => nodeCrypto.randomBytes(8));
    const U = Buffer.concat([hash(u, uvs, Buffer.alloc(0)), uvs, uks]);
    const UE = cbc(256, hash(u, uks, Buffer.alloc(0)), Buffer.alloc(16), fileKey, false);
    const O = Buffer.concat([hash(o, ovs, U), ovs, oks]);
    const OE = cbc(256, hash(o, oks, U), Buffer.alloc(16), fileKey, false);
    const perms = Buffer.alloc(16); perms.writeInt32LE(P); perms.fill(0xff, 4, 8); perms.write(em ? 'Tadb' : 'Fadb', 8, 'latin1');
    const ecb = nodeCrypto.createCipheriv('aes-256-ecb', fileKey, null); ecb.setAutoPadding(false);
    method = 'aes256';
    encEntries = { Filter: 'Standard', V: 5, R, Length: 256, P, O: PDFHexString.of(hex(O)), U: PDFHexString.of(hex(U)),
      OE: PDFHexString.of(hex(OE)), UE: PDFHexString.of(hex(UE)), Perms: PDFHexString.of(hex(Buffer.concat([ecb.update(perms), ecb.final()]))),
      CF: { StdCF: { CFM: 'AESV3', AuthEvent: 'DocOpen', Length: 32 } }, StmF: 'StdCF', StrF: 'StdCF' };
  }
  if (!em) encEntries.EncryptMetadata = false;
  const objKey = (ref, aes) => {
    if (method === 'aes256') return fileKey;
    const b = Buffer.from([ref.objectNumber & 255, (ref.objectNumber >> 8) & 255, (ref.objectNumber >> 16) & 255, ref.generationNumber & 255, ref.generationNumber >> 8]);
    return H('md5', fileKey, b, aes ? Buffer.from('sAlT') : Buffer.alloc(0)).subarray(0, Math.min(fileKey.length + 5, 16));
  };
  const encBytes = (ref, data) => {
    if (method === 'rc4') return rc4n(objKey(ref, false), data);
    const iv = nodeCrypto.randomBytes(16);
    return Buffer.concat([iv, cbc(method === 'aes128' ? 128 : 256, objKey(ref, true), iv, data, true)]);
  };
  // an extra stream that opts out with the Identity crypt filter (V4/V5 only)
  if (V >= 4) doc.catalog.set(PDFName.of('InkveroIdentity'), ctx.register(PDFRawStream.of(ctx.obj({ Filter: 'Crypt', DecodeParms: { Name: 'Identity' } }), Buffer.from('identity payload'))));
  const walk = (ref, o) => {
    if (o instanceof PDFString || o instanceof PDFHexString) return PDFHexString.of(hex(encBytes(ref, o.asBytes())));
    if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) o.set(i, walk(ref, o.get(i))); }
    else if (o instanceof PDFDict) {
      const sig = o.get(PDFName.of('Type')) === PDFName.of('Sig');
      for (const [k, v] of o.entries()) if (!(sig && k === PDFName.of('Contents'))) o.set(k, walk(ref, v));
    }
    return o;
  };
  const inStm = [];
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (o instanceof PDFRawStream) {
      walk(ref, o.dict);
      const type = o.dict.get(PDFName.of('Type'));
      const skip = (type === PDFName.of('Metadata') && !em) || o.dict.get(PDFName.of('Filter')) === PDFName.of('Crypt');
      ctx.assign(ref, skip ? o : PDFRawStream.of(o.dict, encBytes(ref, o.contents)));
    } else if (spec.objstm && ref.generationNumber === 0) inStm.push([ref, o]); // strings inside an object stream stay plain
    else walk(ref, o);
  }
  const encRef = ctx.register(ctx.obj(encEntries));
  const idArr = ctx.obj([PDFHexString.of(hex(id0)), PDFHexString.of(hex(id0))]);
  if (!spec.objstm) {
    ctx.trailerInfo.Encrypt = encRef; ctx.trailerInfo.ID = idArr;
    return PDFWriter.forContext(ctx, 50).serializeToBuffer();
  }
  // hand-made object stream + cross-reference stream
  for (const [ref] of inStm) ctx.delete(ref);
  const stmRef = ctx.nextRef();
  let head = '', body = Buffer.alloc(0);
  for (const [ref, o] of inStm) { head += `${ref.objectNumber} ${body.length} `; body = Buffer.concat([body, Buffer.from(o.toString() + '\n', 'latin1')]); }
  const first = Buffer.from(head, 'latin1').length;
  const stmData = zlib.deflateSync(Buffer.concat([Buffer.from(head, 'latin1'), body]));
  ctx.assign(stmRef, PDFRawStream.of(ctx.obj({ Type: 'ObjStm', N: inStm.length, First: first, Filter: 'FlateDecode' }), encBytes(stmRef, stmData)));
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let off = parts[0].length;
  const entries = new Map();
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    const b = Buffer.alloc(o.sizeInBytes()); o.copyBytesInto(b, 0);
    const chunk = Buffer.concat([Buffer.from(`${ref.objectNumber} ${ref.generationNumber} obj\n`), b, Buffer.from('\nendobj\n')]);
    entries.set(ref.objectNumber, [1, off, ref.generationNumber]); parts.push(chunk); off += chunk.length;
  }
  inStm.forEach(([ref], i) => entries.set(ref.objectNumber, [2, stmRef.objectNumber, i]));
  const xrefNum = ctx.largestObjectNumber + 1;
  entries.set(xrefNum, [1, off, 0]);
  const size = xrefNum + 1, rows = Buffer.alloc(size * 7);
  for (let i = 0; i < size; i++) { const e = entries.get(i) ?? [0, 0, i === 0 ? 65535 : 0]; rows[i * 7] = e[0]; rows.writeUInt32BE(e[1], i * 7 + 1); rows.writeUInt16BE(e[2], i * 7 + 5); }
  const xd = ctx.obj({ Type: 'XRef', Size: size, W: [1, 4, 2], Root: ctx.trailerInfo.Root, Info: ctx.trailerInfo.Info, Encrypt: encRef, ID: idArr, Length: rows.length });
  parts.push(Buffer.from(`${xrefNum} 0 obj\n${xd.toString()}\nstream\n`, 'latin1'), rows, Buffer.from(`\nendstream\nendobj\nstartxref\n${off}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(parts));
}

// ---- 1. primitives against published vectors -----------------------------------------------------------------
const enc = new TextEncoder();
{
  const md5v = { '': 'd41d8cd98f00b204e9800998ecf8427e', a: '0cc175b9c0f1b6a831c399e269772661', abc: '900150983cd24fb0d6963f7d28e17f72',
    'message digest': 'f96b697d7cb7938d525a2f31aaf161d0', abcdefghijklmnopqrstuvwxyz: 'c3fcd3d76192e4007dfb496cca67e13b',
    ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789: 'd174ab98d277d9f5a5611c2c9f419d9f',
    '12345678901234567890123456789012345678901234567890123456789012345678901234567890': '57edf4a22be3c955ac49da2e2107b67a' };
  ok(Object.entries(md5v).every(([m, h]) => hex(c.md5(enc.encode(m))) === h), 'MD5: RFC 1321 test suite');
  const long = new Uint8Array(1_000_003).map((_, i) => i * 7);
  ok(hex(c.md5(long)) === nodeCrypto.createHash('md5').update(long).digest('hex'), 'MD5: 1 MB buffer equals node:crypto');
  // RFC 6229: keystream at offset 0 and 16 for two keys; and the classic "Key"/"Plaintext" vector
  const ks = (key) => hex(c.rc4(unhex(key), new Uint8Array(32)));
  ok(ks('0102030405') === 'b2396305f03dc027ccc3524a0a1118a86982944f18fc82d589c403a47a0d0919', 'RC4: RFC 6229 40-bit key');
  ok(ks('0102030405060708090a0b0c0d0e0f10') === '9ac7cc9a609d1ef7b2932899cde41b975248c4959014126a6e8a84f11d1a9e1c', 'RC4: RFC 6229 128-bit key');
  ok(hex(c.rc4(enc.encode('Key'), enc.encode('Plaintext'))) === 'bbf316e8d940af0ad3', 'RC4: "Key"/"Plaintext"');
  // NIST SP 800-38A F.2.1 (AES-128-CBC), first two blocks, no padding; and decryption of the same
  const k = unhex('2b7e151628aed2a6abf7158809cf4f3c'), iv = unhex('000102030405060708090a0b0c0d0e0f');
  const pt = unhex('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51');
  const ct = await c.aesCbcEncrypt(k, iv, pt, false);
  ok(hex(ct) === '7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b2', 'AES-128-CBC: NIST SP 800-38A F.2.1');
  ok(hex(await c.aesCbcDecryptRaw(k, iv, ct)) === hex(pt), 'AES-CBC raw decryption (no padding) inverts it');
  // R6 hash (Algorithm 2.B) against an independent implementation on node:crypto
  const salt = unhex('0102030405060708'), udata = new Uint8Array(48).fill(7);
  for (const pw of ['', 'user pw', 'pässwörd€✓'.repeat(9)]) {
    const p = c.passwordBytes(pw, 6);
    ok(hex(await c.hashR6(p, salt, udata)) === hex(hash2B(p, salt, udata)) && hex(await c.hashR6(p, salt, new Uint8Array(0))) === hex(hash2B(p, salt, Buffer.alloc(0))),
      `Algorithm 2.B equals node:crypto implementation (password length ${p.length})`);
  }
  ok(c.passwordBytes('x'.repeat(200), 6).length === 127 && c.passwordBytes('x'.repeat(40), 4).length === 32, 'passwords truncated to 127 (R6) / 32 (R2-4) bytes');
  ok(hex(c.passwordBytes('ä€', 3)) === 'e4a0', 'R2-4 passwords use PDFDocEncoding');
}

// ---- checks on a decrypted file ------------------------------------------------------------------------------
const baseBytes = existsSync(path.join(FIX, 'base.pdf')) ? new Uint8Array(readFileSync(path.join(FIX, 'base.pdf'))) : await makeBase();
const imageStream = (lib) => {
  const res = lib.getPages()[1].node.Resources();
  const xo = res?.lookup(PDFName.of('XObject'), PDFDict);
  for (const [, ref] of xo?.entries() ?? []) { const s = lib.context.lookup(ref); if (s instanceof PDFRawStream) return s; }
  return null;
};
const baseLib = await PDFDocument.load(baseBytes, { updateMetadata: false });
const baseImage = hex(imageStream(baseLib).contents);

const pdfjsText = async (bytes, password) => {
  const task = pdfjs.getDocument({ data: bytes.slice(), password, verbosity: 0 });
  const d = await task.promise;
  let s = '';
  for (let i = 1; i <= d.numPages; i++) s += (await (await d.getPage(i)).getTextContent()).items.map((t) => t.str).join(' ') + '\n';
  await task.destroy();
  return s;
};
const norm = (s) => s.replace(/\s+/g, ' ').trim();
let fileNo = 0;
/** Render both with Poppler (the encrypted one via its password) and compare the pixels. */
function samePixels(encFile, pwArgs, decFile) {
  const a = path.join(OUT, `r${fileNo}a`), b = path.join(OUT, `r${fileNo}b`);
  pop('pdftoppm', ['-r', '36', ...pwArgs, encFile, a]); pop('pdftoppm', ['-r', '36', decFile, b]);
  const pa = readdirSync(OUT).filter((f) => f.startsWith(`r${fileNo}a`)).sort(), pb = readdirSync(OUT).filter((f) => f.startsWith(`r${fileNo}b`)).sort();
  const same = pa.length > 0 && pa.length === pb.length && pa.every((f, i) => readFileSync(path.join(OUT, f)).equals(readFileSync(path.join(OUT, pb[i]))));
  for (const f of [...pa, ...pb]) rmSync(path.join(OUT, f));
  return same;
}
/** opts: { user, owner, ownerOnly, full (the test fixture with everything), objstm } */
async function checkEncrypted(label, bytes, opts) {
  const file = path.join(OUT, `${++fileNo}-${label.replace(/[^\w.-]+/g, '_')}.pdf`);
  writeFileSync(file, bytes);
  const upw = opts.ownerOnly ? [] : ['-upw', opts.user];
  if (havePoppler) { // the fixture itself, read by Poppler
    const i2 = pop('pdfinfo', [...upw, file]);
    ok(i2.status === 0 && /Encrypted:\s+yes/.test(i2.stdout), `${label}: Poppler opens it with the ${opts.ownerOnly ? 'empty' : 'user'} password`, (i2.stdout.match(/Encrypted:.*/) || [i2.stderr.trim()])[0]);
    if (!opts.ownerOnly) ok(pop('pdfinfo', [file]).status !== 0, `${label}: Poppler refuses it without a password`);
  }
  const fail = async (pw) => { try { await silence(() => c.decryptPdf(bytes, pw, 'f.pdf')); return null; } catch (e) { return e; } };
  if (!opts.ownerOnly) {
    const none = await fail(undefined), wrong = await fail('not the password');
    ok(none instanceof c.PasswordError && !none.wrong, `${label}: no password -> PasswordError (asks)`, none?.message);
    ok(wrong instanceof c.PasswordError && wrong.wrong, `${label}: wrong password -> PasswordError (wrong)`, wrong?.message);
  }
  const t0 = Date.now();
  const tries = opts.ownerOnly ? [[undefined, 'restrictions'], [opts.owner, 'password']] : [[opts.user, 'password'], ...(opts.owner ? [[opts.owner, 'password']] : [])];
  let dec;
  for (const [pw, kind] of tries) {
    let r = null, err;
    try { r = await silence(() => c.decryptPdf(bytes, pw, 'f.pdf')); } catch (e) { err = e; }
    ok(r && r.kind === kind, `${label}: opens with ${pw === undefined ? 'no password' : pw === opts.owner ? 'the owner password' : 'the user password'} (${kind})`, err?.message ?? '');
    dec ??= r?.bytes;
  }
  if (!dec) return;
  const ms = Date.now() - t0;
  const decFile = file.replace(/\.pdf$/, '.dec.pdf');
  writeFileSync(decFile, dec);
  let lib = null;
  try { lib = await PDFDocument.load(dec, { updateMetadata: false }); } catch (e) { ok(false, `${label}: decrypted file loads in pdf-lib without ignoreEncryption`, e.message); return; }
  ok(!lib.isEncrypted && !lib.context.trailerInfo.Encrypt, `${label}: result has no /Encrypt`, `${ms} ms`);
  const jsText = norm(await pdfjsText(dec));
  ok(jsText.includes('Inkvero secret text') && jsText.includes('Page two caption'), `${label}: pdf.js reads the text of the decrypted file`);
  if (havePoppler) {
    const encText = norm(pop('pdftotext', [...upw, file, '-']).stdout), decText = norm(pop('pdftotext', [decFile, '-']).stdout);
    ok(encText.length > 20 && encText === decText, `${label}: text equals Poppler's reading of the encrypted file`);
    ok(samePixels(file, upw, decFile), `${label}: rendered pixels equal Poppler's rendering of the encrypted file`);
    const encAtt = pop('pdfdetach', [...upw, '-list', file]).stdout.trim(), decAtt = pop('pdfdetach', ['-list', decFile]).stdout.trim();
    ok(encAtt === decAtt, `${label}: attachment list equals Poppler's`, decAtt.split('\n').slice(1).join(', '));
    const ie = pop('pdfinfo', [...upw, file]).stdout.match(/Title:.*/)?.[0], id = pop('pdfinfo', [decFile]).stdout.match(/Title:.*/)?.[0];
    ok(ie === id, `${label}: Info title equals Poppler's`, id ?? '(none)');
  }
  const field = (() => { try { return lib.getForm().getTextField('name').getText(); } catch { return null; } })();
  ok(field === 'Ada Lovelace', `${label}: form field value decrypted`, String(field));
  const img = imageStream(lib);
  ok(img && hex(img.contents) === baseImage, `${label}: image stream intact (same bytes as the plain original)`);
  if (opts.full) {
    ok(lib.getTitle() === 'Quarterly report' && lib.getAuthor() === 'Inkvero test', `${label}: Info title/author`);
    const meta = lib.catalog.lookup(PDFName.of('Metadata'));
    ok(meta instanceof PDFRawStream && Buffer.from(meta.contents).toString('latin1').includes('inkvero-xmp-marker'), `${label}: XMP metadata stream readable`);
    const sig = lib.catalog.lookup(PDFName.of('InkveroSig'));
    ok(sig instanceof PDFDict && hex(sig.get(PDFName.of('Contents')).asBytes()) === SIG_CONTENTS && sig.lookup(PDFName.of('Name')).decodeText() === 'Signer Name',
      `${label}: signature /Contents untouched, its other strings decrypted`);
    const att = lib.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('EmbeddedFiles'), PDFDict).lookup(PDFName.of('Names'), PDFArray);
    const fs = att.lookup(1, PDFDict).lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F'));
    ok(Buffer.from(decodePDFRawStream(fs).decode()).toString() === 'attached payload 42', `${label}: embedded file content`);
    const idn = lib.catalog.lookup(PDFName.of('InkveroIdentity'));
    if (idn) ok(idn instanceof PDFRawStream && Buffer.from(idn.contents).toString() === 'identity payload' && !idn.dict.has(PDFName.of('Filter')), `${label}: /Identity crypt filter stream left as is, /Crypt filter removed`);
  }
  return dec;
}

// ---- 2. real files from other writers ------------------------------------------------------------------------
const real = [
  ['rc4-40-a.pdf', 'writer A, R3 RC4 40-bit', { user: 'user pw', owner: 'owner pw' }],
  ['rc4-128-a.pdf', 'writer A, R3 RC4 128-bit', { user: 'user pw', owner: 'owner pw' }],
  ['rc4-128-owner-only-a.pdf', 'writer A, R3 RC4 128-bit owner-only', { ownerOnly: true, owner: 'owner pw' }],
  ['aes256-b.pdf', 'writer B, R6 AES-256', { user: 'user pw' }],
  ['aes256-unicode-b.pdf', 'writer B, R6 AES-256, password "pässwörd€✓"', { user: 'pässwörd€✓' }],
];
for (const [f, label, opts] of real) {
  const p = path.join(FIX, f);
  if (!existsSync(p)) { console.log(`SKIP  ${label}: fixture ${f} not present (regenerate with --make-fixtures)`); continue; }
  const b = new Uint8Array(readFileSync(p));
  const raw = await silence(() => PDFDocument.load(b, { ignoreEncryption: true, updateMetadata: false }));
  const e = raw.context.lookup(raw.context.trailerInfo.Encrypt);
  console.log(`--- ${label}: ${['V', 'R', 'Length'].map((k) => `/${k} ${e.get(PDFName.of(k))}`).join(' ')}`);
  await checkEncrypted(label, b, opts);
}

// ---- 3. independent writer, revisions no installed tool produces ------------------------------------------------
const specs = [
  ['R2 RC4 40-bit', { V: 1, R: 2, bits: 40 }],
  ['R3 RC4 128-bit', { V: 2, R: 3, bits: 128 }],
  ['R3 RC4 56-bit', { V: 2, R: 3, bits: 56 }],
  ['R4 RC4 128-bit (CFM /V2)', { V: 4, R: 4, bits: 128, cfm: 'V2' }],
  ['R4 AES-128 (AESV2)', { V: 4, R: 4, bits: 128, cfm: 'AESV2' }],
  ['R4 AES-128, EncryptMetadata false', { V: 4, R: 4, bits: 128, cfm: 'AESV2', em: false }],
  ['R5 AES-256 (Adobe ext. 3)', { V: 5, R: 5 }],
  ['R6 AES-256', { V: 5, R: 6 }],
  ['R6 AES-256, EncryptMetadata false', { V: 5, R: 6, em: false }],
];
for (const [label, spec] of specs) {
  for (const objstm of [false, true]) {
    for (const ownerOnly of objstm ? [false] : [false, true]) {
      const user = ownerOnly ? '' : 'user pw', owner = 'owner pw';
      const name = `${label}${objstm ? ', object streams' : ''}${ownerOnly ? ', owner-only' : ''}`;
      console.log(`--- ${name}`);
      const bytes = await testEncrypt(baseBytes, { ...spec, user, owner, objstm });
      if (objstm) ok(Buffer.from(bytes).toString('latin1').includes('/ObjStm') && !Buffer.from(bytes).toString('latin1').includes('/Name (Signer'), `${name}: fixture really uses an object stream`);
      await checkEncrypted(name, bytes, { user, owner, ownerOnly, full: true });
    }
  }
}

// ---- 4. refused files ------------------------------------------------------------------------------------------
{
  const swap = async (fn) => { const d = await PDFDocument.load(await testEncrypt(baseBytes, { V: 2, R: 3, bits: 128, user: 'u', owner: 'o' }), { ignoreEncryption: true, updateMetadata: false }); fn(d.context.lookup(d.context.trailerInfo.Encrypt)); return d.save({ useObjectStreams: false }); };
  const pub = await swap((e) => { e.set(PDFName.of('Filter'), PDFName.of('Adobe.PubSec')); e.set(PDFName.of('SubFilter'), PDFName.of('adbe.pkcs7.s5')); });
  let err; try { await silence(() => c.decryptPdf(pub, undefined, 'cert.pdf')); } catch (e) { err = e; }
  ok(err && !(err instanceof c.PasswordError) && /certificate/.test(err.message), 'public-key (certificate) security refused', err?.message);
  const v3 = await swap((e) => e.set(PDFName.of('V'), PDFNumber.of(3)));
  err = null; try { await silence(() => c.decryptPdf(v3, 'u', 'v3.pdf')); } catch (e) { err = e; }
  ok(err && /does not support/.test(err.message), 'unpublished /V 3 refused', err?.message);
  ok((await c.decryptPdf(baseBytes)) === null, 'a plain file is left alone (null)');
}

// ---- 5. addSource: the open flow ---------------------------------------------------------------------------
{
  // R6 AES-256 with a user password, and RC4 128 with an owner password only (the independent writer of part 3)
  const b = await testEncrypt(baseBytes, { V: 5, R: 6, user: 'user pw', owner: 'owner pw' });
  let err; try { await silence(() => pdf.addSource(b, 'protected.pdf')); } catch (e) { err = e; }
  ok(err instanceof c.PasswordError && !err.wrong && err.message === '"protected.pdf" is password-protected.', 'addSource without a password asks for one', err?.message);
  err = null; try { await silence(() => pdf.addSource(b, 'protected.pdf', 'nope')); } catch (e) { err = e; }
  ok(err instanceof c.PasswordError && err.wrong, 'addSource with a wrong password says so', err?.message);
  const i = await silence(() => pdf.addSource(b, 'protected.pdf', 'user pw'));
  ok(pdf.sources[i].encrypted === 'password' && pdf.sources[i].pdf.numPages === 2, 'addSource with the password: source marked encrypted: password');
  ok((await PDFDocument.load(pdf.sources[i].bytes)).getPageCount() === 2, 'source bytes are plain (pdf-lib loads them without ignoreEncryption)');
  const ownerOnly = await testEncrypt(baseBytes, { V: 2, R: 3, bits: 128, user: '', owner: 'owner pw' });
  const j = await silence(() => pdf.addSource(ownerOnly, 'r.pdf'));
  ok(pdf.sources[j].encrypted === 'restrictions', 'owner-only file opens without asking: encrypted: restrictions');
  const k = await pdf.addSource(baseBytes, 'plain.pdf');
  ok(pdf.sources[k].encrypted === undefined && pdf.sources[k].bytes === baseBytes, 'plain file: bytes untouched, not marked');
}

// ---- 6. saving: encryptPdf (AES-256 R6) -------------------------------------------------------------------------
async function checkSaved(label, plain, pw) {
  const t0 = Date.now();
  const out = await silence(() => c.encryptPdf(plain, pw));
  const ms = Date.now() - t0;
  const file = path.join(OUT, `${++fileNo}-saved-${label.replace(/[^\w.-]+/g, '_')}.pdf`), plainFile = file.replace(/\.pdf$/, '.plain.pdf');
  writeFileSync(file, out); writeFileSync(plainFile, plain);
  const s = Buffer.from(out).toString('latin1');
  ok(/\/V 5/.test(s) && /\/R 6/.test(s) && /\/AESV3/.test(s), `save ${label}: writes /V 5 /R 6 /AESV3`, `${ms} ms, ${out.length} bytes`);
  if (havePoppler) {
    const i = pop('pdfinfo', ['-upw', pw, file]);
    ok(i.status === 0 && /Encrypted:\s+yes .*AES-256/.test(i.stdout), `save ${label}: Poppler opens it with the password`, (i.stdout.match(/Encrypted:.*/) || [i.stderr.trim()])[0]);
    ok(pop('pdfinfo', ['-opw', pw, file]).status === 0, `save ${label}: the same password works as owner password`);
    ok(pop('pdfinfo', [file]).status !== 0 && pop('pdfinfo', ['-upw', 'wrong', file]).status !== 0, `save ${label}: Poppler refuses no / wrong password`);
    ok(norm(pop('pdftotext', ['-upw', pw, file, '-']).stdout) === norm(pop('pdftotext', [plainFile, '-']).stdout), `save ${label}: Poppler text equals the plain file's`);
    ok(samePixels(file, ['-upw', pw], plainFile), `save ${label}: Poppler renders the same pixels as the plain file`);
    ok(pop('pdfdetach', ['-upw', pw, '-list', file]).stdout === pop('pdfdetach', ['-list', plainFile]).stdout, `save ${label}: attachments listed the same`);
  }
  let jsErr; try { await pdfjsText(out); } catch (e) { jsErr = e; }
  ok(jsErr?.name === 'PasswordException', `save ${label}: pdf.js asks for a password`, jsErr?.name);
  ok(norm(await pdfjsText(out, pw)) === norm(await pdfjsText(plain)), `save ${label}: pdf.js with the password reads the same text`);
  const back = await silence(() => c.decryptPdf(out, pw, 'x.pdf'));
  ok(back?.kind === 'password', `save ${label}: crypt.ts decrypts its own output`);
  return back?.bytes;
}
{
  const back = await checkSaved('fixture', baseBytes, 's3cret');
  const lib = await PDFDocument.load(back, { updateMetadata: false });
  ok(lib.getForm().getTextField('name').getText() === 'Ada Lovelace' && lib.getTitle() === 'Quarterly report', 'save round trip: field value and title');
  const sig = lib.catalog.lookup(PDFName.of('InkveroSig'));
  ok(hex(sig.get(PDFName.of('Contents')).asBytes()) === SIG_CONTENTS, 'save round trip: signature /Contents kept (and written unencrypted)');
  ok(hex(imageStream(lib).contents) === baseImage, 'save round trip: image stream identical');
  await checkSaved('unicode password', baseBytes, 'pässwörd€✓');
  for (const p of [bashDoc('article.pdf'), bashDoc('builtins.pdf')]) {
    if (existsSync(p)) await checkSaved(path.basename(p), new Uint8Array(readFileSync(p)), 'pw');
    else console.log('SKIP  ' + p);
  }
  let err; try { await c.encryptPdf(baseBytes, ''); } catch (e) { err = e; }
  ok(!!err, 'encryptPdf refuses an empty password');
  // decrypted R6 fixture -> encrypt again: the save path a protected document takes
  const r6 = path.join(FIX, 'aes256-b.pdf');
  if (existsSync(r6)) {
    const opened = (await silence(() => c.decryptPdf(new Uint8Array(readFileSync(r6)), 'user pw'))).bytes;
    await checkSaved('re-protect a decrypted writer-B file', opened, 'new pw');
  } else console.log('SKIP  re-protect a decrypted writer-B file (fixture not present)');
}

console.log(`\n${passes} passed, ${failures} failed${havePoppler ? '' : ' (Poppler not found: its checks were skipped)'}`);
process.exit(failures ? 1 : 0);

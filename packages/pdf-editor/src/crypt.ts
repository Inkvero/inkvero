// Password protection: the PDF Standard Security Handler (ISO 32000-2, 7.6.4).
//
// A protected file is decrypted ONCE, when it is opened: `decryptPdf` returns plain PDF bytes, and those are what
// the rest of the app (pdf.js, pdf-lib, rewrite, autosave, export) works on. Saving with a password encrypts ONCE,
// at the very end: `encryptPdf` takes the finished plain bytes and returns an AES-256 (revision 6) file.
//
// Reading covers revisions 2-6: RC4 40-128 bit (R2/R3), crypt filters /V2, /AESV2 and /Identity (R4), AES-256
// (R5, the deprecated Adobe extension, and R6). Writing is R6 only. Certificate (public-key) security is refused.
//
// How the file is walked: pdf-lib's parser reads the file object by object (it does not decrypt anything). It is
// run twice. Pass 1 only collects the trailer (/Encrypt, /ID); object streams are skipped, since their encrypted
// bytes cannot be parsed. Pass 2 decrypts every object right after it is parsed, BEFORE an object stream is
// unpacked, so the objects inside one come out plain (they are not encrypted individually) and incremental
// updates keep their order. The plain objects are then written by PDFWriter, without /Encrypt.
//
// MD5 and RC4 are written here (WebCrypto has neither); AES and SHA-2 come from WebCrypto.
import {
  PDFArray, PDFBool, PDFContext, PDFDict, PDFHeader, PDFHexString, PDFName, PDFNumber, PDFObjectStreamParser,
  PDFParser, PDFRawStream, PDFRef, PDFString, PDFWriter, PDFXRefStreamParser, type PDFObject,
} from 'pdf-lib';

// ---- primitives (pure, tested against published vectors in scripts/test-crypt.mjs) --------------------------
const K_MD5 = new Int32Array(64).map((_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
const S_MD5 = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

/** MD5 (RFC 1321). */
export function md5(data: Uint8Array): Uint8Array {
  const n = data.length, total = ((n + 8) >>> 6) * 64 + 64;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[n] = 0x80;
  const bits = n * 8;
  const v = new DataView(buf.buffer);
  v.setUint32(total - 8, bits >>> 0, true);
  v.setUint32(total - 4, Math.floor(bits / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
  const m = new Int32Array(16);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) m[i] = v.getInt32(off + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const s = S_MD5[(i >> 4) * 4 + (i & 3)];
      const t = (a + f + K_MD5[i] + m[g]) | 0;
      a = d; d = c; c = b;
      b = (b + ((t << s) | (t >>> (32 - s)))) | 0;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16), o = new DataView(out.buffer);
  o.setInt32(0, a0, true); o.setInt32(4, b0, true); o.setInt32(8, c0, true); o.setInt32(12, d0, true);
  return out;
}

/** RC4 (encryption and decryption are the same operation). */
export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    const t = s[i]; s[i] = s[j]; s[j] = t;
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    const t = s[i]; s[i] = s[j]; s[j] = t;
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const subtle = () => {
  if (!globalThis.crypto?.subtle) throw new Error('Password-protected PDFs need the app to be opened over https or from localhost (the browser offers its encryption functions only there).');
  return globalThis.crypto.subtle;
};
const buf = (b: Uint8Array) => b as Uint8Array<ArrayBuffer>;
export const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export async function sha(alg: 'SHA-256' | 'SHA-384' | 'SHA-512', data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest(alg, buf(data)));
}

const keyCache = new Map<string, Promise<CryptoKey>>();
function aesKey(key: Uint8Array): Promise<CryptoKey> {
  const id = String.fromCharCode(...key);
  let k = keyCache.get(id);
  if (!k) {
    if (keyCache.size > 256) keyCache.clear();
    k = subtle().importKey('raw', buf(key.slice()), 'AES-CBC', false, ['encrypt', 'decrypt']);
    keyCache.set(id, k);
  }
  return k;
}

/** AES-CBC encryption. With `pad` false the input must be a multiple of 16 bytes and no padding is added. */
export async function aesCbcEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array, pad = true): Promise<Uint8Array> {
  const out = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: buf(iv) }, await aesKey(key), buf(data)));
  return pad ? out : out.subarray(0, data.length);
}

/** AES-CBC decryption of whole blocks without padding removal. WebCrypto always checks PKCS#7 padding, so a
 *  block that decrypts to valid padding is forged and appended. */
export async function aesCbcDecryptRaw(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (!data.length) return new Uint8Array(0);
  const last = data.length >= 16 ? data.subarray(data.length - 16) : iv;
  const forged = await aesCbcEncrypt(key, last, new Uint8Array(16).fill(16), false);
  const out = await subtle().decrypt({ name: 'AES-CBC', iv: buf(iv) }, await aesKey(key), buf(concat(data, forged)));
  return new Uint8Array(out);
}

/** PDF AES: a 16-byte IV, then CBC with PKCS#5 padding. Tolerates truncated or badly padded data. */
async function aesDecrypt(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (data.length < 32) return new Uint8Array(0); // no room for IV + one block (some writers leave "" unencrypted)
  const iv = data.subarray(0, 16), body = data.subarray(16, 16 + Math.floor((data.length - 16) / 16) * 16);
  try {
    return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv: buf(iv.slice()) }, await aesKey(key), buf(body.slice())));
  } catch {
    const raw = await aesCbcDecryptRaw(key, iv.slice(), body.slice());
    const p = raw[raw.length - 1];
    return p >= 1 && p <= 16 && raw.subarray(raw.length - p).every((x) => x === p) ? raw.subarray(0, raw.length - p) : raw;
  }
}
const aesEncrypt = async (key: Uint8Array, data: Uint8Array) => {
  const iv = random(16);
  return concat(iv, await aesCbcEncrypt(key, iv, data));
};

// ---- key derivation --------------------------------------------------------------------------------------
/** Padding string of Algorithm 2 (ISO 32000-2, 7.6.4.3.2). */
export const PASSWORD_PAD = new Uint8Array([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
const padPassword = (pw: Uint8Array) => concat(pw.subarray(0, 32), PASSWORD_PAD.subarray(0, 32 - Math.min(32, pw.length)));
const xorKey = (key: Uint8Array, x: number) => key.map((b) => b ^ x);

/** PDFDocEncoding differs from Latin-1 only in a few places; the rest becomes "?" (revisions 2-4). */
const PDFDOC: Record<string, number> = {
  '•': 0x80, '†': 0x81, '‡': 0x82, '…': 0x83, '—': 0x84, '–': 0x85, 'ƒ': 0x86, '⁄': 0x87, '‹': 0x88, '›': 0x89,
  '−': 0x8a, '‰': 0x8b, '„': 0x8c, '“': 0x8d, '”': 0x8e, '‘': 0x8f, '’': 0x90, '‚': 0x91, '™': 0x92, 'ﬁ': 0x93,
  'ﬂ': 0x94, 'Ł': 0x95, 'Œ': 0x96, 'Š': 0x97, 'Ÿ': 0x98, 'Ž': 0x99, 'ı': 0x9a, 'ł': 0x9b, 'œ': 0x9c, 'š': 0x9d,
  'ž': 0x9e, '€': 0xa0,
};
/** Password bytes: PDFDocEncoding, at most 32 bytes (R2-R4); UTF-8 of the SASLprep'd (here: NFKC) password,
 *  at most 127 bytes (R5/R6). */
export function passwordBytes(pw: string, revision: number): Uint8Array {
  if (revision >= 5) return new TextEncoder().encode(pw.normalize('NFKC')).subarray(0, 127);
  return Uint8Array.from([...pw].slice(0, 32), (c) => PDFDOC[c] ?? (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 0x3f));
}

/** Algorithm 2: the file key from a user password (R2-R4). `n` = key length in bytes. */
export function legacyFileKey(pw: Uint8Array, o: Uint8Array, p: number, id0: Uint8Array, r: number, n: number, encryptMetadata = true): Uint8Array {
  const pb = new Uint8Array(4);
  new DataView(pb.buffer).setInt32(0, p, true);
  let h = md5(concat(padPassword(pw), o.subarray(0, 32), pb, id0, r >= 4 && !encryptMetadata ? new Uint8Array([255, 255, 255, 255]) : new Uint8Array(0)));
  if (r >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
  return h.slice(0, r === 2 ? 5 : n);
}
/** Algorithms 4/5: the /U value for a file key (R2: 32 bytes; R3+: the 16 bytes that are compared). */
export function legacyU(key: Uint8Array, r: number, id0: Uint8Array): Uint8Array {
  if (r === 2) return rc4(key, PASSWORD_PAD);
  let x = rc4(key, md5(concat(PASSWORD_PAD, id0)));
  for (let i = 1; i <= 19; i++) x = rc4(xorKey(key, i), x);
  return x;
}
/** Algorithm 3 steps a-d: the RC4 key made from the owner password. */
function ownerRc4Key(ownerPw: Uint8Array, r: number, n: number) {
  let h = md5(padPassword(ownerPw));
  // like Algorithm 2, only the first n bytes are re-hashed (what pdf.js, Poppler and Acrobat do for < 128 bits)
  if (r >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
  return h.slice(0, r === 2 ? 5 : n);
}
/** Algorithm 3: the /O value. */
export function legacyO(ownerPw: Uint8Array, userPw: Uint8Array, r: number, n: number): Uint8Array {
  const k = ownerRc4Key(ownerPw, r, n);
  let x = rc4(k, padPassword(userPw));
  if (r >= 3) for (let i = 1; i <= 19; i++) x = rc4(xorKey(k, i), x);
  return x;
}
/** Algorithm 7 first half: the (padded) user password recovered from /O with an owner password. */
function userFromOwner(ownerPw: Uint8Array, o: Uint8Array, r: number, n: number) {
  const k = ownerRc4Key(ownerPw, r, n);
  let x: Uint8Array = o.slice(0, 32);
  if (r === 2) return rc4(k, x);
  for (let i = 19; i >= 0; i--) x = rc4(xorKey(k, i), x);
  return x;
}
/** Algorithm 1: per-object key (RC4 and AESV2). */
export function objectKey(fileKey: Uint8Array, num: number, gen: number, aes: boolean): Uint8Array {
  const b = [num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255];
  const h = md5(concat(fileKey, new Uint8Array(b), aes ? new Uint8Array([0x73, 0x41, 0x6c, 0x54]) : new Uint8Array(0)));
  return h.subarray(0, Math.min(fileKey.length + 5, 16));
}

/** Algorithm 2.B (R6): hardened hash. `udata` is the 48-byte /U for owner checks, empty for user checks. */
export async function hashR6(pw: Uint8Array, salt: Uint8Array, udata: Uint8Array): Promise<Uint8Array> {
  let k = await sha('SHA-256', concat(pw, salt, udata));
  for (let i = 0; ; ) {
    const k1 = concat(pw, k, udata);
    const block = new Uint8Array(k1.length * 64);
    for (let j = 0; j < 64; j++) block.set(k1, j * k1.length);
    const e = await aesCbcEncrypt(k.subarray(0, 16), k.subarray(16, 32), block, false);
    let sum = 0;
    for (let j = 0; j < 16; j++) sum += e[j];
    k = await sha((['SHA-256', 'SHA-384', 'SHA-512'] as const)[sum % 3], e);
    i++;
    if (i >= 64 && e[e.length - 1] <= i - 32) break;
  }
  return k.slice(0, 32);
}
const hashR5 = (pw: Uint8Array, salt: Uint8Array, udata: Uint8Array) => sha('SHA-256', concat(pw, salt, udata)).then((h) => h.slice(0, 32));

// ---- errors ------------------------------------------------------------------------------------------------
/** A password is needed (`wrong` false: none was given; true: the one given does not open the file). */
export class PasswordError extends Error {
  readonly wrong: boolean;
  constructor(message: string, wrong: boolean) { super(message); this.name = 'PasswordError'; this.wrong = wrong; }
}

// ---- the security handler ------------------------------------------------------------------------------------
type Method = 'none' | 'rc4' | 'aes128' | 'aes256';
interface Handler {
  key: Uint8Array;
  str: Method; stm: Method; eff: Method;
  filters: Map<string, Method>;
  encryptMetadata: boolean;
}

const N = (s: string) => PDFName.of(s);
const bytesOf = (o: PDFObject | undefined): Uint8Array | undefined =>
  o instanceof PDFString || o instanceof PDFHexString ? o.asBytes() : undefined;
const num = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : undefined);
const toHex = (b: Uint8Array) => { let s = ''; for (const x of b) s += x.toString(16).padStart(2, '0'); return s; };

function methodOf(cf: PDFDict | undefined, name: string | undefined): Method {
  if (!name || name === 'Identity') return 'none';
  const d = cf?.lookup(N(name));
  const cfm = d instanceof PDFDict ? d.lookup(N('CFM')) : undefined;
  const m = cfm instanceof PDFName ? cfm.decodeText() : 'None';
  if (m === 'V2') return 'rc4';
  if (m === 'AESV2') return 'aes128';
  if (m === 'AESV3') return 'aes256';
  if (m === 'None') return 'none';
  throw new Error(`unknown crypt filter method /${m}`);
}
const nameText = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : undefined);

/** Open the security handler with a password; null if the password does not fit. */
async function openHandler(enc: PDFDict, id0: Uint8Array, password: string, fileName: string): Promise<Handler | null> {
  const filter = nameText(enc.lookup(N('Filter')));
  if (filter !== 'Standard') {
    throw new Error(`"${fileName}" is protected with a certificate (${filter ? '/' + filter : 'an unknown security handler'}), not a password. Inkvero can open only password-protected PDFs.`);
  }
  const v = num(enc.lookup(N('V'))) ?? 0, r = num(enc.lookup(N('R'))) ?? 0;
  const o = bytesOf(enc.lookup(N('O'))), u = bytesOf(enc.lookup(N('U')));
  const p = num(enc.lookup(N('P'))) ?? -4;
  const em = enc.lookup(N('EncryptMetadata'));
  const encryptMetadata = !(em instanceof PDFBool) || em.asBoolean();
  if (![1, 2, 4, 5].includes(v) || r < 2 || r > 6 || !o || !u) {
    throw new Error(`"${fileName}" uses an encryption scheme Inkvero does not support (V ${v}, R ${r}).`);
  }
  const cf = enc.lookup(N('CF'));
  const cfDict = cf instanceof PDFDict ? cf : undefined;
  let str: Method, stm: Method, eff: Method;
  const filters = new Map<string, Method>();
  if (v >= 4) {
    for (const [k] of cfDict?.entries() ?? []) filters.set(k.decodeText(), methodOf(cfDict, k.decodeText()));
    str = methodOf(cfDict, nameText(enc.lookup(N('StrF'))));
    stm = methodOf(cfDict, nameText(enc.lookup(N('StmF'))));
    const effName = nameText(enc.lookup(N('EFF')));
    eff = effName ? methodOf(cfDict, effName) : stm;
  } else {
    str = stm = eff = 'rc4';
  }
  const pw = passwordBytes(password, r);
  let key: Uint8Array | null = null;

  if (r >= 5) {
    if (o.length < 48 || u.length < 48) throw new Error(`"${fileName}" has a damaged encryption dictionary.`);
    const hash = r === 6 ? hashR6 : hashR5;
    const ue = bytesOf(enc.lookup(N('UE'))), oe = bytesOf(enc.lookup(N('OE')));
    const u48 = u.subarray(0, 48);
    if (equal(await hash(pw, o.subarray(32, 40), u48), o.subarray(0, 32)) && oe) {
      key = await aesCbcDecryptRaw(await hash(pw, o.subarray(40, 48), u48), new Uint8Array(16), oe.subarray(0, 32));
    } else if (equal(await hash(pw, u.subarray(32, 40), new Uint8Array(0)), u.subarray(0, 32)) && ue) {
      key = await aesCbcDecryptRaw(await hash(pw, u.subarray(40, 48), new Uint8Array(0)), new Uint8Array(16), ue.subarray(0, 32));
    }
  } else {
    let bits = v === 1 ? 40 : num(enc.lookup(N('Length'))) ?? (v === 4 ? 0 : 40);
    if (v === 4 && bits < 40) {
      const std = cfDict?.lookup(N(nameText(enc.lookup(N('StmF'))) ?? 'StdCF'));
      const l = std instanceof PDFDict ? num(std.lookup(N('Length'))) : undefined;
      bits = l ? (l <= 32 ? l * 8 : l) : 128;
    }
    if ([str, stm].includes('aes128')) bits = 128;
    const n = Math.max(5, Math.min(16, Math.floor(bits / 8)));
    const tryUser = (upw: Uint8Array) => {
      const k = legacyFileKey(upw, o, p, id0, r, n, encryptMetadata);
      const check = legacyU(k, r, id0);
      return equal(check, u.subarray(0, check.length === 32 ? 32 : 16)) ? k : null;
    };
    key = tryUser(pw) ?? tryUser(userFromOwner(pw, o, r, n));
  }
  return key && { key, str, stm, eff, filters, encryptMetadata };
}

/** Encrypt (`enc`) or decrypt bytes belonging to object `ref` with `method`. */
async function crypt(h: Handler, method: Method, ref: PDFRef, data: Uint8Array, enc: boolean): Promise<Uint8Array> {
  switch (method) {
    case 'none': return data;
    case 'rc4': return rc4(objectKey(h.key, ref.objectNumber, ref.generationNumber, false), data);
    case 'aes128': {
      const k = objectKey(h.key, ref.objectNumber, ref.generationNumber, true);
      return enc ? aesEncrypt(k, data) : aesDecrypt(k, data);
    }
    case 'aes256': return enc ? aesEncrypt(h.key, data) : aesDecrypt(h.key, data);
  }
}

/** A signature's /Contents is never encrypted (7.6.2). */
const isSignature = (d: PDFDict) => {
  const t = nameText(d.lookup(N('Type')));
  return t === 'Sig' || t === 'DocTimeStamp' || d.has(N('ByteRange'));
};

/** Encrypt or decrypt every string inside a direct object. Returns the replacement (or the same object). */
async function cryptValue(h: Handler, ref: PDFRef, o: PDFObject, enc: boolean): Promise<PDFObject> {
  if (o instanceof PDFString || o instanceof PDFHexString) {
    return PDFHexString.of(toHex(await crypt(h, h.str, ref, o.asBytes(), enc)));
  }
  if (o instanceof PDFArray) {
    for (let i = 0; i < o.size(); i++) {
      const v = o.get(i), nv = await cryptValue(h, ref, v, enc);
      if (nv !== v) o.set(i, nv);
    }
  } else if (o instanceof PDFDict) {
    const sig = isSignature(o);
    for (const [k, v] of o.entries()) {
      if (sig && k === N('Contents')) continue;
      const nv = await cryptValue(h, ref, v, enc);
      if (nv !== v) o.set(k, nv);
    }
  }
  return o;
}

/** Encrypt or decrypt one indirect object (its strings, and a stream's data). Returns the replacement. */
async function cryptObject(h: Handler, ref: PDFRef, o: PDFObject, enc: boolean): Promise<PDFObject> {
  if (!(o instanceof PDFRawStream)) return cryptValue(h, ref, o, enc);
  const d = o.dict;
  const type = nameText(d.lookup(N('Type')));
  if (type === 'XRef') return o; // cross-reference streams are never encrypted
  await cryptValue(h, ref, d, enc);
  let method = type === 'EmbeddedFile' ? h.eff : h.stm;
  if (type === 'Metadata' && !h.encryptMetadata) method = 'none';
  // A stream may pick its own crypt filter: /Filter [/Crypt ...] /DecodeParms [<< /Name /X >> ...]
  const filter = d.lookup(N('Filter'));
  const first = filter instanceof PDFArray ? filter.lookup(0) : filter;
  if (!enc && first === N('Crypt')) {
    const parms = d.lookup(N('DecodeParms'));
    const p0 = parms instanceof PDFArray ? parms.lookup(0) : parms;
    const name = p0 instanceof PDFDict ? nameText(p0.lookup(N('Name'))) : undefined;
    method = name && name !== 'Identity' ? h.filters.get(name) ?? 'none' : 'none';
    if (filter instanceof PDFArray && filter.size() > 1) {
      filter.remove(0);
      if (parms instanceof PDFArray && parms.size() > 0) parms.remove(0);
    } else {
      d.delete(N('Filter'));
      d.delete(N('DecodeParms'));
    }
  }
  const contents = await crypt(h, method, ref, o.contents, enc);
  return contents === o.contents ? o : PDFRawStream.of(d, contents);
}

// pdf-lib's parser, with a hook on each indirect object. Its members are private in the typings only.
interface Hooked {
  context: PDFContext;
  parseIndirectObjectHeader(): PDFRef;
  skipWhitespaceAndComments(): void;
  parseObject(): PDFObject;
  matchKeyword(k: number[]): boolean;
  shouldWaitForTick(): boolean;
  parseIndirectObject(): Promise<PDFRef>;
  parseDocument(): Promise<PDFContext>;
}
const ENDOBJ = [...'endobj'].map((c) => c.charCodeAt(0));
/** Parse `bytes`; `onObject` sees each indirect object (not object or xref streams' contents) before it is
 *  stored, and returns the object to store. Object streams are unpacked only when `objectStreams` is true. */
async function parse(bytes: Uint8Array, objectStreams: boolean, onObject?: (ref: PDFRef, o: PDFObject) => Promise<PDFObject>) {
  const p = PDFParser.forBytesWithOptions(bytes, 200) as unknown as Hooked;
  p.parseIndirectObject = async function (this: Hooked) {
    const ref = this.parseIndirectObjectHeader();
    this.skipWhitespaceAndComments();
    let object = this.parseObject();
    this.skipWhitespaceAndComments();
    this.matchKeyword(ENDOBJ);
    const type = object instanceof PDFRawStream ? object.dict.lookup(N('Type')) : undefined;
    if (type === N('XRef')) {
      // Some writers (ONLYOFFICE) encrypt it anyway, against the spec; then it is unreadable and dropped: the
      // objects are found by scanning, and the classic trailer that such files also carry gives /Root and /Encrypt.
      try { PDFXRefStreamParser.forStream(object as PDFRawStream).parseIntoContext(); } catch { /* dropped */ }
      return ref;
    }
    if (onObject) object = await onObject(ref, object);
    if (type === N('ObjStm')) {
      if (objectStreams) await PDFObjectStreamParser.forStream(object as PDFRawStream, () => this.shouldWaitForTick()).parseIntoContext();
    } else {
      this.context.assign(ref, object);
    }
    return ref;
  };
  return p.parseDocument();
}

/** Cheap pre-check: every encrypted file names /Encrypt in a trailer or cross-reference stream (never compressed). */
function mentionsEncrypt(bytes: Uint8Array) {
  const pat = [0x2f, 0x45, 0x6e, 0x63, 0x72, 0x79, 0x70, 0x74]; // "/Encrypt"
  outer: for (let i = bytes.indexOf(0x2f); i >= 0 && i <= bytes.length - pat.length; i = bytes.indexOf(0x2f, i + 1)) {
    for (let j = 1; j < pat.length; j++) if (bytes[i + j] !== pat[j]) continue outer;
    return true;
  }
  return false;
}

export interface Decrypted {
  bytes: Uint8Array;
  /** 'password': a password was needed. 'restrictions': it opened without one (owner password only). */
  kind: 'password' | 'restrictions';
}

/** If `bytes` is an encrypted PDF, return its plain bytes; null if it is not encrypted.
 *  Without `password` only the empty user password is tried. Throws PasswordError when a (different) password is
 *  needed, and Error with a user-presentable message when the file cannot be decrypted at all. */
export async function decryptPdf(bytes: Uint8Array, password?: string, fileName = 'This PDF'): Promise<Decrypted | null> {
  if (!mentionsEncrypt(bytes)) return null;
  let trailer: PDFContext;
  try { trailer = await parse(bytes, false); } catch { return null; } // let pdf.js report what is wrong with it
  const encRef = trailer.trailerInfo.Encrypt;
  const enc = encRef && trailer.lookup(encRef);
  if (!(enc instanceof PDFDict)) return null;
  const idArr = trailer.lookup(trailer.trailerInfo.ID);
  const id0 = (idArr instanceof PDFArray && bytesOf(idArr.lookup(0))) || new Uint8Array(0);

  let h: Handler | null;
  let kind: Decrypted['kind'] = 'password';
  if (password === undefined || password === '') {
    h = await openHandler(enc, id0, '', fileName);
    if (h) kind = 'restrictions';
    else throw new PasswordError(`"${fileName}" is password-protected.`, password !== undefined);
  } else {
    h = await openHandler(enc, id0, password, fileName);
    if (!h) throw new PasswordError(`That password does not open "${fileName}".`, true);
  }
  const handler = h;
  try {
    const ctx = await parse(bytes, true, (ref, o) => (ref === encRef ? Promise.resolve(o) : cryptObject(handler, ref, o, false)));
    if (encRef instanceof PDFRef) ctx.delete(encRef);
    ctx.trailerInfo.Encrypt = undefined;
    return { bytes: await PDFWriter.forContext(ctx, 200).serializeToBuffer(), kind };
  } catch (e) {
    throw new Error(`Could not decrypt "${fileName}" (${e instanceof Error ? e.message : String(e)}).`);
  }
}

/** Permissions word: everything allowed (bits 1-2 must be 0, the reserved high bits 1). */
const ALL_PERMISSIONS = -4;

/** Encrypt a plain PDF with AES-256 (revision 6). The password opens it; it is also the owner password.
 *  Everything is permitted. The metadata stream is encrypted too. */
export async function encryptPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  if (!password) throw new Error('Enter a password.');
  const ctx = await parse(bytes, true);
  const pw = passwordBytes(password, 6);
  const key = random(32);
  const h: Handler = { key, str: 'aes256', stm: 'aes256', eff: 'aes256', filters: new Map(), encryptMetadata: true };
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    const n = await cryptObject(h, ref, o, true);
    if (n !== o) ctx.assign(ref, n);
  }
  const uvs = random(8), uks = random(8), ovs = random(8), oks = random(8);
  const zero = new Uint8Array(16);
  const u = concat(await hashR6(pw, uvs, new Uint8Array(0)), uvs, uks);
  const ue = await aesCbcEncrypt(await hashR6(pw, uks, new Uint8Array(0)), zero, key, false);
  const o = concat(await hashR6(pw, ovs, u), ovs, oks);
  const oe = await aesCbcEncrypt(await hashR6(pw, oks, u), zero, key, false);
  const perms = new Uint8Array(16);
  new DataView(perms.buffer).setInt32(0, ALL_PERMISSIONS, true);
  perms.set([0xff, 0xff, 0xff, 0xff, 0x54 /* T: metadata encrypted */, 0x61, 0x64, 0x62], 4);
  perms.set(random(4), 12);
  const hex = (b: Uint8Array) => PDFHexString.of(toHex(b));
  const encDict = ctx.obj({
    Filter: 'Standard', V: 5, R: 6, Length: 256, P: ALL_PERMISSIONS,
    CF: { StdCF: { AuthEvent: 'DocOpen', CFM: 'AESV3', Length: 32 } }, StmF: 'StdCF', StrF: 'StdCF',
    O: hex(o), U: hex(u), OE: hex(oe), UE: hex(ue),
    Perms: hex(await aesCbcEncrypt(key, zero, perms, false)), // one block in CBC with a zero IV = ECB
    EncryptMetadata: true,
  });
  ctx.trailerInfo.Encrypt = ctx.register(encDict);
  if (!(ctx.lookup(ctx.trailerInfo.ID) instanceof PDFArray)) {
    const id = hex(random(16));
    ctx.trailerInfo.ID = ctx.obj([id, id]);
  }
  // AES-256 is PDF 2.0 (or 1.7 with Adobe extension level 8, which is how most writers label it)
  const catalog = ctx.lookup(ctx.trailerInfo.Root);
  if (catalog instanceof PDFDict && !catalog.has(N('Extensions'))) {
    catalog.set(N('Extensions'), ctx.obj({ ADBE: { BaseVersion: N('1.7'), ExtensionLevel: 8 } }));
  }
  if (!/^%PDF-(1\.7|2\.)/.test(ctx.header.toString())) ctx.header = PDFHeader.forVersion(1, 7);
  return PDFWriter.forContext(ctx, 200).serializeToBuffer();
}

// Certificate (digital) signatures: signing a finished PDF with a PKCS#12 (.p12 / .pfx) identity, and checking the
// signatures a PDF already has. Pure engine: no DOM, no store (the app side is signActions.ts).
//
// Signing (`signPdf`) is the very last step of a save. The finished bytes are loaded once more with pdf-lib, a /Sig
// field with one widget is added (invisible, or a box with a picture and/or text), whose signature dictionary holds
// a /ByteRange placeholder of fixed width and a /Contents placeholder of hex zeros sized from the certificates. The
// file is saved ONCE (no object streams, so the dictionary is plain text in the file), the placeholders are found in
// the output, /ByteRange is written in place (padded to the same width), the two ranges are hashed with SHA-256, and
// a detached CMS SignedData (SubFilter /adbe.pkcs7.detached) is written hex-encoded into /Contents. Nothing touches
// the bytes after that.
//
// SubFilter: /adbe.pkcs7.detached. It is what every viewer verifies (Acrobat, Poppler, PDF.js-based tools, macOS
// Preview shows it), it takes the signed attributes this writes (contentType, signingTime, messageDigest) as they
// are; /ETSI.CAdES.detached (PAdES B-B) forbids the CMS signingTime attribute and is only worth its name together
// with timestamps / LTV data, which need a server. The ESS signing-certificate-v2 attribute (the hash of the signer's
// certificate) is added anyway: it binds the signature to that certificate and costs nothing.
//
// Checking (`checkSignatures`): for each signature field with a value, the digest over its /ByteRange of the given
// bytes is compared with the messageDigest attribute, and the signature over the signed attributes is verified
// with the signer certificate's public key (SHA-1/256/384/512): RSA PKCS#1 v1.5 with forge, ECDSA (P-256/384/521)
// and RSASSA-PSS with WebCrypto. Also reported (no trust decision): whether the signing time lies inside the signer
// certificate's validity, and whether it is self-signed. The signer's identity is NOT checked: no trusted roots,
// no revocation lookups (the app is fully local).
//
// Keys: RSA keys sign with forge (PKCS#1 v1.5, SHA-256). EC keys (P-256/384/521), which forge cannot read, are taken
// from the decrypted PKCS#12 key bag as PKCS#8 and imported into WebCrypto (not extractable); they sign with ECDSA
// and SHA-256/384/512 to match the curve. Certificates with non-RSA keys are read from their ASN.1 directly.
//
// node-forge (PKCS#12, X.509, ASN.1, RSA) is imported lazily, on first use. Hashing of the document goes through
// WebCrypto. Passwords and keys live only inside one call; nothing here stores or logs them.
import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName, PDFNumber, PDFRef, PDFString,
  StandardFonts, type PDFFont,
} from 'pdf-lib';
import type * as ForgeNS from 'node-forge';

type Forge = typeof ForgeNS;
type Asn1 = ForgeNS.asn1.Asn1;
let forgeP: Promise<Forge> | null = null;
/** node-forge, loaded on first use (it is not in the main bundle). */
const loadForge = (): Promise<Forge> =>
  (forgeP ??= import('node-forge').then((m) => ((m as unknown as { default?: Forge }).default ?? m) as Forge));

// ---- errors -------------------------------------------------------------------------------------------------
export type SignErrorKind = 'password' | 'unreadable' | 'keytype' | 'nokey' | 'space' | 'pdf';
/** A failure with a message for the user. `kind` tells the dialog which field it is about. */
export class SignError extends Error {
  kind: SignErrorKind;
  constructor(kind: SignErrorKind, message: string) { super(message); this.kind = kind; this.name = 'SignError'; }
}
const MSG = {
  password: 'That password does not open this certificate file.',
  unreadable: 'This file could not be read as a certificate file (.p12 / .pfx).',
  keytype: (type: string) => `This certificate uses a key type that cannot sign here yet (${type}). RSA keys and EC keys on the curves P-256, P-384 and P-521 can.`,
  nokey: 'This file holds certificates but no private key, so it cannot sign.',
};

// ---- small helpers ----------------------------------------------------------------------------------------------
/** Uint8Array -> forge "binary string" (one char per byte). */
function bin(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
}
const unbin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff) as Uint8Array<ArrayBuffer>;
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** All start offsets of `pat` in `hay`. */
function findAll(hay: Uint8Array, pat: Uint8Array, from = 0, to = hay.length): number[] {
  const out: number[] = [];
  for (let i = hay.indexOf(pat[0], from); i >= 0 && i + pat.length <= to; i = hay.indexOf(pat[0], i + 1)) {
    let k = 1;
    while (k < pat.length && hay[i + k] === pat[k]) k++;
    if (k === pat.length) out.push(i);
  }
  return out;
}

const HASHES: Record<string, { name: 'SHA-1' | 'SHA-256' | 'SHA-384' | 'SHA-512'; label: string }> = {
  '1.3.14.3.2.26': { name: 'SHA-1', label: 'SHA-1' },
  '2.16.840.1.101.3.4.2.1': { name: 'SHA-256', label: 'SHA-256' },
  '2.16.840.1.101.3.4.2.2': { name: 'SHA-384', label: 'SHA-384' },
  '2.16.840.1.101.3.4.2.3': { name: 'SHA-512', label: 'SHA-512' },
};
const OID = {
  data: '1.2.840.113549.1.7.1', signedData: '1.2.840.113549.1.7.2',
  contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4', signingTime: '1.2.840.113549.1.9.5',
  signingCertV2: '1.2.840.113549.1.9.16.2.47', sha256: '2.16.840.1.101.3.4.2.1', rsa: '1.2.840.113549.1.1.1',
  cn: '2.5.4.3',
};
/** RSA PKCS#1 v1.5 signature algorithm OIDs that a CMS signer may name (rsaEncryption or <hash>WithRSA). */
const RSA_SIG = new Set(['1.2.840.113549.1.1.1', '1.2.840.113549.1.1.5', '1.2.840.113549.1.1.11', '1.2.840.113549.1.1.12', '1.2.840.113549.1.1.13', '1.2.840.113549.1.1.14']);
/** ECDSA signature algorithm OIDs (ecdsa-with-SHA1/224/256/384/512, or id-ecPublicKey as some signers write). */
const ECDSA_SIG = new Set(['1.2.840.10045.4.1', '1.2.840.10045.4.3.1', '1.2.840.10045.4.3.2', '1.2.840.10045.4.3.3', '1.2.840.10045.4.3.4', '1.2.840.10045.2.1']);
const RSA_PSS = '1.2.840.113549.1.1.10', MGF1 = '1.2.840.113549.1.1.8', EC_KEY = '1.2.840.10045.2.1';
/** The EC curves WebCrypto knows, with the hash and signature algorithm a signature made here uses. */
const CURVES: Record<string, { name: 'P-256' | 'P-384' | 'P-521'; bits: number; hash: 'SHA-256' | 'SHA-384' | 'SHA-512'; digestOid: string; sigOid: string }> = {
  '1.2.840.10045.3.1.7': { name: 'P-256', bits: 256, hash: 'SHA-256', digestOid: '2.16.840.1.101.3.4.2.1', sigOid: '1.2.840.10045.4.3.2' },
  '1.3.132.0.34': { name: 'P-384', bits: 384, hash: 'SHA-384', digestOid: '2.16.840.1.101.3.4.2.2', sigOid: '1.2.840.10045.4.3.3' },
  '1.3.132.0.35': { name: 'P-521', bits: 521, hash: 'SHA-512', digestOid: '2.16.840.1.101.3.4.2.3', sigOid: '1.2.840.10045.4.3.4' },
};
/** Names for key / curve OIDs that cannot be used here (for messages). */
const KEY_NAMES: Record<string, string> = {
  '1.3.101.112': 'Ed25519', '1.3.101.113': 'Ed448', [RSA_PSS]: 'RSA-PSS', '1.2.840.10040.4.1': 'DSA',
  '1.3.132.0.10': 'EC secp256k1', '1.3.36.3.3.2.8.1.1.7': 'EC brainpoolP256r1', '1.3.36.3.3.2.8.1.1.11': 'EC brainpoolP384r1',
  '1.3.36.3.3.2.8.1.1.13': 'EC brainpoolP512r1', '1.2.643.2.2.19': 'GOST R 34.10-2001', '1.2.643.7.1.1.1.1': 'GOST R 34.10-2012',
  '1.2.156.10197.1.301': 'SM2',
};
/** A readable name for a key: its algorithm, and the curve for EC keys. */
function keyName(alg: string, param: string | null): string {
  if (alg === EC_KEY) return param && CURVES[param] ? `EC ${CURVES[param].name}` : param && KEY_NAMES[param] ? KEY_NAMES[param] : `EC on an unknown curve${param ? ` (${param})` : ''}`;
  if (alg === OID.rsa) return 'RSA';
  return KEY_NAMES[alg] ?? `unknown, OID ${alg}`;
}

async function digest(alg: string, ...parts: Uint8Array[]): Promise<Uint8Array> {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const buf = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  return new Uint8Array(await globalThis.crypto.subtle.digest(alg, buf));
}

// ---- certificates -----------------------------------------------------------------------------------------------
export interface CertInfo {
  /** Common name of the subject (falls back to the whole subject). */
  cn: string;
  subject: string;
  issuer: string;
  notBefore: Date;
  notAfter: Date;
  /** Certificates in the file besides the signer's (its chain). */
  chain: number;
  /** Key size in bits (the curve size for EC keys). */
  bits: number;
  /** "RSA 2048-bit" / "ECDSA P-256". */
  keyType: string;
}
/** 'expired' / 'notYet' when `at` lies outside the certificate's validity, else null. */
export function validityProblem(info: Pick<CertInfo, 'notBefore' | 'notAfter'>, at = new Date()): 'expired' | 'notYet' | null {
  return at > info.notAfter ? 'expired' : at < info.notBefore ? 'notYet' : null;
}

/** A Name (asn1) as "CN=…, O=…" and its CN. Works on the raw structure, so also for certificates forge cannot read. */
function nameOf(forge: Forge, name: Asn1): { text: string; cn: string } {
  const SHORT: Record<string, string> = { '2.5.4.3': 'CN', '2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.8': 'ST', '1.2.840.113549.1.9.1': 'E' };
  const parts: string[] = [];
  let cn = '';
  for (const rdn of (name.value as Asn1[]) ?? []) {
    for (const atv of (rdn.value as Asn1[]) ?? []) {
      const [t, v] = atv.value as Asn1[];
      if (!t || !v) continue;
      const oid = forge.asn1.derToOid(t.value as string);
      const raw = typeof v.value === 'string' ? v.value : '';
      let text = raw;
      if (v.type === forge.asn1.Type.UTF8) { try { text = forge.util.decodeUtf8(raw); } catch { /* keep raw */ } }
      else if (v.type === forge.asn1.Type.BMPSTRING) {
        text = '';
        for (let i = 0; i + 1 < raw.length; i += 2) text += String.fromCharCode((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1));
      }
      if (oid === OID.cn && !cn) cn = text;
      parts.push(`${SHORT[oid] ?? oid}=${text}`);
    }
  }
  return { text: parts.join(', '), cn };
}

/** Pieces of a certificate read from its raw DER structure (no key type needed). */
function certParts(forge: Forge, cert: Asn1) {
  const { asn1 } = forge;
  const tbs = (cert.value as Asn1[])[0];
  const f = tbs.value as Asn1[];
  const i = f[0].tagClass === asn1.Class.CONTEXT_SPECIFIC ? 1 : 0; // [0] version
  const validity = f[i + 3].value as Asn1[];
  const spki = f[i + 5];
  const alg = (spki.value as Asn1[])[0].value as Asn1[];
  const keyAlg = asn1.derToOid(alg[0].value as string);
  const keyParam = alg[1]?.type === asn1.Type.OID ? asn1.derToOid(alg[1].value as string) : null;
  return {
    serial: f[i].value as string,
    issuerDer: asn1.toDer(f[i + 2]).getBytes(),
    subjectDer: asn1.toDer(f[i + 4]).getBytes(),
    issuer: nameOf(forge, f[i + 2]),
    subject: nameOf(forge, f[i + 4]),
    notBefore: timeOf(forge, validity[0]),
    notAfter: timeOf(forge, validity[1]),
    keyAlg,
    /** The curve OID of an EC key (the AlgorithmIdentifier's parameter, when it is an OID). */
    keyParam,
    /** DER of the SubjectPublicKeyInfo (forge binary string). */
    spki: asn1.toDer(spki).getBytes(),
  };
}
function timeOf(forge: Forge, t: Asn1): Date {
  return t.type === forge.asn1.Type.UTCTIME ? forge.asn1.utcTimeToDate(t.value as string) : forge.asn1.generalizedTimeToDate(t.value as string);
}
/** A DER string parsed without decoding BIT STRINGs (so it re-encodes byte for byte). */
const parseDer = (forge: Forge, der: string): Asn1 =>
  forge.asn1.fromDer(forge.util.createBuffer(der), { strict: false, parseAllBytes: false, decodeBitStrings: false } as never);

type Curve = (typeof CURVES)[string];
/** The private key: a forge RSA key, or a non-extractable WebCrypto ECDSA key. */
type SignKey =
  | { kind: 'rsa'; key: ForgeNS.pki.rsa.PrivateKey }
  | { kind: 'ec'; key: CryptoKey; curve: Curve };
interface Identity {
  key: SignKey;
  /** DER of the signer's certificate, then the other certificates in the file (forge binary strings). */
  certs: string[];
  info: CertInfo;
}

/** The EC key of a key bag forge could not read (its PrivateKeyInfo, decrypted), imported into WebCrypto. */
async function ecKeyOf(forge: Forge, pki8: Asn1): Promise<{ key: CryptoKey; curve: Curve } | { unsupported: string }> {
  const { asn1 } = forge;
  const v = pki8.value as Asn1[];
  const alg = (v[1]?.value as Asn1[]) ?? [];
  const algOid = alg[0]?.type === asn1.Type.OID ? asn1.derToOid(alg[0].value as string) : '';
  const param = alg[1]?.type === asn1.Type.OID ? asn1.derToOid(alg[1].value as string) : null;
  const curve = algOid === EC_KEY && param ? CURVES[param] : undefined;
  if (!curve) return { unsupported: keyName(algOid, param) };
  // version, algorithm, privateKey; optional attributes dropped (not every WebCrypto accepts them)
  const der = asn1.toDer(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, v.slice(0, 3))).getBytes();
  try {
    const key = await globalThis.crypto.subtle.importKey('pkcs8', unbin(der), { name: 'ECDSA', namedCurve: curve.name }, false, ['sign']);
    return { key, curve };
  } catch {
    return { unsupported: `EC ${curve.name}, a form this browser cannot read` };
  }
}

const PROBE = latin1('Inkvero key check');
/** Does the certificate (DER) hold the public key of this EC private key? Checked by signing a probe and verifying
 *  it with the certificate's key (no key material leaves WebCrypto). */
async function ecMatches(forge: Forge, certDer: string, key: CryptoKey, curve: Curve): Promise<boolean> {
  try {
    const p = certParts(forge, parseDer(forge, certDer));
    if (p.keyAlg !== EC_KEY || p.keyParam === null || CURVES[p.keyParam] !== curve) return false;
    const subtle = globalThis.crypto.subtle;
    const pub = await subtle.importKey('spki', unbin(p.spki), { name: 'ECDSA', namedCurve: curve.name }, false, ['verify']);
    const alg = { name: 'ECDSA', hash: curve.hash };
    return await subtle.verify(alg, pub, await subtle.sign(alg, key, PROBE), PROBE);
  } catch {
    return false;
  }
}

/** Open a PKCS#12 file. Throws SignError with a message for the user. The key is returned to the caller only. */
async function openP12(p12: Uint8Array, password: string): Promise<Identity> {
  const forge = await loadForge();
  const { asn1, pki, pkcs12 } = forge;
  let root: Asn1;
  try { root = asn1.fromDer(forge.util.createBuffer(bin(p12)), { strict: false, parseAllBytes: false, decodeBitStrings: false } as never); }
  catch { throw new SignError('unreadable', MSG.unreadable); }
  let store: ForgeNS.pkcs12.Pkcs12Pfx;
  try { store = pkcs12.pkcs12FromAsn1(root, false, password); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/MAC could not be verified|password|decrypt/i.test(m)) throw new SignError('password', MSG.password);
    throw new SignError('unreadable', MSG.unreadable);
  }
  const bagsOf = (type: string) => store.getBags({ bagType: type })[type] ?? [];
  const keyBags = [...bagsOf(pki.oids.pkcs8ShroudedKeyBag), ...bagsOf(pki.oids.keyBag)];
  if (!keyBags.length) throw new SignError('nokey', MSG.nokey);

  const certs = bagsOf(pki.oids.certBag).map((b) => {
    const a = (b.cert ? pki.certificateToAsn1(b.cert) : (b as { asn1?: Asn1 }).asn1) as Asn1 | undefined;
    return a && { cert: b.cert, der: asn1.toDer(a).getBytes() };
  }).filter((c): c is NonNullable<typeof c> => !!c);
  /** The key type named in the certificates forge could not read (for the message), else the fallback. */
  const otherKeys = (fallback: string) => {
    const names = certs.filter((c) => !c.cert).map((c) => {
      try { const p = certParts(forge, parseDer(forge, c.der)); return keyName(p.keyAlg, p.keyParam); } catch { return ''; }
    }).filter(Boolean);
    return names[0] ?? fallback;
  };

  let key: SignKey | null = null;
  let own: (typeof certs)[number] | undefined;
  const rsaBag = keyBags.find((b) => b.key);
  if (rsaBag) {
    const k = rsaBag.key as ForgeNS.pki.rsa.PrivateKey;
    // the signer's certificate is the one whose public key belongs to the private key
    own = certs.find((c) => {
      const pub = c.cert?.publicKey as ForgeNS.pki.rsa.PublicKey | undefined;
      return pub?.n && pub.n.equals(k.n) && pub.e.equals(k.e);
    });
    // forge reads an RSA-PSS key (same structure) as RSA; its certificate names id-RSASSA-PSS and is not read
    if (!own && certs.some((c) => !c.cert)) throw new SignError('keytype', MSG.keytype(otherKeys('unknown')));
    key = { kind: 'rsa', key: k };
  } else {
    // forge keeps the decrypted PrivateKeyInfo of a key it cannot read
    const pk = (keyBags.find((b) => (b as { asn1?: Asn1 }).asn1) as { asn1?: Asn1 } | undefined)?.asn1;
    if (!pk) throw new SignError('keytype', MSG.keytype('unknown'));
    const ec = await ecKeyOf(forge, pk);
    if ('unsupported' in ec) throw new SignError('keytype', MSG.keytype(ec.unsupported));
    for (const c of certs) if (!own && await ecMatches(forge, c.der, ec.key, ec.curve)) own = c;
    key = { kind: 'ec', ...ec };
  }
  if (!own) throw new SignError('nokey', 'This file holds a private key but not its certificate, so it cannot sign.');
  const parts = certParts(forge, parseDer(forge, own.der));
  const bits = key.kind === 'rsa' ? key.key.n.bitLength() : key.curve.bits;
  return {
    key,
    certs: [own.der, ...certs.filter((c) => c !== own).map((c) => c.der)],
    info: {
      cn: parts.subject.cn || parts.subject.text, subject: parts.subject.text, issuer: parts.issuer.text,
      notBefore: parts.notBefore, notAfter: parts.notAfter, chain: certs.length - 1, bits,
      keyType: key.kind === 'rsa' ? `RSA ${bits}-bit` : `ECDSA ${key.curve.name}`,
    },
  };
}

/** What the dialog shows once file and password are accepted. The key is read and dropped again. */
export async function inspectCertificate(p12: Uint8Array, password: string): Promise<CertInfo> {
  return (await openP12(p12, password)).info;
}

// ---- CMS SignedData ---------------------------------------------------------------------------------------------
/** DER comparison for SET OF (X.690 11.6): byte-wise, the shorter one padded with zeros. */
function derOrder(a: string, b: string): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = i < a.length ? a.charCodeAt(i) : 0, y = i < b.length ? b.charCodeAt(i) : 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/** The hash, digest algorithm and signature algorithm a signature made with this key uses. */
function signAlgOf(key: SignKey) {
  return key.kind === 'rsa'
    ? { hash: 'SHA-256' as const, digestOid: OID.sha256, sigOid: OID.rsa }
    : { hash: key.curve.hash, digestOid: key.curve.digestOid, sigOid: key.curve.sigOid };
}

/** WebCrypto's ECDSA output (r || s, fixed width) -> DER ECDSA-Sig-Value (SEQUENCE { INTEGER r, INTEGER s }). */
function ecdsaRawToDer(forge: Forge, raw: Uint8Array): string {
  const { asn1 } = forge;
  const half = raw.length / 2;
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const v = bin(b.subarray(i));
    return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.INTEGER, false, b[i] & 0x80 ? '\x00' + v : v);
  };
  return asn1.toDer(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [int(raw.subarray(0, half)), int(raw.subarray(half))])).getBytes();
}
/** DER ECDSA-Sig-Value -> r || s, each `size` bytes (null when it is not one or does not fit). */
function ecdsaDerToRaw(forge: Forge, der: string, size: number): Uint8Array<ArrayBuffer> | null {
  try {
    const v = parseDer(forge, der).value as Asn1[];
    if (v.length !== 2) return null;
    const out = new Uint8Array(2 * size);
    for (let k = 0; k < 2; k++) {
      let x = unbin(v[k].value as string);
      let i = 0;
      while (i < x.length - 1 && x[i] === 0) i++;
      x = x.subarray(i);
      if (x.length > size) return null;
      out.set(x, (k + 1) * size - x.length);
    }
    return out;
  } catch {
    return null;
  }
}

/** Detached CMS SignedData (RFC 5652) over a document whose digest (the key's hash) is `docDigest`. Returns DER. */
async function buildCms(id: Identity, docDigest: Uint8Array, when: Date): Promise<Uint8Array> {
  const forge = await loadForge();
  const { asn1 } = forge;
  const U = asn1.Class.UNIVERSAL, CTX = asn1.Class.CONTEXT_SPECIFIC, T = asn1.Type;
  const seq = (v: Asn1[]) => asn1.create(U, T.SEQUENCE, true, v);
  const set = (v: Asn1[]) => asn1.create(U, T.SET, true, v);
  const oid = (o: string) => asn1.create(U, T.OID, false, asn1.oidToDer(o).getBytes());
  const octets = (s: string) => asn1.create(U, T.OCTETSTRING, false, s);
  const nul = () => asn1.create(U, T.NULL, false, '');
  const int = (s: string) => asn1.create(U, T.INTEGER, false, s);
  const attr = (o: string, v: Asn1) => seq([oid(o), set([v])]);
  const algo = (o: string) => seq([oid(o), nul()]);
  const alg = signAlgOf(id.key);

  const signerAsn = parseDer(forge, id.certs[0]);
  const tbs = (signerAsn.value as Asn1[])[0].value as Asn1[];
  const i = tbs[0].tagClass === CTX ? 1 : 0;
  const certHash = bin(await digest('SHA-256', unbin(id.certs[0])));
  const time = when.getUTCFullYear() >= 1950 && when.getUTCFullYear() < 2050
    ? asn1.create(U, T.UTCTIME, false, asn1.dateToUtcTime(when))
    : asn1.create(U, T.GENERALIZEDTIME, false, asn1.dateToGeneralizedTime(when));
  // signed attributes, in DER order (a verifier that re-encodes them, like OpenSSL, sorts them)
  const attrs = [
    attr(OID.contentType, oid(OID.data)),
    attr(OID.signingTime, time),
    attr(OID.messageDigest, octets(bin(docDigest))),
    attr(OID.signingCertV2, seq([seq([seq([octets(certHash)])])])), // ESSCertIDv2, hash algorithm SHA-256 (default)
  ].map((a) => ({ a, der: asn1.toDer(a).getBytes() })).sort((x, y) => derOrder(x.der, y.der)).map((x) => x.a);
  const signedDer = asn1.toDer(set(attrs)).getBytes();
  let signature: string;
  if (id.key.kind === 'rsa') {
    const md = forge.md.sha256.create();
    md.update(signedDer);
    signature = id.key.key.sign(md); // RSASSA-PKCS1-v1_5 over DigestInfo(SHA-256)
  } else {
    const raw = await globalThis.crypto.subtle.sign({ name: 'ECDSA', hash: alg.hash }, id.key.key, unbin(signedDer));
    signature = ecdsaRawToDer(forge, new Uint8Array(raw));
  }

  const signerInfo = seq([
    int('\x01'),
    seq([tbs[i + 2], tbs[i]]), // issuerAndSerialNumber, taken from the certificate as it is
    algo(alg.digestOid),
    asn1.create(CTX, 0, true, attrs),
    // ecdsa-with-SHA*: parameters absent (RFC 5758); rsaEncryption: NULL
    id.key.kind === 'rsa' ? algo(alg.sigOid) : seq([oid(alg.sigOid)]),
    octets(signature),
  ]);
  const certs = id.certs.map((d) => parseDer(forge, d));
  const signedData = seq([
    int('\x01'),
    set([algo(alg.digestOid)]),
    seq([oid(OID.data)]),
    asn1.create(CTX, 0, true, certs),
    set([signerInfo]),
  ]);
  const contentInfo = seq([oid(OID.signedData), asn1.create(CTX, 0, true, [signedData])]);
  return unbin(asn1.toDer(contentInfo).getBytes());
}

// ---- signing ----------------------------------------------------------------------------------------------------
export interface SignAppearance {
  /** Page index in the PDF being signed. */
  page: number;
  /** The widget's rectangle in the page's user space [x1 y1 x2 y2]. */
  rect: [number, number, number, number];
  /** The page's rotation as shown (its /Rotate), so the box reads upright. */
  rotate: number;
  /** A picture (PNG or JPEG bytes) for the box; the text goes below it. */
  image?: Uint8Array;
}
export interface SignOptions {
  reason?: string;
  location?: string;
  date?: Date;
  /** A visible box; absent: an invisible signature (widget rect [0 0 0 0] on the first page). */
  appearance?: SignAppearance;
  /** Bytes reserved for the CMS blob; default: sized from the certificates. (Tests use it to force an overflow.) */
  reserve?: number;
}
export interface SignResult { bytes: Uint8Array; info: CertInfo }

const BR_PLACEHOLDER = '[0 ********** ********** **********]'; // 10 digits each: files up to 9.3 GB

/** "D:20261130142530+01'00'" style local date, as Acrobat writes /M. */
export function pdfDate(d: Date): string {
  const p = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const off = -d.getTimezoneOffset();
  const tz = off === 0 ? 'Z' : `${off > 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}'${p(Math.abs(off) % 60)}'`;
  return `D:${p(d.getFullYear(), 4)}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${tz}`;
}
/** The date as the visible box shows it: 2026-11-30 14:25 +01:00. */
export function boxDate(d: Date): string {
  const p = (n: number) => String(Math.abs(n)).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} ${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}

/** Text a standard font can show: characters outside its encoding become '?'. */
function encodable(font: PDFFont, s: string): string {
  let out = '';
  for (const ch of s) { try { font.encodeText(ch); out += ch; } catch { out += '?'; } }
  return out;
}

/** The widget's appearance: a thin frame, the picture (if any), "Digitally signed by <CN>" and the date. */
async function appearanceStream(lib: PDFDocument, ap: SignAppearance, cn: string, when: Date): Promise<PDFRef> {
  const ctx = lib.context;
  const [x1, y1, x2, y2] = ap.rect;
  const turned = ((ap.rotate % 360) + 360) % 360;
  const rw = Math.abs(x2 - x1), rh = Math.abs(y2 - y1);
  const [W, H] = turned % 180 ? [rh, rw] : [rw, rh]; // the box as it reads on screen
  const font = await lib.embedFont(StandardFonts.Helvetica);
  const lines = [encodable(font, `Digitally signed by ${cn}`), `Date: ${boxDate(when)}`];
  const pad = Math.min(4, W * 0.05, H * 0.05);
  const widest = Math.max(...lines.map((l) => font.widthOfTextAtSize(l, 1)));
  let size = Math.max(2, Math.min(10, (W - 2 * pad) / widest, (H - 2 * pad) / (2 * 1.25) * (ap.image ? 0.45 : 1)));
  if (!Number.isFinite(size)) size = 2;
  const ops: string[] = ['q', '0.25 0.35 0.6 RG 0.6 w', `0.3 0.3 ${(W - 0.6).toFixed(2)} ${(H - 0.6).toFixed(2)} re S`];
  const resources: Record<string, PDFDict> = {};
  let textTop = H - pad;
  if (ap.image) {
    const png = ap.image[0] === 0x89 && ap.image[1] === 0x50;
    const img = png ? await lib.embedPng(ap.image) : await lib.embedJpg(ap.image);
    const boxH = H - 2 * pad - 2 * 1.25 * size, boxW = W - 2 * pad;
    if (boxH > 1) {
      const s = Math.min(boxW / img.width, boxH / img.height);
      const iw = img.width * s, ih = img.height * s;
      const ix = pad + (boxW - iw) / 2, iy = H - pad - ih;
      ops.push('q', `${iw.toFixed(3)} 0 0 ${ih.toFixed(3)} ${ix.toFixed(3)} ${iy.toFixed(3)} cm`, '/Img Do', 'Q');
      resources.XObject = ctx.obj({ Img: img.ref });
      textTop = iy;
    }
  }
  ops.push('0.1 0.15 0.35 rg', 'BT', `/F1 ${size.toFixed(3)} Tf`);
  lines.forEach((l, k) => {
    const y = textTop - size * (k + 1) * 1.2 + size * 0.2;
    ops.push(`1 0 0 1 ${pad.toFixed(3)} ${y.toFixed(3)} Tm`, `${font.encodeText(l).toString()} Tj`);
  });
  ops.push('ET', 'Q');
  resources.Font = ctx.obj({ F1: font.ref });
  const r = (turned * Math.PI) / 180;
  const c = Math.round(Math.cos(r)), s = Math.round(Math.sin(r));
  // Matrix: the box drawn upright, turned back against the page's /Rotate (BBox -> Rect fit does the rest)
  const stream = ctx.stream(ops.join('\n'), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, W, H], Matrix: [c, s, -s, c, 0, 0], Resources: ctx.obj(resources),
  });
  return ctx.register(stream);
}

/** A field name not yet taken in the form: Signature1, Signature2, … */
function freeName(lib: PDFDocument): string {
  const taken = new Set((lib.catalog.getAcroForm()?.getAllFields() ?? []).map(([f]) => { try { return f.getFullyQualifiedName() ?? ''; } catch { return ''; } }));
  let n = 1;
  while (taken.has(`Signature${n}`)) n++;
  return `Signature${n}`;
}

/** Sign finished PDF bytes with the identity in a PKCS#12 file. Throws SignError (password, file, key type, no
 *  room) or Error. The result must not be changed by anything afterwards. */
export async function signPdf(pdf: Uint8Array, p12: Uint8Array, password: string, opts: SignOptions = {}): Promise<SignResult> {
  const id = await openP12(p12, password);
  const when = opts.date ?? new Date();
  // signature value: the RSA modulus size; an ECDSA DER value: two integers of the curve size plus a few bytes
  const keyBytes = id.key.kind === 'rsa' ? Math.ceil(id.info.bits / 8) : 2 * Math.ceil(id.info.bits / 8) + 16;
  const reserve = opts.reserve ?? Math.ceil((id.certs.reduce((n, c) => n + c.length, 0) + keyBytes + 1500) / 512) * 512 + 1024;

  let lib: PDFDocument;
  try { lib = await PDFDocument.load(pdf, { updateMetadata: false }); }
  catch (e) { throw new SignError('pdf', `The document could not be prepared for signing (${e instanceof Error ? e.message : e}).`); }
  const ctx = lib.context;
  const pages = lib.getPages();
  if (!pages.length) throw new SignError('pdf', 'The document has no pages.');
  const ap = opts.appearance;
  const page = pages[ap ? Math.min(Math.max(0, ap.page), pages.length - 1) : 0];

  const sig: Record<string, unknown> = {
    Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached',
    ByteRange: PDFInvalidObject.of(latin1(BR_PLACEHOLDER)),
    Contents: PDFHexString.of('0'.repeat(reserve * 2)),
    Name: PDFHexString.fromText(id.info.cn),
    M: PDFString.of(pdfDate(when)),
  };
  if (opts.reason?.trim()) sig.Reason = PDFHexString.fromText(opts.reason.trim());
  if (opts.location?.trim()) sig.Location = PDFHexString.fromText(opts.location.trim());
  sig.Prop_Build = ctx.obj({ App: { Name: 'Inkvero' } });
  const sigRef = ctx.register(ctx.obj(sig as never));

  const rect = ap ? [Math.min(ap.rect[0], ap.rect[2]), Math.min(ap.rect[1], ap.rect[3]), Math.max(ap.rect[0], ap.rect[2]), Math.max(ap.rect[1], ap.rect[3])] : [0, 0, 0, 0];
  const apRef = ap
    ? await appearanceStream(lib, ap, id.info.cn, when)
    : ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 0, 0] }));
  const widget = ctx.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFHexString.fromText(freeName(lib)),
    F: 132, // Print + Locked
    Rect: rect, V: sigRef, P: page.ref, AP: { N: apRef },
  });
  const widgetRef = ctx.register(widget);
  page.node.addAnnot(widgetRef);
  const form = lib.catalog.getOrCreateAcroForm();
  form.addField(widgetRef);
  form.dict.set(PDFName.of('SigFlags'), PDFNumber.of(3)); // SignaturesExist + AppendOnly

  let bytes: Uint8Array;
  try { bytes = await lib.save({ useObjectStreams: false, updateFieldAppearances: false }); }
  catch (e) { throw new SignError('pdf', `The document could not be saved for signing (${e instanceof Error ? e.message : e}).`); }

  // find the placeholders (the dictionary is written as plain text: no object streams)
  const brHits = findAll(bytes, latin1('/ByteRange ' + BR_PLACEHOLDER));
  if (brHits.length !== 1) throw new SignError('pdf', 'The signature could not be placed in the file (its placeholder was not found exactly once).');
  const brAt = brHits[0] + '/ByteRange '.length;
  const zeros = '0'.repeat(Math.min(64, reserve * 2));
  const cHits = findAll(bytes, latin1('/Contents <' + zeros), brAt, Math.min(bytes.length, brAt + 4096));
  if (cHits.length !== 1) throw new SignError('pdf', 'The signature could not be placed in the file (its /Contents placeholder was not found).');
  const lt = cHits[0] + '/Contents '.length; // the '<'
  const gt = lt + 1 + reserve * 2;           // the '>'
  if (bytes[gt] !== 0x3e || bytes.subarray(lt + 1, gt).some((b) => b !== 0x30)) {
    throw new SignError('pdf', 'The signature could not be placed in the file (its /Contents placeholder is not intact).');
  }
  const range = [0, lt, gt + 1, bytes.length - (gt + 1)];
  let br = `[${range.join(' ')}`;
  if (br.length > BR_PLACEHOLDER.length - 1) throw new SignError('pdf', 'The file is too large to sign.');
  br = br.padEnd(BR_PLACEHOLDER.length - 1, ' ') + ']';
  bytes.set(latin1(br), brAt);

  const docDigest = await digest(signAlgOf(id.key).hash, bytes.subarray(0, lt), bytes.subarray(gt + 1));
  const cms = await buildCms(id, docDigest, when);
  if (cms.length > reserve) {
    throw new SignError('space', `The signature (${cms.length} bytes) does not fit the space reserved for it (${reserve} bytes). Nothing was saved.`);
  }
  bytes.set(latin1(toHex(cms)), lt + 1); // the rest stays zeros (padding)
  return { bytes, info: id.info };
}

// ---- checking existing signatures -------------------------------------------------------------------------------
export type SigState = 'valid' | 'invalid' | 'unknown';
export interface SigReport {
  /** Field name. */
  field: string;
  /** Certificate CN, else /Name, else '' */
  signer: string;
  /** /M, else the signingTime attribute. */
  date: Date | null;
  reason: string;
  location: string;
  subFilter: string;
  /** 'valid': digest and signature check out over the signed byte range; 'invalid': they do not; 'unknown':
   *  this signature cannot be checked here (`detail` says why). */
  state: SigState;
  detail: string;
  /** The byte range covers the whole file: nothing was added after signing. */
  whole: boolean;
  /** The signer's certificate as found in the signature (no trust decision), null when it is not there. */
  cert: SigCert | null;
}
export interface SigCert {
  notBefore: Date;
  notAfter: Date;
  /** Subject and issuer name are the same. */
  selfSigned: boolean;
  /** Issuer's CN, else the whole issuer name. */
  issuer: string;
  /** The signing time (the signingTime attribute, else /M) against the validity period; null: no signing time. */
  atSigning: 'inside' | 'expired' | 'notYet' | null;
}

/** One short line about the signer's certificate: "Self-signed certificate, valid at the signing time (…–…)". */
export function certNote(c: SigCert, day: (d: Date) => string = (d) => d.toISOString().slice(0, 10)): string {
  const who = c.selfSigned ? 'Self-signed certificate' : `Certificate issued by ${c.issuer || 'an unnamed issuer'}`;
  const span = `${day(c.notBefore)} – ${day(c.notAfter)}`;
  const when = c.atSigning === 'inside' ? `valid at the signing time (${span})`
    : c.atSigning === 'expired' ? `EXPIRED at the signing time (valid ${span})`
    : c.atSigning === 'notYet' ? `NOT YET VALID at the signing time (valid ${span})`
    : `valid ${span}; no signing time to compare`;
  return `${who}, ${when}.`;
}

/** /M style date -> Date (null if unreadable). */
export function parsePdfDate(s: string): Date | null {
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Zz+-])(\d{2})?'?(\d{2})?'?)?/.exec(s.trim());
  if (!m) return null;
  const [, y, mo = '01', d = '01', h = '00', mi = '00', se = '00', z, oh = '00', om = '00'] = m;
  const utc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
  if (!z) return new Date(+y, +mo - 1, +d, +h, +mi, +se); // no zone: local time
  const off = z === 'Z' || z === 'z' ? 0 : (z === '-' ? -1 : 1) * (+oh * 60 + +om);
  return new Date(utc - off * 60_000);
}

const textOf = (v: unknown): string => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : v instanceof PDFName ? v.decodeText() : '');

/** The signatures in a PDF file and their state, checked over THESE bytes (the file as it was opened). Never throws
 *  for one bad signature (its state says so); throws only if the file cannot be parsed at all. */
export async function checkSignatures(bytes: Uint8Array): Promise<SigReport[]> {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: false });
  const af = lib.catalog.getAcroForm();
  if (!af) return [];
  const out: SigReport[] = [];
  for (const [field] of af.getAllFields()) {
    const ft = field.getInheritableAttribute(PDFName.of('FT'));
    if (ft !== PDFName.of('Sig')) continue;
    const v = field.dict.lookup(PDFName.of('V'));
    if (!(v instanceof PDFDict)) continue;
    let name = '';
    try { name = field.getFullyQualifiedName() ?? ''; } catch { /* unnamed */ }
    const r: SigReport = {
      field: name, signer: textOf(v.lookup(PDFName.of('Name'))), date: null,
      reason: textOf(v.lookup(PDFName.of('Reason'))), location: textOf(v.lookup(PDFName.of('Location'))),
      subFilter: textOf(v.lookup(PDFName.of('SubFilter'))), state: 'unknown', detail: '', whole: false, cert: null,
    };
    const m = textOf(v.lookup(PDFName.of('M')));
    if (m) r.date = parsePdfDate(m);
    try { await checkOne(bytes, v, r); } catch (e) {
      r.state = 'invalid';
      r.detail = `The signature data could not be read (${e instanceof Error ? e.message : e}).`;
    }
    out.push(r);
  }
  return out;
}

async function checkOne(bytes: Uint8Array, v: PDFDict, r: SigReport): Promise<void> {
  const brArr = v.lookup(PDFName.of('ByteRange'));
  const contents = v.lookup(PDFName.of('Contents'));
  const br = brArr instanceof PDFArray ? brArr.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN)) : [];
  if (br.length !== 4 || br.some((n) => !Number.isInteger(n) || n < 0) || !(contents instanceof PDFHexString || contents instanceof PDFString)) {
    r.state = 'invalid'; r.detail = 'The signature has no usable byte range or value.'; return;
  }
  const [o1, l1, o2, l2] = br;
  if (o1 + l1 > o2 || o2 + l2 > bytes.length) {
    r.state = 'invalid'; r.detail = 'The signed byte range lies outside the file: the file was cut or rewritten.'; return;
  }
  r.whole = o1 === 0 && o2 + l2 === bytes.length;
  if (bytes[o1 + l1] !== 0x3c || bytes[o2 - 1] !== 0x3e) {
    r.state = 'invalid'; r.detail = 'The signed byte range does not match the place of the signature in the file.'; return;
  }
  if (!/^(adbe\.pkcs7\.detached|ETSI\.CAdES\.detached)$/.test(r.subFilter)) {
    r.detail = r.subFilter === 'ETSI.RFC3161' ? 'This is a document timestamp (ETSI.RFC3161); timestamps cannot be checked here.'
      : r.subFilter === 'adbe.x509.rsa_sha1' ? 'Signatures of the older type adbe.x509.rsa_sha1 cannot be checked here.'
      : `Signatures of type ${r.subFilter || '(none)'} cannot be checked here.`;
    return;
  }
  const forge = await loadForge();
  const { asn1, pki } = forge;
  const CTX = asn1.Class.CONTEXT_SPECIFIC;
  const raw = contents.asBytes();
  const ci = parseDer(forge, bin(raw));
  const civ = ci.value as Asn1[];
  if (asn1.derToOid(civ[0].value as string) !== OID.signedData) throw new Error('not a CMS SignedData');
  const sd = ((civ[1].value as Asn1[])[0].value as Asn1[]);
  const encap = sd[2].value as Asn1[];
  if (encap.length > 1) { r.detail = 'This signature embeds its content; that kind cannot be checked here.'; return; }
  const certNode = sd.find((n) => n.tagClass === CTX && n.type === 0);
  const signerInfos = sd[sd.length - 1].value as Asn1[];
  if (!signerInfos.length) throw new Error('no signer');
  const si = signerInfos[0].value as Asn1[];
  const sid = si[1];
  const digestOid = asn1.derToOid((si[2].value as Asn1[])[0].value as string);
  let k = 3;
  const signedAttrs = si[k].tagClass === CTX && si[k].type === 0 ? si[k++] : null;
  const sigAlg = si[k].value as Asn1[];
  const sigOid = asn1.derToOid(sigAlg[0].value as string);
  const sigValue = si[k + 1].value as string;

  // forge reads a certificate's key only from a tree parsed with decoded BIT STRINGs
  const forgeCert = (c: Asn1) => pki.certificateFromAsn1(asn1.fromDer(asn1.toDer(c)));
  // the signer's certificate
  const certs = ((certNode?.value as Asn1[]) ?? []).filter((c) => c.tagClass === asn1.Class.UNIVERSAL);
  let signerCert: Asn1 | undefined;
  if (sid.tagClass === CTX) { // subjectKeyIdentifier: compared with the extension, read from the raw structure
    const ski = sid.value as string;
    signerCert = certs.find((c) => subjectKeyId(forge, c) === ski);
  } else {
    const [iss, ser] = sid.value as Asn1[];
    const issDer = asn1.toDer(iss).getBytes(), serial = ser.value as string;
    signerCert = certs.find((c) => { const p = certParts(forge, c); return p.issuerDer === issDer && p.serial === serial; });
  }
  const cp = signerCert ? certParts(forge, signerCert) : null;
  if (cp) r.signer = cp.subject.cn || r.signer || cp.subject.text;
  let attrMap = new Map<string, Asn1>();
  let signingTime: Date | null = null;
  if (signedAttrs) {
    attrMap = new Map((signedAttrs.value as Asn1[]).map((a) => {
      const [t, vals] = a.value as Asn1[];
      return [asn1.derToOid(t.value as string), (vals.value as Asn1[])[0]] as const;
    }));
    const st = attrMap.get(OID.signingTime);
    if (st) { try { signingTime = timeOf(forge, st); } catch { /* ignore */ } }
    if (signingTime && !r.date) r.date = signingTime;
  }
  if (cp) {
    const at = signingTime ?? r.date;
    r.cert = {
      notBefore: cp.notBefore, notAfter: cp.notAfter, selfSigned: cp.subjectDer === cp.issuerDer,
      issuer: cp.issuer.cn || cp.issuer.text, atSigning: at ? validityProblem(cp, at) ?? 'inside' : null,
    };
  }

  const hash = HASHES[digestOid];
  if (!hash) { r.detail = 'This signature uses a digest algorithm that cannot be checked here.'; return; }
  const docDigest = await digest(hash.name, bytes.subarray(o1, o1 + l1), bytes.subarray(o2, o2 + l2));
  if (signedAttrs) {
    const md = attrMap.get(OID.messageDigest);
    if (!md) { r.state = 'invalid'; r.detail = 'The signature has no message digest.'; return; }
    if (!equalBytes(unbin(md.value as string), docDigest)) {
      r.state = 'invalid'; r.detail = 'The signed part of the document was changed: its digest does not match the signature.'; return;
    }
  }
  const matches = 'The document digest matches, but ';
  if (!cp || !signerCert) { r.detail = matches + 'the signer\'s certificate is not in the signature, so it cannot be checked here.'; return; }
  const keyLabel = keyName(cp.keyAlg, cp.keyParam);
  // what was signed: the signed attributes ([0] IMPLICIT -> SET OF, as signed), else the document itself
  let data: Uint8Array<ArrayBuffer>;
  if (signedAttrs) {
    data = unbin(asn1.toDer(signedAttrs).getBytes());
    data[0] = 0x31;
  } else {
    data = new Uint8Array(l1 + l2);
    data.set(bytes.subarray(o1, o1 + l1));
    data.set(bytes.subarray(o2, o2 + l2), l1);
  }
  const subtle = globalThis.crypto.subtle;
  let ok = false;
  let label: string;
  if (RSA_SIG.has(sigOid)) {
    if (cp.keyAlg !== OID.rsa) { r.detail = matches + `an RSA signature on a key of type ${keyLabel} cannot be checked here.`; return; }
    let pub: ForgeNS.pki.rsa.PublicKey;
    try { pub = forgeCert(signerCert).publicKey as ForgeNS.pki.rsa.PublicKey; }
    catch { r.detail = matches + 'the signer\'s RSA key could not be read.'; return; }
    try { ok = pub.verify(bin(await digest(hash.name, data)), sigValue); } catch { ok = false; }
    label = `${hash.label} with RSA`;
  } else if (ECDSA_SIG.has(sigOid)) {
    const curve = cp.keyAlg === EC_KEY && cp.keyParam ? CURVES[cp.keyParam] : undefined;
    if (!curve) { r.detail = matches + `ECDSA on a key of type ${keyLabel} cannot be checked here (only the curves P-256, P-384 and P-521).`; return; }
    const sig = ecdsaDerToRaw(forge, sigValue, Math.ceil(curve.bits / 8));
    if (sig) {
      try {
        const pub = await subtle.importKey('spki', unbin(cp.spki), { name: 'ECDSA', namedCurve: curve.name }, false, ['verify']);
        ok = await subtle.verify({ name: 'ECDSA', hash: hash.name }, pub, sig, data);
      } catch { ok = false; }
    }
    label = `${hash.label} with ECDSA ${curve.name}`;
  } else if (sigOid === RSA_PSS) {
    if (cp.keyAlg !== OID.rsa && cp.keyAlg !== RSA_PSS) { r.detail = matches + `an RSA-PSS signature on a key of type ${keyLabel} cannot be checked here.`; return; }
    const pss = pssParams(forge, sigAlg[1]);
    if (typeof pss === 'string') { r.detail = matches + pss; return; }
    try {
      // WebCrypto takes RSA keys only as rsaEncryption: an id-RSASSA-PSS key is re-labelled (same key bits)
      const pub = await subtle.importKey('spki', unbin(rsaSpki(forge, cp.spki)), { name: 'RSA-PSS', hash: pss.hash }, false, ['verify']);
      ok = await subtle.verify({ name: 'RSA-PSS', saltLength: pss.salt }, pub, unbin(sigValue), data);
    } catch { ok = false; }
    label = `${HASHES[Object.keys(HASHES).find((o) => HASHES[o].name === pss.hash)!].label} with RSA-PSS`;
  } else {
    const name = sigOid === '1.3.101.112' ? 'Ed25519' : sigOid === '1.3.101.113' ? 'Ed448' : KEY_NAMES[sigOid] ?? `OID ${sigOid}`;
    r.detail = matches + `this signature algorithm (${name}) cannot be checked here.`;
    return;
  }
  if (!ok) { r.state = 'invalid'; r.detail = 'The signature value does not match: the signature or the signed data was altered.'; return; }
  r.state = 'valid';
  r.detail = r.whole
    ? `Valid (${label}); covers the whole document.`
    : `Valid (${label}) for the part it covers; the document was changed after this signature.`;
}

/** The subjectKeyIdentifier extension's value (forge binary string), read from the raw certificate. */
function subjectKeyId(forge: Forge, cert: Asn1): string | null {
  const { asn1 } = forge;
  const tbs = (cert.value as Asn1[])[0].value as Asn1[];
  const exts = tbs.find((n) => n.tagClass === asn1.Class.CONTEXT_SPECIFIC && n.type === 3);
  for (const e of ((exts?.value as Asn1[])?.[0]?.value as Asn1[]) ?? []) {
    const v = e.value as Asn1[];
    if (asn1.derToOid(v[0].value as string) !== '2.5.29.14') continue;
    try { return parseDer(forge, v[v.length - 1].value as string).value as string; } catch { return null; }
  }
  return null;
}

/** RSASSA-PSS-params (RFC 4055) as WebCrypto takes them; a string says why they cannot be checked here. */
function pssParams(forge: Forge, params: Asn1 | undefined): { hash: 'SHA-1' | 'SHA-256' | 'SHA-384' | 'SHA-512'; salt: number } | string {
  const { asn1 } = forge;
  let hashOid = '1.3.14.3.2.26', mgfHashOid = '1.3.14.3.2.26', salt = 20; // the defaults: SHA-1, MGF1(SHA-1), 20
  for (const p of (params?.type === asn1.Type.SEQUENCE ? (params.value as Asn1[]) : [])) {
    const inner = (p.value as Asn1[])[0];
    if (p.type === 0) hashOid = asn1.derToOid((inner.value as Asn1[])[0].value as string);
    else if (p.type === 1) {
      const [mgf, mgfParam] = inner.value as Asn1[];
      if (asn1.derToOid(mgf.value as string) !== MGF1) return 'this RSA-PSS signature uses a mask function other than MGF1, which cannot be checked here.';
      mgfHashOid = asn1.derToOid((mgfParam.value as Asn1[])[0].value as string);
    } else if (p.type === 2) salt = parseInt(forge.util.bytesToHex(inner.value as string) || '0', 16);
    else if (p.type === 3 && parseInt(forge.util.bytesToHex(inner.value as string) || '0', 16) !== 1) return 'this RSA-PSS signature uses an unusual trailer field, which cannot be checked here.';
  }
  const hash = HASHES[hashOid];
  if (!hash) return 'this RSA-PSS signature uses a hash that cannot be checked here.';
  if (mgfHashOid !== hashOid) return 'this RSA-PSS signature uses a different hash for MGF1, which cannot be checked here.';
  return { hash: hash.name, salt };
}

/** A SubjectPublicKeyInfo of an RSA key (rsaEncryption or id-RSASSA-PSS) as rsaEncryption with NULL parameters. */
function rsaSpki(forge: Forge, spki: string): string {
  const { asn1 } = forge;
  const U = asn1.Class.UNIVERSAL, T = asn1.Type;
  const key = (parseDer(forge, spki).value as Asn1[])[1];
  return asn1.toDer(asn1.create(U, T.SEQUENCE, true, [
    asn1.create(U, T.SEQUENCE, true, [asn1.create(U, T.OID, false, asn1.oidToDer(OID.rsa).getBytes()), asn1.create(U, T.NULL, false, '')]),
    key,
  ])).getBytes();
}

// ---- export side ------------------------------------------------------------------------------------------------
/** A signature field that holds a signature value (export.ts flattens those: a rewritten file breaks them). */
export function isSignedField(dict: PDFDict): boolean {
  let d: PDFDict | undefined = dict;
  let ft: unknown;
  for (let i = 0; d && i < 32 && !ft; i++) { ft = d.lookup(PDFName.of('FT')); d = d.lookupMaybe(PDFName.of('Parent'), PDFDict); }
  return ft === PDFName.of('Sig') && dict.lookup(PDFName.of('V')) instanceof PDFDict;
}
/** After the signed fields are gone: drop what only made sense with them (DocMDP / UR permissions, the DSS
 *  validation data) and /SigFlags when no signature field is left. */
export function dropSignatureLeftovers(lib: PDFDocument) {
  const cat = lib.catalog;
  cat.delete(PDFName.of('Perms'));
  cat.delete(PDFName.of('DSS'));
  const af = cat.getAcroForm();
  if (af && !af.getAllFields().some(([f]) => f.getInheritableAttribute(PDFName.of('FT')) === PDFName.of('Sig'))) {
    af.dict.delete(PDFName.of('SigFlags'));
  }
}

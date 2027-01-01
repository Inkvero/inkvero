// One crafted certificate file, run in its own process so that a file that blocks cannot block the caller:
//   node scripts/lib/sign-crafted-case.mjs <modulus|bigprime|extra|zeroprime|zeroprime_n0|smallprime|n15|n1>
// Builds the file with node-forge, signs a one-page document with it through the editor's signing code and prints one JSON line:
//   { case, result: 'refused' | 'signed', kind, message, ms }
// Used by scripts/test-sign.mjs (which kills it after its own limit) and for measuring other node-forge versions.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const legacy = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href;
const legacyWorker = pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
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
});

const forge = (await import('node-forge')).default;
const { PDFDocument } = await import('pdf-lib');
const S = await import('../../packages/pdf-editor/src/sign.ts');
const { BigInteger } = forge.jsbn;
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const DAY = 864e5;

const keys = forge.pki.rsa.generateKeyPair(1024);
const k = keys.privateKey;
// a self-signed certificate for a given public key (signed with the good key: nothing here checks the signature)
const certFor = (pub) => {
  const cert = forge.pki.createCertificate();
  cert.publicKey = pub;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - DAY);
  cert.validity.notAfter = new Date(Date.now() + 365 * DAY);
  const subject = [{ name: 'commonName', value: 'Crafted Case' }];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  cert.sign(k, forge.md.sha256.create());
  return cert;
};
const pack = (key, c) => bytesOf(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(key, [c], 'pw', { algorithm: '3des' })).getBytes());
const oddOfBits = (bits, seed) => { // not prime: the limits look at sizes and relations, not at primality
  let h = '';
  for (let i = 0; i < bits / 8; i++) h += ((i * 131 + seed * 17 + 7) & 0xff).toString(16).padStart(2, '0');
  const x = new BigInteger(h, 16).setBit(bits - 1);
  return x.isEven() ? x.add(BigInteger.ONE) : x;
};

const builders = {
  // the modulus is not the product of the two primes (the certificate carries the same wrong modulus)
  modulus: () => {
    const n = k.n.add(new BigInteger('2'));
    const key = forge.pki.setRsaPrivateKey(n, k.e, k.d, k.p, k.q, k.dP, k.dQ, k.qInv);
    return pack(key, certFor(forge.pki.setRsaPublicKey(n, k.e)));
  },
  // a prime of more than 8192 bits (p and q are about 8200 bits; n is their product; dP, dQ and qInv are small)
  bigprime: () => {
    const p = oddOfBits(8200, 1), q = oddOfBits(8200, 2), n = p.multiply(q);
    const key = forge.pki.setRsaPrivateKey(n, k.e, new BigInteger('65539'), p, q, new BigInteger('3'), new BigInteger('5'), new BigInteger('7'));
    return pack(key, certFor(forge.pki.setRsaPublicKey(n, k.e)));
  },
  // a prime of 0 with the modulus 0 (the product of the primes)
  zeroprime_n0: () => {
    const z = new BigInteger('0'), n = z.multiply(k.q);
    const key = forge.pki.setRsaPrivateKey(n, k.e, new BigInteger('3'), z, k.q, new BigInteger('1'), new BigInteger('1'), new BigInteger('1'));
    return pack(key, certFor(forge.pki.setRsaPublicKey(n, k.e)));
  },
  // a prime of 0 with the real modulus and every other number of a real key
  zeroprime: () => {
    const key = forge.pki.setRsaPrivateKey(k.n, k.e, k.d, new BigInteger('0'), k.q, k.dP, k.dQ, k.qInv);
    return pack(key, certFor(keys.publicKey));
  },
  // a small prime p = 3 and n = 3q, a valid product (measured only)
  smallprime: () => {
    const q = oddOfBits(1024, 5), p = new BigInteger('3');
    const key = forge.pki.setRsaPrivateKey(p.multiply(q), k.e, k.d, p, q, new BigInteger('1'), k.dQ.mod(q), new BigInteger('1'));
    return pack(key, certFor(forge.pki.setRsaPublicKey(p.multiply(q), k.e)));
  },
  // a very small modulus: n = 15 = 3 * 5, with exponents that match (e = 3, d = 3 modulo 8)
  n15: () => {
    const [p, q, n] = [3, 5, 15].map((x) => new BigInteger(String(x)));
    const key = forge.pki.setRsaPrivateKey(n, new BigInteger('3'), new BigInteger('3'), p, q, new BigInteger('1'), new BigInteger('1'), new BigInteger('2'));
    return pack(key, certFor(forge.pki.setRsaPublicKey(n, new BigInteger('3'))));
  },
  // the modulus 1 (p = 1, q = 1)
  n1: () => {
    const one = new BigInteger('1');
    const key = forge.pki.setRsaPrivateKey(one, new BigInteger('3'), new BigInteger('1'), one, one, new BigInteger('0'), new BigInteger('0'), new BigInteger('1'));
    return pack(key, certFor(forge.pki.setRsaPublicKey(one, new BigInteger('3'))));
  },
  // the certificate carries one more element after its signature (added while the file is written only)
  extra: () => {
    const original = forge.pki.certificateToAsn1;
    forge.pki.certificateToAsn1 = (c) => {
      const a = original(c);
      a.value.push(forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.NULL, false, ''));
      return a;
    };
    try { return pack(k, certFor(keys.publicKey)); } finally { forge.pki.certificateToAsn1 = original; }
  },
};

const name = process.argv[2];
if (!builders[name]) { console.log(JSON.stringify({ case: name, result: 'unknown case' })); process.exit(2); }
const file = builders[name]();
const doc = await PDFDocument.create();
doc.addPage([200, 200]);
const input = await doc.save();
const t0 = Date.now();
let out;
try { await S.signPdf(input, file, 'pw'); out = { result: 'signed' }; }
catch (e) { out = { result: "refused", kind: e.kind, message: e.message, name: e.name, stack: String(e.stack).split("\n").slice(0, 5).join(" | ") }; }
console.log(JSON.stringify({ case: name, ...out, ms: Date.now() - t0 }));
process.exit(0);

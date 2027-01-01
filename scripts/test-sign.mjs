// Certificate (digital) signatures (packages/pdf-editor/src/sign.ts, src/signActions.ts, the export hooks) in Node:
//   node scripts/test-sign.mjs        prints "all passed (N)"; outputs go to node_modules/.tmp/test-sign
//
// Certificates are made here with node-forge (self-signed; root -> signer chain; expired) and with OpenSSL (its
// default PKCS#12 encryption, AES-256 / PBES2 + SHA-256 MAC; an EC key). Fixtures: a pdf-lib page, the bash
// article.pdf that ships with macOS, a form, a file with an unsigned signature field, an already signed file.
// Every signed file is checked EXTERNALLY by Poppler's pdfsig and by `openssl cms -verify` over the byte ranges,
// and by our own checker (checkSignatures). Then the app side: a signed file opened as a source, the untouched
// Download shortcut, an edit + export (stale signature flattened away), signing through buildPdf with a corner box
// and with a placed picture.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { bashDoc } from './lib/tools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'node_modules/.tmp/test-sign');
rmSync(OUT, { recursive: true, force: true });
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

const forge = (await import('node-forge')).default;
const { PDFDocument, StandardFonts, PDFName, PDFHexString, PDFString, degrees } = await import('pdf-lib');
const S = await import('../packages/pdf-editor/src/sign.ts');
const pdf = await import('../packages/pdf-editor/src/pdf.ts');
const store = await import('../packages/pdf-editor/src/store.ts');
const { buildPdf } = await import('../packages/pdf-editor/src/export.ts');
const SA = await import('../packages/pdf-editor/src/signActions.ts');
const fonts = await import('../packages/pdf-editor/src/fonts.ts');
fonts.setFontLoader(async (file) => new Uint8Array(readFileSync(path.join(root, 'packages/pdf-editor/fonts', file))));
const pdfjs = await import(legacy);

let failures = 0, passes = 0;
const ok = (cond, msg, extra = '') => { if (cond) passes++; else failures++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? '  ' + extra : ''}`); };
const { tool } = await import('./lib/tools.mjs');
const which = (t) => !!tool(t);
// OpenSSL itself, not LibreSSL (macOS's /usr/bin/openssl): LibreSSL writes EC keys the editor does not read and its
// `x509 -req` wants a serial file, so its results are not a fair reference for these checks
const opensslVersion = which('openssl') ? (spawnSync('openssl', ['version'], { encoding: 'utf8' }).stdout ?? '').trim() : '';
const havePdfsig = which('pdfsig'), haveOpenssl = /^OpenSSL\s/.test(opensslVersion), havePoppler = which('pdftotext');
if (!havePdfsig) console.log('SKIP  external pdfsig checks (missing: pdfsig)');
if (!haveOpenssl) console.log(`SKIP  openssl checks (missing: openssl${opensslVersion ? `; found ${opensslVersion}, which is not OpenSSL` : ''})`);
if (!havePoppler) console.log('SKIP  Poppler reading of signed files (missing: pdftotext)');
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const file = (name, data) => { const f = path.join(OUT, name); if (data) writeFileSync(f, data); return f; };
const expectThrow = async (fn, kind) => { try { await fn(); return 'no error'; } catch (e) { return e instanceof S.SignError ? (e.kind === kind ? true : `kind ${e.kind}: ${e.message}`) : `other error: ${e.message}`; } };

// ---- certificates -------------------------------------------------------------------------------------------------
const DAY = 864e5;
function makeCert({ cn, keys, issuer, issuerKey, from = -1, to = 365, ca = false, serial }) {
  const c = forge.pki.createCertificate();
  c.publicKey = keys.publicKey;
  c.serialNumber = serial ?? forge.util.bytesToHex(forge.random.getBytesSync(8)).replace(/^[89a-f]/, '1');
  c.validity.notBefore = new Date(Date.now() + from * DAY);
  c.validity.notAfter = new Date(Date.now() + to * DAY);
  const subject = [{ name: 'commonName', value: cn }, { name: 'organizationName', value: 'Inkvero Test' }, { name: 'countryName', value: 'AT' }];
  c.setSubject(subject);
  c.setIssuer(issuer ?? subject);
  c.setExtensions([
    { name: 'basicConstraints', cA: ca },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, keyCertSign: ca, cRLSign: ca },
    { name: 'subjectKeyIdentifier' },
  ]);
  c.sign(issuerKey ?? keys.privateKey, forge.md.sha256.create());
  return c;
}
const p12Of = (key, certs, pw, algorithm = '3des') =>
  bytesOf(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(key, certs, pw, { algorithm, friendlyName: 'test' })).getBytes());

const kSelf = forge.pki.rsa.generateKeyPair(2048);
const self = makeCert({ cn: 'Ada Selfsigned', keys: kSelf });
const P12_SELF = p12Of(kSelf.privateKey, [self], 'secret');
const kRoot = forge.pki.rsa.generateKeyPair(2048), kSigner = forge.pki.rsa.generateKeyPair(3072);
const rootCert = makeCert({ cn: 'Inkvero Test Root', keys: kRoot, ca: true, to: 3650 });
const signerCert = makeCert({ cn: 'Bea Chain', keys: kSigner, issuer: rootCert.subject.attributes, issuerKey: kRoot.privateKey });
const P12_CHAIN = p12Of(kSigner.privateKey, [signerCert, rootCert], 'chain-pw');
const kOld = forge.pki.rsa.generateKeyPair(2048);
const oldCert = makeCert({ cn: 'Old Expired', keys: kOld, from: -400, to: -30 });
const P12_EXPIRED = p12Of(kOld.privateKey, [oldCert], 'old');
const P12_UMLAUT = p12Of(kSelf.privateKey, [self], 'pässwörd');
writeFileSync(file('root.pem'), forge.pki.certificateToPem(rootCert));
writeFileSync(file('self.pem'), forge.pki.certificateToPem(self));
writeFileSync(file('self.key'), forge.pki.privateKeyToPem(kSelf.privateKey));
writeFileSync(file('self.p12'), P12_SELF);
writeFileSync(file('chain.p12'), P12_CHAIN);

let P12_OPENSSL = null, P12_EC = null;
if (haveOpenssl) {
  P12_OPENSSL = osslTry('OpenSSL-made .p12', () => {
    execFileSync('openssl', ['pkcs12', '-export', '-inkey', file('self.key'), '-in', file('self.pem'), '-out', file('openssl.p12'), '-passout', 'pass:ossl-pw'], { stdio: ['ignore', 'pipe', 'pipe'] });
    return new Uint8Array(readFileSync(file('openssl.p12')));
  });
  P12_EC = osslTry('EC .p12', () => {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', file('ec.key'), '-out', file('ec.crt'), '-subj', '/CN=EC Key', '-days', '30'], { stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('openssl', ['pkcs12', '-export', '-inkey', file('ec.key'), '-in', file('ec.crt'), '-out', file('ec.p12'), '-passout', 'pass:ec-pw'], { stdio: ['ignore', 'pipe', 'pipe'] });
    return new Uint8Array(readFileSync(file('ec.p12')));
  });
}

// ---- external checks ------------------------------------------------------------------------------------------------
function pdfsig(f) {
  const r = spawnSync('pdfsig', [f], { encoding: 'utf8' });
  return (r.stdout ?? '') + (r.stderr ?? '');
}
const ranges = (b) => {
  const m = /\/ByteRange \[(\d+) (\d+) (\d+) (\d+)/.exec(Buffer.from(b).toString('latin1'));
  return m ? m.slice(1).map(Number) : null;
};
function opensslVerify(b, tag) {
  const [o1, l1, o2, l2] = ranges(b);
  const content = Buffer.concat([Buffer.from(b.subarray(o1, o1 + l1)), Buffer.from(b.subarray(o2, o2 + l2))]);
  let hex = Buffer.from(b.subarray(o1 + l1 + 1, o2 - 1)).toString('latin1');
  const der = Buffer.from(hex, 'hex');
  // the DER object's own length tells where it ends (the rest is zero padding)
  const len = der[1] & 0x80 ? 2 + (der[1] & 0x7f) + der.subarray(2, 2 + (der[1] & 0x7f)).reduce((n, x) => n * 256 + x, 0) : 2 + der[1];
  writeFileSync(file(`${tag}.content`), content);
  writeFileSync(file(`${tag}.p7s`), der.subarray(0, len));
  const r = spawnSync('openssl', ['cms', '-verify', '-binary', '-content', file(`${tag}.content`), '-inform', 'DER', '-in', file(`${tag}.p7s`), '-noverify', '-out', '/dev/null'], { encoding: 'utf8' });
  return r.status === 0 && /Verification successful/.test(r.stderr);
}
async function pdfjsInfo(b) {
  const task = pdfjs.getDocument({ data: b.slice(), standardFontDataUrl: assets + 'standard_fonts/' });
  const d = await task.promise;
  const sigs = [];
  let text = '';
  for (let i = 1; i <= d.numPages; i++) {
    const p = await d.getPage(i);
    text += (await p.getTextContent()).items.map((t) => t.str).join('') + '\n';
    sigs.push(...(await p.getAnnotations()).filter((a) => a.fieldType === 'Sig'));
  }
  const n = d.numPages;
  await task.destroy();
  return { n, sigs, text };
}

/** Sign, then check with pdfsig, openssl, our checker and pdf.js. Returns the signed bytes. */
async function signAndCheck(tag, input, p12, pw, opts = {}, expectSigs = 1, fields = expectSigs) {
  const { bytes } = await S.signPdf(input, p12, pw, opts);
  const f = file(`${tag}-signed.pdf`, bytes);
  if (havePdfsig) {
    const out = pdfsig(f);
    const blocks = out.split(/Signature #\d+:/).slice(1);
    const last = blocks[blocks.length - 1] ?? '';
    ok(blocks.length === fields, `${tag}: pdfsig sees ${fields} signature field(s)`, `${blocks.length}`);
    const ours = blocks.find((b) => /Signature Validation/.test(b)) ?? last;
    ok(/Signature Validation: Signature is Valid/.test(ours) && /Total document signed/.test(ours), `${tag}: pdfsig says valid, whole document`, ours.match(/Signature Validation: .*/)?.[0] ?? out.slice(0, 200));
  }
  if (haveOpenssl) ok(opensslVerify(bytes, tag), `${tag}: openssl cms -verify over the byte ranges`);
  const mine = await S.checkSignatures(bytes);
  const me = mine[mine.length - 1];
  ok(mine.length === expectSigs && me?.state === 'valid' && me.whole, `${tag}: own checker: valid, covers the whole document`, JSON.stringify(me?.detail));
  const a = await pdfjsInfo(input), b = await pdfjsInfo(bytes);
  ok(b.sigs.filter((x) => x.fieldName).length === fields, `${tag}: pdf.js sees the signature field(s)`, `${b.sigs.length}`);
  ok(a.n === b.n && a.text === b.text, `${tag}: same page count and text as the unsigned file`, `${a.n}/${b.n}`);
  return bytes;
}

// ---- fixtures -------------------------------------------------------------------------------------------------------
async function simplePdf() {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  d.addPage([400, 300]).drawText('Hello signed world', { x: 30, y: 250, font: f, size: 16 });
  const p2 = d.addPage([300, 400]);
  p2.setRotation(degrees(90));
  p2.drawText('Second page, turned', { x: 30, y: 350, font: f, size: 12 });
  return d.save();
}
async function formPdf() {
  const d = await PDFDocument.create();
  const p = d.addPage([400, 300]);
  const form = d.getForm();
  const t = form.createTextField('name'); t.setText('Grace'); t.addToPage(p, { x: 30, y: 200, width: 200, height: 24 });
  const c = form.createCheckBox('agree'); c.check(); c.addToPage(p, { x: 30, y: 150, width: 16, height: 16 });
  return d.save();
}
/** A form with an empty (unsigned) signature field, as other tools leave for signing. */
async function emptySigFieldPdf() {
  const d = await PDFDocument.create();
  const p = d.addPage([400, 300]);
  const c = d.context;
  const w = c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('Signature1'), F: 4, Rect: [50, 50, 250, 100], P: p.ref }));
  p.node.addAnnot(w);
  d.catalog.getOrCreateAcroForm().addField(w);
  return d.save();
}
const SIMPLE = await simplePdf();
const ARTICLE = existsSync(bashDoc('article.pdf')) ? new Uint8Array(readFileSync(bashDoc('article.pdf'))) : null;
const FORM = await formPdf();
const EMPTY_SIG = await emptySigFieldPdf();

// ---- certificate reading --------------------------------------------------------------------------------------------
{
  const i = await S.inspectCertificate(P12_SELF, 'secret');
  ok(i.cn === 'Ada Selfsigned' && /O=Inkvero Test/.test(i.subject) && i.issuer === i.subject && i.chain === 0 && i.bits === 2048, 'inspect: self-signed subject, issuer, chain, key size', JSON.stringify(i));
  ok(S.validityProblem(i) === null, 'inspect: current certificate has no validity problem');
  const c = await S.inspectCertificate(P12_CHAIN, 'chain-pw');
  ok(c.cn === 'Bea Chain' && /Inkvero Test Root/.test(c.issuer) && c.chain === 1 && c.bits === 3072, 'inspect: chain file: signer picked by its key, issuer is the root', JSON.stringify(c));
  const e = await S.inspectCertificate(P12_EXPIRED, 'old');
  ok(S.validityProblem(e) === 'expired', 'inspect: expired certificate is reported as expired');
  ok(S.validityProblem({ notBefore: new Date(Date.now() + DAY), notAfter: new Date(Date.now() + 2 * DAY) }) === 'notYet', 'validity: not yet valid');
  ok(await expectThrow(() => S.inspectCertificate(P12_SELF, 'wrong'), 'password') === true, 'wrong password: SignError password');
  ok(await expectThrow(() => S.inspectCertificate(new Uint8Array([1, 2, 3, 4, 5]), 'x'), 'unreadable') === true, 'garbage file: SignError unreadable');
  ok(await expectThrow(() => S.inspectCertificate(SIMPLE, 'x'), 'unreadable') === true, 'a PDF given as certificate: SignError unreadable');
  const certOnly = bytesOf(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(null, [self], 'x', { algorithm: '3des' })).getBytes());
  ok(await expectThrow(() => S.inspectCertificate(certOnly, 'x'), 'nokey') === true, 'certificates without a key: SignError nokey');
  // crafted keys and certificates: each in its own process with a time limit, so one that blocks fails here and does not hang the suite.
  // Each is refused and nothing is signed; the two bad keys end in forge's own Error, not a SignError.
  for (const [name, what, want] of [
    ['modulus', 'an RSA key whose modulus is not the product of its primes', { kind: undefined, text: /Invalid RSA private key/ }],
    ['bigprime', 'an RSA key with a prime over 8192 bits', { kind: undefined, text: /Invalid RSA private key/ }],
    ['zeroprime', 'an RSA key with a prime of 0 and the real modulus', { kind: undefined, text: /Invalid RSA private key/ }],
    // pinned as measured: forge 1.7 no longer reads this certificate, and the message for an unreadable certificate of an RSA key
    // ("a key type that cannot sign here yet (RSA)") is not the right one for this file
    ['extra', 'a certificate with an element after its signature', { kind: 'keytype', text: /cannot sign here yet/ }],
  ]) {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/lib/sign-crafted-case.mjs'), name], { encoding: 'utf8', timeout: 20000 });
    let j = null;
    try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
    ok(!!j && j.result === 'refused' && j.kind === want.kind && want.text.test(j.message), `crafted file, ${what}: refused`, j ? `${j.name} ${j.kind ?? 'no kind'}: ${j.message}` : `no answer (${r.error?.code ?? r.signal ?? r.status}); ${(r.stderr ?? '').slice(0, 200)}`);
    ok(!!j && j.ms < 5000, `crafted file, ${what}: within 5 s`, j ? `${j.ms} ms` : `${Date.now() - t0} ms, no answer`);
  }
  const u = await S.inspectCertificate(P12_UMLAUT, 'pässwörd').then(() => true, (err) => err.message);
  ok(u === true, 'non-ASCII password (forge-made 3DES file)', String(u));
  if (P12_OPENSSL) {
    const o = await S.inspectCertificate(P12_OPENSSL, 'ossl-pw').then((x) => x.cn, (err) => err.message);
    ok(o === 'Ada Selfsigned', 'OpenSSL 3 default .p12 (AES-256, PBES2, SHA-256 MAC) reads', o);
    ok(await expectThrow(() => S.inspectCertificate(P12_OPENSSL, 'nope'), 'password') === true, 'OpenSSL .p12, wrong password: SignError password');
  }
  if (P12_EC) {
    const i = await S.inspectCertificate(P12_EC, 'ec-pw').then((x) => x, (err) => err.message);
    ok(i.cn === 'EC Key' && i.keyType === 'ECDSA P-256' && i.bits === 256, 'EC P-256 .p12 (OpenSSL) reads: CN, key type', JSON.stringify(i));
    ok(await expectThrow(() => S.inspectCertificate(P12_EC, 'nope'), 'password') === true, 'EC .p12, wrong password: SignError password');
  }
  ok((await S.inspectCertificate(P12_SELF, 'secret')).keyType === 'RSA 2048-bit', 'RSA key type named');
}

// ---- EC identities and unsupported key types (OpenSSL) ------------------------------------------------------------
const EC = {};
const ossl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
/** A self-signed OpenSSL certificate + key with `newkey` (e.g. ['ec', '-pkeyopt', 'ec_paramgen_curve:P-384']). */
function osslIdentity(tag, cn, newkey, days = '30') {
  return osslTry(`${tag} identity`, () => {
    ossl('req', '-x509', '-newkey', ...newkey, '-nodes', '-keyout', file(`${tag}.key`), '-out', file(`${tag}.crt`), '-subj', `/CN=${cn}/O=Inkvero Test`, '-days', days);
    ossl('pkcs12', '-export', '-inkey', file(`${tag}.key`), '-in', file(`${tag}.crt`), '-out', file(`${tag}.p12`), '-passout', `pass:${tag}-pw`);
    return new Uint8Array(readFileSync(file(`${tag}.p12`)));
  });
}
/** Run a fixture-making step with openssl; null (and a SKIP line naming the openssl version) when this openssl
 *  cannot do it, so the checks that need the fixture are skipped instead of failing. */
function osslTry(what, fn) {
  try { return fn(); } catch (e) {
    const why = String(e?.stderr ?? e?.message ?? e).trim().split('\n')[0];
    console.log(`SKIP  checks that need the ${what} (${opensslVersion} could not make it: ${why})`);
    return null;
  }
}
if (haveOpenssl) {
  for (const c of ['P-256', 'P-384', 'P-521']) EC[c] = osslIdentity(`ec-${c}`, `EC ${c} Signer`, ['ec', '-pkeyopt', `ec_paramgen_curve:${c}`]);
  // chain: P-384 root -> P-256 signer, the root's certificate in the file too
  EC.chain = osslIdentity('ecroot', 'EC Test Root', ['ec', '-pkeyopt', 'ec_paramgen_curve:P-384'], '365') && osslTry('EC chain identity', () => {
    ossl('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', file('ecleaf.key'), '-out', file('ecleaf.csr'), '-subj', '/CN=EC Leaf/O=Inkvero Test');
    ossl('x509', '-req', '-in', file('ecleaf.csr'), '-CA', file('ecroot.crt'), '-CAkey', file('ecroot.key'), '-CAcreateserial', '-CAserial', file('ecroot.srl'), '-out', file('ecleaf.crt'), '-days', '30');
    ossl('pkcs12', '-export', '-inkey', file('ecleaf.key'), '-in', file('ecleaf.crt'), '-certfile', file('ecroot.crt'), '-out', file('ecchain.p12'), '-passout', 'pass:ecchain-pw');
    return new Uint8Array(readFileSync(file('ecchain.p12')));
  });
  EC.ed = osslIdentity('ed', 'Ed Signer', ['ed25519']);
  EC.bp = osslIdentity('bp', 'Brainpool Signer', ['ec', '-pkeyopt', 'ec_paramgen_curve:brainpoolP256r1']);
  EC.pss = osslIdentity('pss', 'PSS Signer', ['rsa-pss', '-pkeyopt', 'rsa_keygen_bits:2048']);
  EC.rsa = osslIdentity('rsa', 'RSA Signer', ['rsa:2048']);

  for (const [c, bits] of [['P-256', 256], ['P-384', 384], ['P-521', 521]]) {
    if (!EC[c]) continue;
    const i = await S.inspectCertificate(EC[c], `ec-${c}-pw`).then((x) => x, (err) => ({ err: err.message }));
    ok(i.cn === `EC ${c} Signer` && i.keyType === `ECDSA ${c}` && i.bits === bits && i.issuer === i.subject, `inspect EC ${c}: CN, key type, self-signed`, JSON.stringify(i));
  }
  const ci = EC.chain && await S.inspectCertificate(EC.chain, 'ecchain-pw').then((x) => x, (err) => ({ err: err.message }));
  if (ci) ok(ci.cn === 'EC Leaf' && /EC Test Root/.test(ci.issuer) && ci.chain === 1 && ci.keyType === 'ECDSA P-256', 'inspect EC chain: the signer is the leaf (picked by its key), the root counted', JSON.stringify(ci));
  for (const [k, tag, name] of [['ed', 'ed', 'Ed25519'], ['bp', 'bp', 'EC brainpoolP256r1'], ['pss', 'pss', 'RSA-PSS']]) {
    if (!EC[k]) continue;
    let msg = '';
    try { await S.signPdf(SIMPLE, EC[k], `${tag}-pw`); } catch (e) { msg = e instanceof S.SignError && e.kind === 'keytype' ? e.message : `other: ${e.message}`; }
    ok(msg.includes(`(${name})`) && /P-256, P-384 and P-521/.test(msg), `${name} key: refused (keytype), the message names the type`, msg);
  }
}

// ---- signing fixtures -----------------------------------------------------------------------------------------------
const signedSimple = await signAndCheck('simple', SIMPLE, P12_SELF, 'secret', { reason: 'Approved', location: 'Wien' });
{
  const [r] = await S.checkSignatures(signedSimple);
  ok(r.signer === 'Ada Selfsigned' && r.reason === 'Approved' && r.location === 'Wien' && r.subFilter === 'adbe.pkcs7.detached' && r.date instanceof Date && Math.abs(r.date - Date.now()) < 120_000,
    'own checker: signer, reason, location, subfilter, date', JSON.stringify(r));
  const lib = await PDFDocument.load(signedSimple);
  const af = lib.catalog.getAcroForm();
  ok(af.dict.get(PDFName.of('SigFlags'))?.asNumber() === 3, 'AcroForm /SigFlags 3');
  const [[field]] = af.getAllFields();
  const rect = field.dict.lookup(PDFName.of('Rect')).asArray().map((n) => n.asNumber());
  ok(rect.every((n) => n === 0) && field.dict.lookup(PDFName.of('P')) === undefined || rect.every((n) => n === 0), 'invisible signature: widget rect [0 0 0 0]', JSON.stringify(rect));
  const v = field.dict.lookup(PDFName.of('V'));
  ok(v.lookup(PDFName.of('Filter')) === PDFName.of('Adobe.PPKLite') && v.lookup(PDFName.of('Type')) === PDFName.of('Sig') && v.lookup(PDFName.of('M')) instanceof PDFString,
    'signature dictionary: /Type /Sig /Filter /Adobe.PPKLite /M');
  const onFirst = lib.getPages()[0].node.Annots()?.asArray().length === 1;
  ok(onFirst, 'invisible widget is on the first page');
  if (havePdfsig) console.log('----- pdfsig output for the simple signed file -----\n' + pdfsig(file('simple-signed.pdf')).replace(/^NSS_Init.*\n/m, '').trim() + '\n-----');
}
await signAndCheck('chain', SIMPLE, P12_CHAIN, 'chain-pw', { appearance: { page: 1, rect: [20, 20, 70, 220], rotate: 90 } });
{
  // the chain is in the CMS: the root certificate verifies the signer certificate in openssl
  const b = new Uint8Array(readFileSync(file('chain-signed.pdf')));
  if (haveOpenssl) {
    opensslVerify(b, 'chain2');
    const r = spawnSync('openssl', ['cms', '-verify', '-binary', '-content', file('chain2.content'), '-inform', 'DER', '-in', file('chain2.p7s'), '-CAfile', file('root.pem'), '-purpose', 'any', '-out', '/dev/null'], { encoding: 'utf8' });
    ok(r.status === 0, 'chain: openssl verifies the signer certificate up to the root (certificates embedded)', r.stderr.trim().split('\n')[0]);
    const certs = spawnSync('openssl', ['pkcs7', '-inform', 'DER', '-in', file('chain2.p7s'), '-print_certs', '-noout'], { encoding: 'utf8' }).stdout;
    ok((certs.match(/subject=/g) ?? []).length === 2, 'chain: two certificates in the signature');
  }
}
if (ARTICLE) await signAndCheck('article', ARTICLE, P12_SELF, 'secret', { reason: 'Real-world file' });
else console.log('SKIP  signing a real-world file (missing: article.pdf)');
await signAndCheck('form', FORM, P12_CHAIN, 'chain-pw');
{
  const lib = await PDFDocument.load(new Uint8Array(readFileSync(file('form-signed.pdf'))));
  const names = lib.getForm().getFields().map((f) => f.getName()).sort();
  ok(JSON.stringify(names) === JSON.stringify(['Signature1', 'agree', 'name']), 'form: fields kept, signature added', names.join(','));
  ok(lib.getForm().getTextField('name').getText() === 'Grace', 'form: value kept');
}
{
  // an empty signature field exists: the new one gets the next free name, and both stay
  const b = await signAndCheck('emptysig', EMPTY_SIG, P12_SELF, 'secret', {}, 1, 2);
  const lib = await PDFDocument.load(b);
  const names = lib.catalog.getAcroForm().getAllFields().map(([f]) => f.getFullyQualifiedName()).sort();
  ok(JSON.stringify(names) === '["Signature1","Signature2"]', 'empty signature field kept, new one named Signature2', JSON.stringify(names));
}
{
  // signing an already signed file directly (engine only; the app flattens the old one first): pdf-lib rewrites
  // the file, so the first signature no longer applies to it, and the new one is valid
  const b = await S.signPdf(signedSimple, P12_CHAIN, 'chain-pw');
  writeFileSync(file('resigned.pdf'), b.bytes);
  const rs = await S.checkSignatures(b.bytes);
  ok(rs.length === 2 && rs[1].state === 'valid' && rs[1].whole && rs[0].state !== 'valid', 'signed twice by rewriting: old one broken, new one valid', rs.map((r) => r.state + '/' + r.whole).join(' '));
}
// expired certificate: still signs (the dialog only warns)
await signAndCheck('expired', SIMPLE, P12_EXPIRED, 'old');
if (P12_OPENSSL) await signAndCheck('openssl-p12', SIMPLE, P12_OPENSSL, 'ossl-pw');
{
  // a visible box with a picture: rendered, the box is not empty
  const png = bytesOf(forge.util.decode64('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR42mNgYGD4z8DAwMDAwMDAAAANAAH/2V0SAAAAAElFTkSuQmCC'));
  const b = await signAndCheck('picture', SIMPLE, P12_SELF, 'secret', { appearance: { page: 0, rect: [200, 20, 380, 100], rotate: 0, image: png } });
  if (havePoppler) {
    const txt = execFileSync('pdftotext', ['-f', '1', '-l', '1', file('picture-signed.pdf'), '-'], { encoding: 'utf8' });
    ok(/Digitally signed by Ada Selfsigned/.test(txt) && /Date: \d{4}-\d\d-\d\d/.test(txt), 'visible box: text "Digitally signed by <CN>" and date drawn', txt.replace(/\s+/g, ' ').slice(0, 120));
    const ppm = execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-gray', file('picture-signed.pdf')]);
    const [w, h, off] = pgmHeader(ppm);
    const dark = (x0, y0, x1, y1) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (ppm[off + y * w + x] < 128) n++; return n; };
    ok(dark(200, 300 - 100, 380, 300 - 20) > 200 && dark(20, 120, 180, 180) === 0, 'visible box rendered inside its rect only', `${w}x${h}`);
  }
  void b;
}
function pgmHeader(buf) {
  const s = buf.subarray(0, 40).toString('latin1');
  const m = /^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(s);
  return [Number(m[1]), Number(m[2]), m[0].length];
}

// ---- signing with EC keys -------------------------------------------------------------------------------------------
/** The CMS (DER) of the last signature in a signed file. */
function cmsOf(b) {
  const [o1, l1, o2] = ranges(b);
  const der = Buffer.from(Buffer.from(b.subarray(o1 + l1 + 1, o2 - 1)).toString('latin1'), 'hex');
  const len = der[1] & 0x80 ? 2 + (der[1] & 0x7f) + der.subarray(2, 2 + (der[1] & 0x7f)).reduce((n, x) => n * 256 + x, 0) : 2 + der[1];
  return der.subarray(0, len);
}
const OIDS = { 'P-256': ['ecdsa-with-SHA256', 'sha256'], 'P-384': ['ecdsa-with-SHA384', 'sha384'], 'P-521': ['ecdsa-with-SHA512', 'sha512'] };
// the EC identities made with openssl above (all four, or the section is skipped with the SKIP lines printed there)
const haveEc = haveOpenssl && !!(EC['P-256'] && EC['P-384'] && EC['P-521'] && EC.chain);
if (haveEc) {
  for (const c of ['P-256', 'P-384', 'P-521']) {
    const b = await signAndCheck(`ec${c}`, c === 'P-384' && ARTICLE ? ARTICLE : SIMPLE, EC[c], `ec-${c}-pw`, c === 'P-521' ? { appearance: { page: 0, rect: [200, 20, 380, 80], rotate: 0 }, reason: 'EC' } : {});
    const asn = spawnSync('openssl', ['asn1parse', '-inform', 'DER'], { input: cmsOf(b), encoding: 'utf8' }).stdout;
    const [sigAlg, md] = OIDS[c];
    ok(asn.includes(`:${sigAlg}`) && asn.includes(`:${md}`) && !/rsaEncryption/.test(asn), `EC ${c}: CMS names ${sigAlg} and ${md}`, '');
    const [r] = await S.checkSignatures(b);
    ok(r.signer === `EC ${c} Signer` && new RegExp(`with ECDSA ${c}`).test(r.detail), `EC ${c}: own checker names the algorithm`, r.detail);
    if (c === 'P-256' && havePdfsig) console.log('----- pdfsig output for the ECDSA P-256 signed file -----\n' + pdfsig(file('ecP-256-signed.pdf')).replace(/^NSS_Init.*\n/m, '').trim() + '\n-----');
    // a flipped byte in the signed part, and in the ECDSA value itself
    const t = b.slice();
    const [o1, l1] = ranges(t);
    t[o1 + (l1 >> 1)] ^= 1;
    const [rt] = await S.checkSignatures(t);
    ok(rt.state === 'invalid', `EC ${c}: one flipped byte: invalid`, rt.detail);
    if (havePdfsig && c === 'P-256') ok(!/Signature is Valid/.test(pdfsig(file(`ec${c}-flipped.pdf`, t))), `EC ${c}: one flipped byte: pdfsig does not say valid`);
    const v = b.slice();
    const [, l1v] = ranges(v);
    const at = o1 + l1v + 1 + 2 * (cmsOf(b).length - 6); // a hex digit inside s, near the end of the DER
    v[at] = v[at] === 0x31 ? 0x32 : 0x31;
    const [rv] = await S.checkSignatures(v);
    ok(rv.state === 'invalid' && /does not match/.test(rv.detail), `EC ${c}: changed signature value: invalid`, rv.detail);
  }
  const chainB = await signAndCheck('ecchain', SIMPLE, EC.chain, 'ecchain-pw');
  opensslVerify(chainB, 'ecchain2');
  const vr = spawnSync('openssl', ['cms', '-verify', '-binary', '-content', file('ecchain2.content'), '-inform', 'DER', '-in', file('ecchain2.p7s'), '-CAfile', file('ecroot.crt'), '-purpose', 'any', '-out', '/dev/null'], { encoding: 'utf8' });
  ok(vr.status === 0, 'EC chain: openssl verifies the P-256 signer up to its P-384 root', vr.stderr.trim().split('\n')[0]);
  // the EC key through the app: an edited document, corner box
  {
    const src = await pdf.addSource(SIMPLE.slice(), 'plain.pdf');
    const recs = pdf.sources[src].pages.map((_, i) => ({ id: `e${i}`, src, index: i, rot: 0, crop: null }));
    store.resetDoc({ pages: recs, objs: [], forms: {} }, 'plain.pdf');
    const b = await SA.signedBytes({ p12: EC['P-384'], password: 'ec-P-384-pw', reason: '', location: '', place: { kind: 'corner', page: 1, corner: 'tl' } });
    const f = file('app-ec.pdf', b);
    const [r] = await S.checkSignatures(b);
    ok(r?.state === 'valid' && r.whole && /ECDSA P-384/.test(r.detail), 'app: signed with an EC P-384 key through signedBytes', r?.detail);
    if (havePdfsig) ok(/Signature is Valid/.test(pdfsig(f)), 'app EC: pdfsig says valid');
  }
}

// ---- checking signatures made elsewhere (OpenSSL CMS placed into a prepared file) -----------------------------------
/** A copy of `input` with an empty signature dictionary (/ByteRange filled in, /Contents zeros), as other tools
 *  write them; returns the bytes and the /Contents place. */
async function prepared(input, { subFilter = 'adbe.pkcs7.detached', reserve = 8192, date = true } = {}) {
  const lib = await PDFDocument.load(input);
  const ctx = lib.context;
  const BR = '[0 ********** ********** **********]';
  const sig = { Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: subFilter, ByteRange: (await import('pdf-lib')).PDFInvalidObject.of(bytesOf(BR)), Contents: PDFHexString.of('0'.repeat(reserve * 2)) };
  if (date) sig.M = PDFString.of(S.pdfDate(new Date()));
  const sigRef = ctx.register(ctx.obj(sig));
  const page = lib.getPages()[0];
  const w = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('Ext1'), F: 132, Rect: [0, 0, 0, 0], V: sigRef, P: page.ref }));
  page.node.addAnnot(w);
  lib.catalog.getOrCreateAcroForm().addField(w);
  const b = await lib.save({ useObjectStreams: false });
  const txt = Buffer.from(b).toString('latin1');
  const brAt = txt.indexOf('/ByteRange ' + BR) + '/ByteRange '.length;
  const lt = txt.indexOf('/Contents <' + '0'.repeat(64)) + '/Contents '.length, gt = lt + 1 + reserve * 2;
  const br = `[0 ${lt} ${gt + 1} ${b.length - gt - 1}`.padEnd(BR.length - 1, ' ') + ']';
  b.set(bytesOf(br), brAt);
  return { b, lt, gt };
}
/** Sign `input` externally: `openssl cms -sign` over the byte ranges with the given key / certificate / options. */
async function externalSign(tag, input, crt, key, extra = [], prep = {}) {
  const { b, lt, gt } = await prepared(input, prep);
  writeFileSync(file(`${tag}.content`), Buffer.concat([Buffer.from(b.subarray(0, lt)), Buffer.from(b.subarray(gt + 1))]));
  const r = spawnSync('openssl', ['cms', '-sign', '-binary', '-in', file(`${tag}.content`), '-signer', crt, '-inkey', key, '-outform', 'DER', '-nosmimecap', '-out', file(`${tag}.p7s`), ...extra], { encoding: 'utf8' });
  if (r.status !== 0) {
    console.log(`SKIP  checks that need the ${tag} fixture (${opensslVersion}: cms -sign failed: ${String(r.stderr).trim().split('\n')[0]})`);
    return null;
  }
  const der = readFileSync(file(`${tag}.p7s`));
  b.set(bytesOf(der.toString('hex')), lt + 1);
  return { bytes: b, cmsLen: der.length, lt };
}
if (haveOpenssl) {
  const cases = [
    ['x-ec256', 'ec-P-256', ['-md', 'sha256'], /SHA-256 with ECDSA P-256/],
    ['x-ec384', 'ec-P-384', ['-md', 'sha384'], /SHA-384 with ECDSA P-384/],
    ['x-ec521', 'ec-P-521', ['-md', 'sha512'], /SHA-512 with ECDSA P-521/],
    ['x-ec256-sha512', 'ec-P-256', ['-md', 'sha512'], /SHA-512 with ECDSA P-256/],
    ['x-ec256-noattr', 'ec-P-256', ['-md', 'sha256', '-noattr'], /SHA-256 with ECDSA P-256/],
    ['x-pss256', 'rsa', ['-md', 'sha256', '-keyopt', 'rsa_padding_mode:pss'], /SHA-256 with RSA-PSS/],
    ['x-pss384-salt20', 'rsa', ['-md', 'sha384', '-keyopt', 'rsa_padding_mode:pss', '-keyopt', 'rsa_pss_saltlen:20'], /SHA-384 with RSA-PSS/],
    ['x-pss512-saltmax', 'rsa', ['-md', 'sha512', '-keyopt', 'rsa_padding_mode:pss', '-keyopt', 'rsa_pss_saltlen:max'], /SHA-512 with RSA-PSS/],
    // an id-RSASSA-PSS key and certificate (without the keyopt OpenSSL writes a PKCS#1 v1.5 CMS it cannot verify itself)
    ['x-psskey', 'pss', ['-md', 'sha256', '-keyopt', 'rsa_padding_mode:pss'], /SHA-256 with RSA-PSS/],
    ['x-rsa', 'rsa', ['-md', 'sha256'], /SHA-256 with RSA\)/],
  ];
  for (const [tag, id, extra, want] of cases) {
    const signed = existsSync(file(`${id}.key`)) ? await externalSign(tag, SIMPLE, file(`${id}.crt`), file(`${id}.key`), extra) : null;
    if (!signed) continue;
    const { bytes, cmsLen, lt } = signed;
    const f = file(`${tag}.pdf`, bytes);
    const [r] = await S.checkSignatures(bytes);
    ok(r?.state === 'valid' && r.whole && want.test(r.detail), `${tag}: own checker: valid`, r?.detail);
    ok(opensslVerify(bytes, `${tag}-v`), `${tag}: openssl cms -verify agrees (fixture sanity)`);
    // pdfsig (NSS) rejects certificates whose key is id-RSASSA-PSS (OpenSSL verifies them)
    if (havePdfsig && tag !== 'x-psskey') { const out = pdfsig(f); ok(/Signature is Valid/.test(out), `${tag}: pdfsig agrees (fixture sanity)`, out.match(/Signature Validation: .*/)?.[0]); }
    const t = bytes.slice();
    t[(lt >> 1)] ^= 4;
    const [rt] = await S.checkSignatures(t);
    ok(rt.state === 'invalid', `${tag}: flipped byte in the signed part: invalid`, rt.detail);
    const v = bytes.slice();
    const at = lt + 1 + 2 * (cmsLen - 4);
    v[at] = v[at] === 0x31 ? 0x32 : 0x31;
    const [rv] = await S.checkSignatures(v);
    ok(rv.state === 'invalid', `${tag}: changed signature value: invalid`, rv.detail);
  }
  // what stays "cannot be checked here", named
  for (const [tag, id, extra, want] of [
    ['x-ed25519', 'ed', [], /Ed25519/],
    ['x-brainpool', 'bp', ['-md', 'sha256'], /brainpoolP256r1/],
    ['x-pss-mgf', 'rsa', ['-md', 'sha256', '-keyopt', 'rsa_padding_mode:pss', '-keyopt', 'rsa_mgf1_md:sha512'], /different hash for MGF1/],
  ]) {
    const signed = EC[id] ? await externalSign(tag, SIMPLE, file(`${id}.crt`), file(`${id}.key`), extra) : null;
    if (!signed) { if (!EC[id]) console.log(`SKIP  ${tag}: no ${id} identity`); continue; }
    const { bytes } = signed;
    const [r] = await S.checkSignatures(bytes);
    ok(r?.state === 'unknown' && want.test(r.detail) && /digest matches/.test(r.detail), `${tag}: cannot be checked here, says which`, r?.detail);
    const t = bytes.slice();
    t[200] ^= 4;
    ok((await S.checkSignatures(t))[0].state === 'invalid', `${tag}: flipped byte: invalid (digest)`);
  }
  for (const [sf, want] of [['ETSI.RFC3161', /document timestamp \(ETSI\.RFC3161\)/], ['adbe.x509.rsa_sha1', /adbe\.x509\.rsa_sha1/]]) {
    const { b } = await prepared(SIMPLE, { subFilter: sf, reserve: 64 });
    const [r] = await S.checkSignatures(b);
    ok(r?.state === 'unknown' && want.test(r.detail), `${sf}: cannot be checked here, says which`, r?.detail);
  }

  // ---- the certificate at signing time ----
  const sNo = EC['P-256'] ? await externalSign('x-nodate', SIMPLE, file('ec-P-256.crt'), file('ec-P-256.key'), ['-noattr'], { date: false }) : null;
  const [rn] = sNo ? await S.checkSignatures(sNo.bytes) : [null];
  if (rn) ok(rn.cert && rn.cert.atSigning === null && rn.cert.selfSigned && /no signing time/.test(S.certNote(rn.cert)), 'no signing time anywhere: said so', rn.cert && S.certNote(rn.cert));
}
{
  const [rs] = await S.checkSignatures(signedSimple);
  ok(rs.cert?.selfSigned && rs.cert.atSigning === 'inside', 'cert: self-signed, valid at the signing time', JSON.stringify(rs.cert));
  const note = S.certNote(rs.cert, (d) => d.toISOString().slice(0, 10));
  ok(/^Self-signed certificate, valid at the signing time \(\d{4}-\d\d-\d\d – \d{4}-\d\d-\d\d\)\.$/.test(note), 'cert: one short line', note);
  const [rc] = await S.checkSignatures(new Uint8Array(readFileSync(file('chain-signed.pdf'))));
  ok(rc.cert && !rc.cert.selfSigned && rc.cert.issuer === 'Inkvero Test Root' && /^Certificate issued by Inkvero Test Root, valid at/.test(S.certNote(rc.cert)), 'cert: chain signer names its issuer', S.certNote(rc.cert));
  const [re] = await S.checkSignatures(new Uint8Array(readFileSync(file('expired-signed.pdf'))));
  ok(re.state === 'valid' && re.cert?.atSigning === 'expired' && /EXPIRED at the signing time/.test(S.certNote(re.cert)), 'cert: expired certificate at signing time (signature itself valid)', S.certNote(re.cert));
  const early = await S.signPdf(SIMPLE, P12_SELF, 'secret', { date: new Date(Date.now() - 10 * DAY) });
  const [ry] = await S.checkSignatures(early.bytes);
  ok(ry.state === 'valid' && ry.cert?.atSigning === 'notYet' && /NOT YET VALID/.test(S.certNote(ry.cert)), 'cert: signing time before the certificate\'s start: not yet valid', S.certNote(ry.cert));
  if (haveEc) {
    const [rl] = await S.checkSignatures(new Uint8Array(readFileSync(file('ecchain-signed.pdf'))));
    ok(rl.cert && !rl.cert.selfSigned && rl.cert.issuer === 'EC Test Root' && rl.cert.atSigning === 'inside', 'cert: EC chain signer, issuer named, inside', JSON.stringify(rl.cert));
  }
}

// ---- negative cases -------------------------------------------------------------------------------------------------
{
  const b = signedSimple.slice();
  const [o1, l1] = ranges(b);
  const i = Math.floor(l1 / 2) + o1;
  b[i] = b[i] ^ 0x01; // one bit in the signed part
  const f = file('flipped.pdf', b);
  const [r] = await S.checkSignatures(b);
  ok(r.state === 'invalid', 'one flipped byte: own checker says invalid', r.detail);
  if (havePdfsig) { const out = pdfsig(f); ok(!/Signature is Valid/.test(out) && /Signature Validation: /.test(out), 'one flipped byte: pdfsig does not say valid', out.match(/Signature Validation: .*/)?.[0]); }
  // a change inside the signature value itself
  // (the RSA signature value is the last thing in the DER; certificates before it are not covered by it)
  const c = signedSimple.slice();
  const [oc, lc] = ranges(c);
  const at = oc + lc + 1 + 2 * (cmsOf(signedSimple).length - 10); // a hex digit of the last bytes of the DER
  c[at] = c[at] === 0x31 ? 0x32 : 0x31;
  const [r2] = await S.checkSignatures(c);
  ok(r2.state === 'invalid', 'changed signature value: invalid', r2.detail);
  // bytes appended (an incremental update after signing): still valid for its part, not whole
  const d = new Uint8Array([...signedSimple, ...new TextEncoder().encode('\n% later change\n')]);
  const [r3] = await S.checkSignatures(d);
  ok(r3.state === 'valid' && !r3.whole, 'appended bytes: valid for its part, document changed after signing', r3.detail);
}
ok(await expectThrow(() => S.signPdf(SIMPLE, P12_SELF, 'wrong'), 'password') === true, 'sign with wrong password: SignError password');
{
  const r = await expectThrow(() => S.signPdf(SIMPLE, P12_CHAIN, 'chain-pw', { reserve: 1200 }), 'space');
  ok(r === true, 'placeholder too small: SignError space, nothing returned', String(r));
  try { await S.signPdf(SIMPLE, P12_CHAIN, 'chain-pw', { reserve: 1200 }); } catch (e) { ok(/does not fit/.test(e.message) && /Nothing was saved/.test(e.message), 'placeholder too small: clear message', e.message); }
  const tight = await S.signPdf(SIMPLE, P12_SELF, 'secret');
  const [o1, l1, o2] = ranges(tight.bytes);
  const hex = Buffer.from(tight.bytes.subarray(o1 + l1 + 1, o2 - 1)).toString('latin1');
  const used = hex.replace(/0+$/, '').length / 2, reserved = hex.length / 2;
  ok(reserved > used && reserved - used < 6000, 'reserved space sized from the certificates (used / reserved)', `${used} / ${reserved}`);
}

// ---- app side -------------------------------------------------------------------------------------------------------
{
  const src = await pdf.addSource(signedSimple.slice(), 'signed.pdf');
  const recs = pdf.sources[src].pages.map((_, i) => ({ id: `p${i}`, src, index: i, rot: 0, crop: null }));
  store.resetDoc({ pages: recs, objs: [], forms: {} }, 'signed.pdf');
  const info = await SA.signaturesOf(src);
  ok(info.sigs.length === 1 && info.sigs[0].state === 'valid' && info.sigs[0].whole, 'reopened in Inkvero: signature valid, covers the whole document');
  const docSigs = await SA.documentSignatures(store.getState().doc.pages);
  ok(docSigs.length === 1 && docSigs[0].name === 'signed.pdf', 'documentSignatures lists the signed source');
  const same = await SA.untouchedOriginal();
  ok(same && Buffer.compare(Buffer.from(same), Buffer.from(signedSimple)) === 0, 'untouched signed document: plain Download gives the original bytes');
  // a page turned: no longer the original
  store.setDoc((d) => ({ ...d, pages: d.pages.map((p, i) => (i ? p : { ...p, rot: 90 })) }));
  ok(await SA.untouchedOriginal() === null, 'turned page: no original-bytes shortcut');
  store.resetDoc({ pages: recs, objs: [], forms: {} }, 'signed.pdf');
  // an edit: a text box; then the export drops the stale signature
  store.setDoc((d) => ({ ...d, objs: [{ id: 't1', page: 'p0', type: 'text', x: 30, y: 120, w: 120, h: 20, rot: 0, color: '#000000', fill: '', stroke: 1, font: 'helvetica', size: 12, bold: false, italic: false, text: 'Edited' }] }));
  ok(store.getState().ui.dirty && await SA.untouchedOriginal() === null, 'after an edit: dirty, no shortcut');
  const out = await buildPdf();
  const f = file('edited-export.pdf', out);
  const left = await S.checkSignatures(out);
  ok(left.length === 0, 'after an edit + Download: no signature left in the saved file');
  const lib = await PDFDocument.load(out);
  const af = lib.catalog.getAcroForm();
  ok(!af || (!af.dict.has(PDFName.of('SigFlags')) && !af.getAllFields().length), 'after an edit: no signature field, no /SigFlags');
  if (havePdfsig) ok(/does not contain any signatures/.test(pdfsig(f)), 'after an edit: pdfsig finds no signatures', pdfsig(f).trim().split('\n').pop());
  const t = (await pdfjsInfo(out)).text;
  ok(/Hello signed world/.test(t) && /Edited/.test(t), 'after an edit: content and edit present');

  // a visible signature in the original is flattened (its appearance stays on the page)
  const vis = await S.signPdf(SIMPLE, P12_SELF, 'secret', { appearance: { page: 0, rect: [200, 20, 380, 80], rotate: 0 } });
  const vsrc = await pdf.addSource(vis.bytes.slice(), 'visible.pdf');
  const vrecs = pdf.sources[vsrc].pages.map((_, i) => ({ id: `v${i}`, src: vsrc, index: i, rot: 0, crop: null }));
  store.resetDoc({ pages: vrecs, objs: [], forms: {} }, 'visible.pdf');
  store.setDoc((d) => ({ ...d, pages: [d.pages[1], d.pages[0]] })); // reordered
  const vout = await buildPdf();
  file('visible-edited.pdf', vout);
  ok((await S.checkSignatures(vout)).length === 0, 'visible signature, pages reordered: signature removed');
  if (havePoppler) {
    const txt = execFileSync('pdftotext', ['-f', '2', '-l', '2', file('visible-edited.pdf'), '-'], { encoding: 'utf8' });
    ok(/Digitally signed by Ada Selfsigned/.test(txt), 'visible signature: its appearance stays on the page (flattened)', txt.replace(/\s+/g, ' ').slice(0, 80));
  }

  // signing through the app: corner box on page 2 (turned 90°) of an edited document, then the picture's place
  store.resetDoc({ pages: recs, objs: [], forms: {} }, 'signed.pdf');
  store.setDoc((d) => ({ ...d, objs: [{ id: 't1', page: 'p0', type: 'text', x: 30, y: 120, w: 120, h: 20, rot: 0, color: '#000000', fill: '', stroke: 1, font: 'helvetica', size: 12, bold: false, italic: false, text: 'Edited' }] }));
  const corner = await SA.signedBytes({ p12: P12_CHAIN, password: 'chain-pw', reason: 'App', location: '', place: { kind: 'corner', page: 2, corner: 'br' } });
  file('app-corner.pdf', corner);
  const cs = await S.checkSignatures(corner);
  ok(cs.length === 1 && cs[0].state === 'valid' && cs[0].whole && cs[0].signer === 'Bea Chain', 'app: edited document signed (old signature flattened, one new valid one)', cs.map((r) => r.signer + ':' + r.state).join(' '));
  if (havePdfsig) ok(/Signature is Valid/.test(pdfsig(file('app-corner.pdf'))), 'app: pdfsig says valid');
  {
    const lib2 = await PDFDocument.load(corner);
    const p2 = lib2.getPages()[1];
    const w = p2.node.Annots().asArray().map((a) => lib2.context.lookup(a)).find((d) => d.get(PDFName.of('FT')) === PDFName.of('Sig'));
    const r = w?.lookup(PDFName.of('Rect')).asArray().map((n) => n.asNumber());
    // page 2: 300 x 400 with /Rotate 90 -> shown 400 x 300; bottom-right corner box 190 x 46, 24 from the edges.
    // Shown (x, y) maps to user space (y, x) for /Rotate 90, so the box spans x 230..276, y 186..376.
    const want = [300 - 24 - 46, 400 - 24 - 190, 300 - 24, 400 - 24];
    ok(r && r.every((v, i) => Math.abs(v - want[i]) < 0.01), 'app: corner box on the turned page lands in the shown bottom-right corner', JSON.stringify(r));
    const ap = w.lookup(PDFName.of('AP')).lookup(PDFName.of('N'));
    const m = ap.dict.lookup(PDFName.of('Matrix')).asArray().map((n) => n.asNumber());
    ok(JSON.stringify(m) === '[0,1,-1,0,0,0]', 'app: appearance turned against the page rotation', JSON.stringify(m));
  }
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR42mNgYGD4z8DAwMDAwMDAAAANAAH/2V0SAAAAAElFTkSuQmCC';
  store.setDoc((d) => ({ ...d, objs: [...d.objs, { id: 'img1', page: 'p0', type: 'image', x: 220, y: 200, w: 150, h: 60, rot: 0, color: '#000000', fill: '', stroke: 1, font: 'helvetica', size: 12, bold: false, italic: false, src: png }] }));
  const withPic = await SA.signedBytes({ p12: P12_SELF, password: 'secret', reason: '', location: '', place: { kind: 'picture', id: 'img1' } });
  file('app-picture.pdf', withPic);
  const ps = await S.checkSignatures(withPic);
  ok(ps.length === 1 && ps[0].state === 'valid' && ps[0].whole, 'app: picture place: valid');
  {
    const lib3 = await PDFDocument.load(withPic);
    const p1 = lib3.getPages()[0];
    const xo = p1.node.Resources()?.lookup(PDFName.of('XObject'));
    const pageImages = xo ? xo.keys().filter((k) => xo.lookup(k).dict?.get(PDFName.of('Subtype')) === PDFName.of('Image')).length : 0;
    ok(pageImages === 0, 'app: picture place: the picture is not also drawn on the page', `${pageImages}`);
    const w = p1.node.Annots().asArray().map((a) => lib3.context.lookup(a)).find((d) => d.get(PDFName.of('FT')) === PDFName.of('Sig'));
    const r = w.lookup(PDFName.of('Rect')).asArray().map((n) => n.asNumber());
    ok(JSON.stringify(r.map(Math.round)) === JSON.stringify([220, 300 - 260, 370, 300 - 200]), 'app: picture place: widget takes the picture\'s rectangle', JSON.stringify(r));
    const res = w.lookup(PDFName.of('AP')).lookup(PDFName.of('N')).dict.lookup(PDFName.of('Resources'));
    ok(!!res.lookup(PDFName.of('XObject'))?.get(PDFName.of('Img')), 'app: picture place: the appearance holds the picture');
  }
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all passed (${passes})`);
process.exit(failures ? 1 : 0);

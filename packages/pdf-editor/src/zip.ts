// A minimal ZIP writer (stored, no compression: PDFs and images are already compressed). Used when one action
// produces several files (split into files, export pages as images), so the browser saves a single download.
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export interface ZipEntry { /** path inside the archive, '/' separated, unique */ name: string; bytes: Uint8Array }
/** The archive as bytes. Names are stored as UTF-8; `date` (default now) is every entry's modification time. */
export function zip(entries: ZipEntry[], date = new Date()): Uint8Array {
  const enc = new TextEncoder();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name), crc = crc32(e.bytes), n = e.bytes.length;
    const head = (sig: number, extra: number) => {
      const b = new Uint8Array(extra + name.length), v = new DataView(b.buffer);
      let p = 0;
      const u16 = (x: number) => { v.setUint16(p, x, true); p += 2; }, u32 = (x: number) => { v.setUint32(p, x, true); p += 4; };
      u32(sig);
      if (sig === 0x02014b50) u16(20);                 // version made by
      u16(20); u16(0x0800); u16(0); u16(time); u16(day); // version needed, UTF-8 names, stored, time, date
      u32(crc); u32(n); u32(n); u16(name.length); u16(0);
      if (sig === 0x02014b50) { u16(0); u16(0); u16(0); u32(0); u32(offset); } // comment, disk, attrs, local header offset
      b.set(name, p);
      return b;
    };
    const local = head(0x04034b50, 30);
    central.push(head(0x02014b50, 46));
    parts.push(local, e.bytes);
    offset += local.length + n;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, entries.length, true); v.setUint16(10, entries.length, true);
  v.setUint32(12, cdSize, true); v.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const b of [...parts, ...central, end]) { out.set(b, p); p += b.length; }
  return out;
}

/* GuestMint — minimal ZIP archive writer + reader (STORE method only
   on write; the reader also inflates DEFLATE entries when the browser
   offers DecompressionStream, so a package re-zipped by another tool
   still opens).
   Pure JS, no dependencies, no DOM: unit-tested in Node.
   Why STORE: the payload is recorded audio (WebM/WAV), which barely
   compresses; a store-only writer keeps this file small and its output
   byte-exact testable. The archive exists so a whole session — every
   track, the mix, the notes, the chat — travels as ONE file. */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/* DOS date/time (the ZIP format's timestamp fields), from a JS Date in
   local time. Years clamp to the format's 1980–2107 range. */
export function dosDateTime(date) {
  const d = date instanceof Date ? date : new Date(date || Date.now());
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { dosTime, dosDate };
}

/* Build a ZIP archive (STORE entries) from [{name, data, date?}] where
   data is a Uint8Array. Returns a Uint8Array of the whole archive.
   Names are normalised to forward slashes; empty/duplicate names and
   path traversal segments are rejected loudly — a package must never
   smuggle a "../" path into an extractor. */
export function createZip(entries) {
  if (!Array.isArray(entries)) throw new Error('createZip: entries must be an array');
  const seen = new Set();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = normaliseZipName(entry && entry.name);
    if (seen.has(name)) throw new Error('createZip: duplicate entry name ' + name);
    seen.add(name);
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data || []);
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);
    const { dosTime, dosDate } = dosDateTime(entry.date);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);            // version needed
    local.setUint16(6, 0x0800, true);        // UTF-8 names
    local.setUint16(8, 0, true);             // STORE
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);               // version made by
    cd.setUint16(6, 20, true);               // version needed
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, dosTime, true);
    cd.setUint16(14, dosDate, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) cdSize += c.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, cdStart, true);
  const total = cdStart + cdSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of [...chunks, ...central, new Uint8Array(end.buffer)]) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export function normaliseZipName(name) {
  const n = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!n) throw new Error('zip entry name is empty');
  if (n.split('/').some(part => part === '..' || part === '.')) {
    throw new Error('zip entry name must not contain . or .. segments: ' + n);
  }
  return n;
}

/* Read an archive back: returns [{name, data: Uint8Array, method}].
   Parses the central directory (the authoritative index), verifies
   each entry's CRC, and rejects anything malformed with a plain
   error message the UI can show. Async because DEFLATE entries use
   DecompressionStream where available. */
export async function readZip(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (buf.length < 22) throw new Error('That file is too small to be a ZIP archive.');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Find the End Of Central Directory record (scan the tail comment window).
  let eocd = -1;
  const scanFloor = Math.max(0, buf.length - 22 - 65536);
  for (let i = buf.length - 22; i >= scanFloor; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('That file is not a ZIP archive (no directory found).');
  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) throw new Error('The ZIP directory is damaged.');
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    // Local header: skip its own name/extra to reach the data.
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('A file inside the ZIP is damaged (' + name + ').');
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      data = new Uint8Array(raw);
    } else if (method === 8) {
      data = await inflateRaw(raw);
    } else {
      throw new Error('Unsupported ZIP compression for ' + name + ' (method ' + method + ').');
    }
    if (crc32(data) !== crc) throw new Error('A file inside the ZIP failed its integrity check (' + name + ').');
    out.push({ name, data, method });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function inflateRaw(raw) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot open compressed entries in that ZIP.');
  }
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

const CRC_TABLE = new Uint32Array(256);

for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array, seed = 0): number {
  let crc = (seed ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(date: Date): { time: number; date: number } {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

export interface ZipEntry {
  name: string;
  data: Blob;
}

function blobPart(bytes: Uint8Array): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer]);
}

function u16(value: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, value, true);
  return b;
}

function u32(value: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, value, true);
  return b;
}

async function crc32Blob(blob: Blob): Promise<number> {
  if (typeof blob.stream !== 'function') {
    return crc32(new Uint8Array(await blob.arrayBuffer()));
  }
  let crc = 0xffffffff;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    for (let i = 0; i < value.length; i++) {
      crc = CRC_TABLE[(crc ^ value[i]) & 0xff] ^ (crc >>> 8);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export async function buildZip(entries: ZipEntry[]): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: BlobPart[] = [];
  let offset = 0;
  const now = dosTime(new Date());

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const size = entry.data.size;
    const crc = await crc32Blob(entry.data);
    const local = new Blob([
      blobPart(u32(0x04034b50)),
      blobPart(u16(20)),
      blobPart(u16(0)),
      blobPart(u16(0)),
      blobPart(u16(now.time)),
      blobPart(u16(now.date)),
      blobPart(u32(crc)),
      blobPart(u32(size)),
      blobPart(u32(size)),
      blobPart(u16(nameBytes.length)),
      blobPart(u16(0)),
      blobPart(nameBytes),
      entry.data,
    ]);
    parts.push(local);
    central.push(new Blob([
      blobPart(u32(0x02014b50)),
      blobPart(u16(20)),
      blobPart(u16(20)),
      blobPart(u16(0)),
      blobPart(u16(0)),
      blobPart(u16(now.time)),
      blobPart(u16(now.date)),
      blobPart(u32(crc)),
      blobPart(u32(size)),
      blobPart(u32(size)),
      blobPart(u16(nameBytes.length)),
      blobPart(u16(0)),
      blobPart(u16(0)),
      blobPart(u16(0)),
      blobPart(u16(0)),
      blobPart(u32(0)),
      blobPart(u32(offset)),
      blobPart(nameBytes),
    ]));
    offset += 30 + nameBytes.length + size;
  }

  const centralBlob = new Blob(central);
  const eocd = new Blob([
    blobPart(u32(0x06054b50)),
    blobPart(u16(0)),
    blobPart(u16(0)),
    blobPart(u16(entries.length)),
    blobPart(u16(entries.length)),
    blobPart(u32(centralBlob.size)),
    blobPart(u32(offset)),
    blobPart(u16(0)),
  ]);
  return new Blob([...parts, centralBlob, eocd], { type: 'application/zip' });
}

export async function downloadBlob(blob: Blob, filename: string): Promise<void> {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

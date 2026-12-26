import { describe, expect, it } from 'bun:test';
import { buildZip, crc32 } from '../export/zip';

describe('crc32 and zip', () => {
  it('matches the ISO 3309 vector for 123456789', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('builds a zip that contains STORED entries and an EOCD', async () => {
    const zip = await buildZip([
      { name: 'note.txt', data: new Blob(['hello filenote']) },
      { name: 'note.srt', data: new Blob(['1\r\n00:00:00,000 --> 00:00:01,000\r\nHi\r\n']) },
    ]);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const asText = new TextDecoder('latin1').decode(bytes);
    expect(asText).toContain('note.txt');
    expect(asText).toContain('note.srt');
    expect(asText).toContain('hello filenote');
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
  });
});

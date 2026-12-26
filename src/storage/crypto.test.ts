import { describe, expect, it } from 'bun:test';
import { decryptChunk, encryptChunk } from './crypto';

describe('session encryption', () => {
  it('round-trips a chunk', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const packed = await encryptChunk(key, new TextEncoder().encode('filenote').buffer);
    const plain = await decryptChunk(key, packed);
    expect(new TextDecoder().decode(plain)).toBe('filenote');
  });
});

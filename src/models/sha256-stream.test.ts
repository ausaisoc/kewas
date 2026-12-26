import { describe, expect, it } from 'bun:test';
import { hashingTransform, Sha256 } from './sha256-stream';

async function subtleHex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
}

function randomBytes(length: number, next: () => number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = next() & 0xff;
  return out;
}

function streamOf(data: Uint8Array, sizes: number[]): ReadableStream<Uint8Array> {
  let offset = 0;
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= data.length) {
        controller.close();
        return;
      }
      const size = Math.max(1, sizes[i++ % sizes.length]);
      controller.enqueue(data.subarray(offset, offset + size));
      offset += size;
    },
  });
}

describe('incremental SHA-256', () => {
  it('matches known vectors', () => {
    expect(new Sha256().digestHex()).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(new Sha256().update(new TextEncoder().encode('abc')).digestHex())
      .toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('matches crypto.subtle across padding boundaries', async () => {
    const next = seeded(7);
    for (const length of [1, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000]) {
      const data = randomBytes(length, next);
      expect(new Sha256().update(data).digestHex()).toBe(await subtleHex(data));
    }
  });

  it('matches crypto.subtle on random buffers split into random chunks', async () => {
    const next = seeded(42);
    for (let round = 0; round < 12; round++) {
      const data = randomBytes(1 + (next() % 300_000), next);
      const hasher = new Sha256();
      for (let offset = 0; offset < data.length;) {
        const size = 1 + (next() % 70_000);
        hasher.update(data.subarray(offset, offset + size));
        offset += size;
      }
      expect(hasher.length).toBe(data.length);
      expect(hasher.digestHex()).toBe(await subtleHex(data));
    }
  });

  it('hashes a stream piped through the transform without changing the bytes', async () => {
    const data = randomBytes(200_003, seeded(3));
    const hasher = new Sha256();
    let seen = 0;
    const passed = streamOf(data, [1, 63, 4096, 65_537]).pipeThrough(hashingTransform(hasher, (n) => { seen = n; }));
    const copy = new Uint8Array(await new Response(passed).arrayBuffer());
    expect(copy).toEqual(data);
    expect(seen).toBe(data.length);
    expect(hasher.digestHex()).toBe(await subtleHex(data));
  });

  it('refuses updates after the digest is read', () => {
    const hasher = new Sha256();
    hasher.digestHex();
    expect(() => hasher.update(new Uint8Array(1))).toThrow(/finalized/);
  });
});

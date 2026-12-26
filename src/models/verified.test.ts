import { afterEach, describe, expect, it } from 'bun:test';
import { forgetVerified, isVerified, markVerified, MODEL_VERIFIED_KEY, parseVerified, readVerified } from './verified';

const SHA = 'a'.repeat(64);

function installStorage(): Map<string, unknown> {
  const map = new Map<string, unknown>();
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      local: {
        get: async (key: string) => (map.has(key) ? { [key]: map.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) map.set(key, value);
        },
      },
    },
  };
  return map;
}

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe('verified model marker', () => {
  it('drops malformed rows and bad hashes', () => {
    expect(parseVerified(null)).toEqual({});
    expect(parseVerified([1, 2])).toEqual({});
    expect(parseVerified({
      ok: { sha256: SHA, bytes: 10, verifiedAt: 1 },
      short: { sha256: 'abc', bytes: 1 },
      upper: { sha256: SHA.toUpperCase() },
      junk: 'x',
    })).toEqual({ ok: { sha256: SHA, bytes: 10, verifiedAt: 1 } });
  });

  it('round-trips through chrome.storage.local and matches case-insensitively', async () => {
    const map = installStorage();
    await markVerified('encoder.onnx', SHA.toUpperCase(), 650);
    const stored = await readVerified();
    expect(isVerified(stored, 'encoder.onnx', SHA.toUpperCase())).toBe(true);
    expect(isVerified(stored, 'encoder.onnx', 'b'.repeat(64))).toBe(false);
    expect(isVerified(stored, 'decoder.onnx', SHA)).toBe(false);
    expect(map.get(MODEL_VERIFIED_KEY)).toMatchObject({ 'encoder.onnx': { bytes: 650 } });
  });

  it('forgets one file or all files', async () => {
    installStorage();
    await markVerified('a.onnx', SHA, 1);
    await markVerified('b.onnx', SHA, 2);
    await forgetVerified('a.onnx');
    expect(Object.keys(await readVerified())).toEqual(['b.onnx']);
    await forgetVerified();
    expect(await readVerified()).toEqual({});
  });

  it('is a no-op outside the extension', async () => {
    await markVerified('a.onnx', SHA, 1);
    expect(await readVerified()).toEqual({});
  });
});

import { stubGlobal, resetGlobals } from '../test/globals';
import { afterEach, expect, it, vi } from 'bun:test';
import { prepareSpeech, installed } from './browser';

const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const part = { sha256, bytes: 3, path: 'models/' + sha256 + '.bin' };
const file = { ...part, path: 'models/speech.onnx', parts: [part], size: 3 };

afterEach(() => { resetGlobals(); vi.restoreAllMocks(); });

it('fails before fetching a model part from an unexpected URL', async () => {
  const fetcher = vi.fn();
  stubGlobal('fetch', fetcher);
  for (const path of ['models/part.bin','/models/' + sha256 + '.bin', 'file:///models/part.bin', 'models/../part']) {
    await expect(prepareSpeech([{...file, parts:[{...part, path}]}], vi.fn())).rejects.toThrow(/Unexpected/);
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it('rejects a truncated or substituted response', async () => {
  stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('ab')).mockResolvedValueOnce(new Response('abd')));
  await expect(prepareSpeech([file], vi.fn())).rejects.toThrow(/Incomplete/);
  await expect(prepareSpeech([file], vi.fn())).rejects.toThrow(/checksum/);
});

it('rechecks the cache, repairs one damaged part and releases its URL', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('abc'));
  stubGlobal('fetch', fetcher);
  const cache = { keys: async () => [], match: async () => new Response('bad'), delete: vi.fn().mockResolvedValue(true), put: vi.fn().mockResolvedValue(undefined) };
  stubGlobal('caches', { open: async () => cache });
  expect(await installed([file])).toBe(false);
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const progress = vi.fn();
  const speech = await prepareSpeech([file], progress);
  expect(progress).toHaveBeenCalledWith(3,3);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(cache.delete).toHaveBeenCalledOnce();
  expect(cache.put).toHaveBeenCalledOnce();
  speech.dispose();
  expect(revoke).toHaveBeenCalledWith(speech.paths[0]);
});

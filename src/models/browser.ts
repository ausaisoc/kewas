import { absolutePublicUrl } from '../origin';
import type { ModelManifest } from '../types';

const CACHE = 'kewas-verified-speech-v1';
const MAX_PART = 32 * 1024 * 1024;
type Piece = { path: string; sha256: string; bytes: number };
type PartFile = ModelManifest['files'][string] & { parts?: Piece[] };

function local(part: Piece) {
  if (part.path !== 'models/' + part.sha256 + '.bin' || !/^[a-f0-9]{64}$/.test(part.sha256)
    || !Number.isSafeInteger(part.bytes) || part.bytes < 1 || part.bytes > MAX_PART) {
    throw new Error('Unexpected speech file. Reload this page.');
  }
  return absolutePublicUrl(part.path);
}

async function checked(response: Response, part: Piece) {
  if (!response.ok || response.redirected) throw new Error('Speech file unavailable. Check your connection and try again.');
  const data = await response.blob();
  if (data.size !== part.bytes) throw new Error('Incomplete speech file. Choose Resume to retry.');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await data.arrayBuffer()));
  if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== part.sha256) {
    throw new Error('Speech file did not match its checksum. Choose Resume to retry.');
  }
  return data;
}

async function read(cache: Cache | undefined, part: Piece) {
  const url = local(part);
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) {
    try { return await checked(hit, part); }
    catch { await cache?.delete(url).catch(() => false); }
  }
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', cache: 'no-store', mode: 'same-origin' });
  const blob = await checked(response, part);
  // Full disks and private browsing can make persistent caching unavailable.
  await cache?.put(url, new Response(blob)).catch(() => undefined);
  return blob;
}

/** A model has already been installed only if every part is available locally. */
export async function installed(files: PartFile[]) {
  if (files.some(f => !f?.parts?.length) || !globalThis.caches) return false;
  try {
    const cache = await caches.open(CACHE);
    const available = new Set((await cache.keys()).map(r => r.url));
    return files.every(f => f.parts?.every(p => available.has(local(p))));
  } catch { return false; }
}

export async function prepareSpeech(files: PartFile[], onProgress: (received: number, total: number) => void) {
  const paths: string[] = [];
  function dispose() { paths.forEach(path => { if (path.startsWith('blob:')) URL.revokeObjectURL(path); }); }
  const cache = await globalThis.caches?.open(CACHE).catch(() => undefined);
  const total = files.reduce((n, file) => n + (file.parts ?? []).reduce((s, p) => s + p.bytes, 0), 0);
  if (total > 700_000_000) throw new Error('Unexpected speech download size.');
  let received = 0;
  try {
    for (const file of files) {
      if (!file.parts?.length) {
        if (!import.meta.env.DEV || !/^models\/[\w.-]+$/.test(file.path)) throw new Error('Speech files are missing. Reload this page.');
        paths.push(file.path);
        continue;
      }
      const pieces: Blob[] = [];
      // Bound peak memory while overlapping downloads, hashing and disk IO.
      for (let i = 0; i < file.parts.length; i += 3) {
        const batch = await Promise.all(file.parts.slice(i, i + 3).map(part => read(cache, part)));
        for (const piece of batch) {
          pieces.push(piece);
          onProgress(received += piece.size, total);
        }
      }
      paths.push(URL.createObjectURL(new Blob(pieces, { type: 'application/octet-stream' })));
    }
    return { paths, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

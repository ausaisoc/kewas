import { hashingTransform, Sha256 } from './sha256-stream';
import { forgetVerified, isVerified, markVerified, readVerified } from './verified';

const MODEL_CACHE = 'kewas-models-v1';

export interface ModelFileRef {
  path: string;
  sha256: string;
}

export interface DownloadProgress {
  filename: string;
  received: number;
  total: number;
}

function cacheKey(filename: string): string {
  return `https://kewas.local/models/${filename}`;
}

function basename(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

/**
 * Uses `Response.blob()` so Chrome can keep the large encoder on disk. The file is hashed (streamed)
 * only when no verified marker matches, e.g. caches written by older builds.
 */
async function blobUrlFromCache(filename: string, expectedSha: string): Promise<string | null> {
  const key = cacheKey(filename);
  const expected = expectedSha.toLowerCase();
  const cache = await caches.open(MODEL_CACHE);
  let hit = await cache.match(key);
  if (!hit?.ok) return null;
  const trusted = isVerified(await readVerified(), filename, expected)
    && (hit.headers.get('X-Kewas-Sha256') ?? '').toLowerCase() === expected;
  if (!trusted) {
    if (!hit.body) return null;
    const hasher = new Sha256();
    await hit.body.pipeThrough(hashingTransform(hasher)).pipeTo(new WritableStream());
    if (hasher.digestHex() !== expected) {
      await cache.delete(key);
      await forgetVerified(filename);
      return null;
    }
    await markVerified(filename, expected, hasher.length);
    hit = await cache.match(key);
    if (!hit?.ok) return null;
  }
  return URL.createObjectURL(await hit.blob());
}

export async function ensureModelCached(
  file: ModelFileRef,
  onProgress?: (progress: DownloadProgress) => void,
): Promise<string> {
  if (!file.sha256) {
    throw new Error(`Refusing to fetch unpinned model file ${file.path}.`);
  }
  const filename = basename(file.path);
  const cached = await blobUrlFromCache(filename, file.sha256);
  if (cached) return cached;

  const chromeApi = (globalThis as {
    chrome?: {
      runtime?: {
        sendMessage: (message: unknown) => Promise<unknown>;
        connect: (info: { name: string }) => {
          postMessage: (message: unknown) => void;
          onMessage: { addListener: (fn: (msg: { type?: string; filename?: string; received?: number; total?: number }) => void) => void };
          onDisconnect: { addListener: (fn: () => void) => void };
          disconnect: () => void;
        };
      };
    };
  }).chrome;
  if (!chromeApi?.runtime?.sendMessage) {
    throw new Error('Model download is only available in the Kewas Chrome extension.');
  }

  const port = chromeApi.runtime.connect({ name: 'kewas-model-download' });
  const progress = (msg: { type?: string; filename?: string; received?: number; total?: number }) => {
    if (msg.type === 'progress' && msg.filename === filename) {
      onProgress?.({ filename, received: Number(msg.received) || 0, total: Number(msg.total) || 0 });
    }
  };
  port.onMessage.addListener(progress);

  try {
    const result = await chromeApi.runtime.sendMessage({
      type: 'kewas.downloadModel',
      filename,
      sha256: file.sha256,
    });
    const payload = result as { ok?: boolean; error?: string };
    if (!payload?.ok) {
      throw new Error(payload?.error || `Failed to download ${filename}`);
    }
  } finally {
    port.disconnect();
  }

  const ready = await blobUrlFromCache(filename, file.sha256);
  if (!ready) throw new Error(`Downloaded ${filename} but it is not in the local model cache.`);
  return ready;
}

export async function clearModelCache(): Promise<void> {
  await caches.delete(MODEL_CACHE);
  await forgetVerified();
}

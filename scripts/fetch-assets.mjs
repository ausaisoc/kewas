/** Setup only. The reviewed model manifest is an input, never a download receipt. */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('../public/', import.meta.url));
const thisFile = fileURLToPath(import.meta.url);
const wanted = { encoder_int8: 652184014, decoder_int8: 8998286, tokenizer: 10409 };

export function speechFiles(manifest) {
  const { files, repo, revision } = manifest;
  if (repo !== 'ysdede/parakeet-tdt-0.6b-v2-onnx' || !/^[a-f0-9]{40}$/.test(revision)) {
    throw new Error('Use a reviewed speech model revision.');
  }
  const tiny = [['tiny', 'en-ru-uk.tzf.gz', 33400935], ['vad', 'silero_vad.onnx.gz', 1936861]].map(([key, name, bytes]) => {
    const pin = files[key];
    if (pin?.path !== 'models/' + name || !/^[a-f0-9]{64}$/.test(pin.sha256)) throw new Error('Missing TinyASR pin');
    return {...pin, bytes, url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/39021c5372df3d311c9968583c60331e03ab097b/models/' + name};
  });
  return Object.entries(wanted).map(([key, bytes]) => {
    const item = files[key];
    if (!/^models\/[a-z0-9_.-]+\.(onnx|txt)$/i.test(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256)) {
      throw new Error('Missing pinned speech file for ' + key);
    }
    const name = path.basename(item.path);
    return { ...item, bytes, url: 'https://huggingface.co/' + repo + '/resolve/' + revision + '/' + name };
  }).concat(tiny);
}

// Only the optional extension needs this legacy runtime.
const extensionFiles = [
  ['ffmpeg-core.js', 111804, '67a48f11645f85439f3fde4f2119042c16b374b910206b7a7a24f342e28dcae3'],
  ['ffmpeg-core.wasm', 32232419, '9f57947a5bd530d8f00c5b3f2cb2a3492faa7e5d823315342d6a8656d0a6b7b7'],
].map(([name, bytes, sha256]) => ({
  path: 'ffmpeg/' + name, sha256, bytes, url: 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/' + name,
}));

async function present(file, pin) {
  const info = await lstat(file).catch(err => {
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  if (!info) return false;
  if (!info.isFile() || info.size !== pin.bytes) throw new Error('Unexpected file or size for ' + pin.path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== pin.sha256) throw new Error('Checksum mismatch for ' + pin.path);
  return true;
}

export async function obtain(root, pin, request = fetch) {
  const dest = path.join(root, pin.path);
  const dir = path.dirname(dest);
  if (!/^([a-z]+)\/[a-z0-9_.-]+$/i.test(pin.path) || path.dirname(dir) !== root) {
    throw new Error('Unexpected asset name');
  }
  await mkdir(dir, { recursive: true });
  if (!(await lstat(dir)).isDirectory()) throw new Error('Expected a local asset directory');
  if (await present(dest, pin)) return;
  if (!request) throw new Error('Missing ' + pin.path + '. Run npm run fetch-assets first.');
  const staging = await mkdtemp(path.join(dir, '.fetch-'));
  const pending = path.join(staging, 'asset');
  try {
    const response = await request(pin.url, { signal: AbortSignal.timeout(900000), credentials: 'omit' });
    if (response.status !== 200 || !response.body || !response.url.startsWith('https://')) {
      throw new Error('Download failed for ' + pin.path);
    }
    let size = 0;
    const limit = new Transform({ transform(chunk, _encoding, next) {
      size += chunk.length;
      if (size > pin.bytes) return next(new Error('Asset exceeds expected size'));
      next(null, chunk);
    }});
    await pipeline(response.body, limit, createWriteStream(pending, { flags: 'wx', mode: 0o600 }));
    await present(pending, pin);
    // Exclusive install. A parallel job cannot replace a reviewed file.
    await link(pending, dest);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  const flags = new Set(process.argv.slice(2));
  for (const arg of flags) if (arg !== '--check' && arg !== '--extension') throw new Error('Unknown setup option');
  const pins = flags.has('--extension') ? extensionFiles :
    speechFiles(JSON.parse(await readFile(path.join(site, 'models/manifest.json'), 'utf8')));
  for (const pin of pins) {
    await obtain(path.resolve(site), pin, flags.has('--check') ? null : fetch);
    console.log('Verified', pin.path);
  }
}

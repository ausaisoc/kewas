import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function copyOrt() {
  const src = path.join(root, 'node_modules/onnxruntime-web/dist');
  const dests = [path.join(root, 'public/ort'), path.join(root, 'src/generated/ort')];
  if (!existsSync(src)) {
    throw new Error('Install the locked dependencies before building.');
  }
  for (const dest of dests) {
    mkdirSync(dest, { recursive: true });
    for (const name of readdirSync(src)) {
      if (!/^ort-wasm.*\.(wasm|mjs)$/.test(name)) continue;
      copyFileSync(path.join(src, name), path.join(dest, name));
    }
  }
  const audio = path.join(root, 'public/audio');
  mkdirSync(audio, { recursive: true });
  copyFileSync(path.join(root, 'node_modules/@mediabunny/mp3-encoder/dist/bundles/mediabunny-mp3-encoder.worker.js'),
    path.join(audio, 'mp3-worker.js'));
  const ffmpegSrc = path.join(root, 'public/ffmpeg');
  const ffmpegDest = path.join(root, 'src/generated/ffmpeg');
  mkdirSync(ffmpegDest, { recursive: true });
  if (existsSync(ffmpegSrc)) {
    for (const name of readdirSync(ffmpegSrc)) {
      if (!/^ffmpeg-core\.(js|wasm)$/.test(name)) continue;
      copyFileSync(path.join(ffmpegSrc, name), path.join(ffmpegDest, name));
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  copyOrt();
  console.log('Copied speech and audio runtime files.');
}

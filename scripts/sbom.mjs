import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const cargoLock = readFileSync(path.join(root, 'rust/Cargo.lock'), 'utf8');


function list(map = {}) {
  return Object.entries(map).map(([name, version]) => `- \`${name}\` ${version}`).join('\n') || '- none';
}

const crates = (lock) => [...lock.matchAll(/^name = "([^"]+)"\nversion = "([^"]+)"/gm)].map(
  (m) => `- \`${m[1]}\` ${m[2]}`,
);

const body = `# Kewas SBOM

Generated inventory of first-party and vendored components. This is not a compliance certification.

## Application

- kewas ${pkg.version} (GPL-3.0-or-later, original Kewas components MIT)
- kewas-core 0.1.0 (MIT)

## npm production

${list(pkg.dependencies)}

## npm development

${list(pkg.devDependencies)}

## WebAssembly core

${crates(cargoLock).join('\n')}

## TinyASR

- dkaraush/tinyasr 39021c5372df3d311c9968583c60331e03ab097b (GPL-3.0-or-later)
- English INT4 weights and Silero VAD (MIT)

## Pinned runtime assets (setup-time)

- NVIDIA Parakeet TDT 0.6B v2 ONNX weights (CC-BY-4.0)
- ONNX Runtime Web WASM kernels copied from \`onnxruntime-web@${pkg.dependencies['onnxruntime-web']}\`
- Browser MP3 worker and LAME from the locked encoder package
- Optional extension only, FFmpeg WASM via \`npm run fetch-assets -- --extension\`

Regenerate with \`node scripts/sbom.mjs\`.
`;

writeFileSync(path.join(root, 'SBOM.md'), body);
console.log('Wrote SBOM.md');

# Kewas SBOM

Generated inventory of first-party and vendored components. This is not a compliance certification.

## Application

- kewas 0.1.0 (GPL-3.0-or-later, original Kewas components MIT)
- kewas-core 0.1.0 (MIT)

## npm production

- `@huggingface/transformers` 4.3.2
- `@mediabunny/mp3-encoder` 1.66.8
- `mediabunny` 1.66.8
- `onnxruntime-web` 1.24.1
- `parakeet.js` 1.4.4

## npm development

- `@types/chrome` ^0.3.0
- `@types/node` ^22.13.10
- `typescript` ^5.9.2
- `esbuild` 0.25.12
- `@types/bun` ^1.3.0

## WebAssembly core

- `bumpalo` 3.20.3
- `cfg-if` 1.0.4
- `kewas-core` 0.1.0
- `once_cell` 1.21.4
- `proc-macro2` 1.0.107
- `quote` 1.0.47
- `rustversion` 1.0.23
- `syn` 3.0.5
- `unicode-ident` 1.0.24
- `wasm-bindgen` 0.2.128
- `wasm-bindgen-macro` 0.2.128
- `wasm-bindgen-macro-support` 0.2.128
- `wasm-bindgen-shared` 0.2.128

## TinyASR

- dkaraush/tinyasr 39021c5372df3d311c9968583c60331e03ab097b (GPL-3.0-or-later)
- English INT4 weights and Silero VAD (MIT)

## Pinned runtime assets (setup-time)

- NVIDIA Parakeet TDT 0.6B v2 ONNX weights (CC-BY-4.0)
- ONNX Runtime Web WASM kernels copied from `onnxruntime-web@1.24.1`
- Browser MP3 worker and LAME from the locked encoder package
- Optional extension only, FFmpeg WASM via `npm run fetch-assets -- --extension`

Regenerate with `node scripts/sbom.mjs`.

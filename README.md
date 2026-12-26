# Kewas

[Open Kewas](https://aisoc.au/kewas/) to record a note or transcribe an English audio file locally. Listen back, correct the transcript and export a ZIP containing the recording, text and timed captions. Check important words and names against the recording. Editing the text leaves the original caption timings in place.

## Meeting notes

Open **Meeting notes · Transformers.js** to load the optional local models. Enter the title, location and attendees before recording or importing audio. Review name matches before applying them. The model uses these details as spelling hints. It cannot identify voices.

Credit goes to [Praveen](https://github.com/praveenVnktsh) for [Minutes](https://github.com/praveenVnktsh/minutes), [live notes](https://huggingface.co/praveenvnktsh00/minutes-notes-gemma4-e2b) and [wrap-ups](https://huggingface.co/praveenvnktsh00/minutes-tidy-gemma4-e2b). The optional 3.7 GB INT4 pack shares the Gemma 4 E2B base. See [model build instructions and limits](minutes/README.md) to include it in a self-hosted build.

## Speech recognition

The default engine is [TinyASR by dkaraush](https://github.com/dkaraush/tinyasr). Try the [original demo](https://dkaraush.github.io/tinyasr/web/). Kewas uses the English setting of the INT4 en-ru-uk model and Silero voice activity detection. The two compressed files total about 35 MB. The optional [NVIDIA Parakeet TDT 0.6B v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) uses the [ysdede ONNX conversion](https://huggingface.co/ysdede/parakeet-tdt-0.6b-v2-onnx) and downloads about 661 MB. Runtime files are additional.

Select the engine before starting a recording or opening a file. Your choice is saved in that browser. The web app obtains assets from its own origin. Model parts are checked and cached locally. The browser stores your notes and can write exported files to a folder you choose. See [Privacy](public/PRIVACY.md).

Kewas passes 16 kHz mono audio from its Rust ring buffer straight to TinyASR. Parakeet uses the Rust mel feature path and ONNX Runtime Web with WebGPU where supported or WebAssembly on CPU. The TinyASR worker uses greedy decoding, up to four threads and relaxed SIMD when available. Browsers without shared memory use the single-thread SIMD build. The UI, storage and worker coordination use web APIs.

## Build the browser app

Use Node 22 or later for the local build, Bun 1.4.5 for tests, Python 3.11 or later for packaging, Rust stable, Rust nightly with rust-src, wasm-bindgen 0.2.128 and a recent browser. The threaded build needs a nightly toolchain. The December build used nightly-2026-12-26. The setup step fetches both sets of model files and checks their hashes. Reserve several GB for the toolchains, weights and build output.

```sh
rustup target add wasm32-unknown-unknown
rustup toolchain install nightly --profile minimal --component rust-src --target wasm32-unknown-unknown
cargo install --locked --version 0.2.128 wasm-bindgen-cli
npm ci --ignore-scripts
npm run fetch-assets
npm run build:tiny
npm run build
npm run typecheck
npm run test:all
npm run dev
```

Open http://127.0.0.1:5174/kewas/ for development. The Rust preview server binds to loopback and serves only the compiled dist directory. Run `npm run preview` to reopen it without rebuilding. The build uses esbuild locally to bundle modules and workers. The web host runs Rust and requires no JavaScript tooling. The production web package uses verified chunks and an offline cache. Serve it over HTTPS at /kewas/ with the isolation headers in public/_headers. The server needs only GET and HEAD. Do not serve the development directory.

To package a production build, set KEWAS_ARTIFACTS to a local directory containing the original lame-3.100.tar.gz source archive, ort-LICENSE and ort-ThirdPartyNotices.txt from ONNX Runtime 1.24.1. Run `python3 -ISB scripts/release.py` with Python 3.11 or newer. The current symlink in that directory points to the packaged site. Only expose the public app files. Keep release.json private.

## Source and licences

The browser distribution uses [GPLv3 or later](COPYING). Original Kewas components retain their [MIT licence](LICENSE). The Rust sources in vendor/tinyasr and the worker adaptations are based on [dkaraush/tinyasr revision 39021c5](https://github.com/dkaraush/tinyasr/tree/39021c5372df3d311c9968583c60331e03ab097b). The Kewas integration dated 27 December 2026 adapts the upstream demo for local asset verification, model switching, dedicated module workers and bounded audio windows. Model data is fetched from the pinned upstream revisions in scripts/fetch-assets.mjs. See [third-party notices](public/THIRD_PARTY_NOTICES.md) and [inventory](SBOM.md).

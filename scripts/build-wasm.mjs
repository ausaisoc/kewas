import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, readdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crate = path.join(root, 'rust');

function run(command, args, extraEnv = {}) {
  const result = spawnSync(command, args, {
    cwd: crate,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed`);
  }
}

const tools = spawnSync('wasm-bindgen', ['--version'], { encoding: 'utf8' });
if (tools.status !== 0 || tools.stdout.trim() !== 'wasm-bindgen 0.2.128') {
  throw new Error('Install wasm-bindgen-cli 0.2.128 and place its bin directory on PATH.');
}

function bindgen(inputWasm, outDir) {
  mkdirSync(outDir, { recursive: true });
  run('wasm-bindgen', [inputWasm, '--target', 'web', '--out-dir', outDir, '--out-name', 'kewas_core']);
}

function buildVariant(outDir, simd) {
  const env = simd ? { RUSTFLAGS: '-C target-feature=+simd128' } : {};
  run('cargo', ['build', '--locked', '--release', '--target', 'wasm32-unknown-unknown', '--features', 'wasm'], env);
  const wasm = path.join(crate, 'target/wasm32-unknown-unknown/release/kewas_core.wasm');
  if (!existsSync(wasm)) {
    throw new Error(`Missing ${wasm}`);
  }
  bindgen(wasm, outDir);
}

const generated = [
  path.join(root, 'src/generated/wasm/core'),
  path.join(root, 'public/wasm/core'),
];
const generatedSimd = [
  path.join(root, 'src/generated/wasm/core-simd'),
  path.join(root, 'public/wasm/core-simd'),
];

function copyDir(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const file of readdirSync(src)) {
    copyFileSync(path.join(src, file), path.join(dest, file));
  }
}

buildVariant(generated[0], false);
copyDir(generated[0], generated[1]);
try {
  buildVariant(generatedSimd[0], true);
  copyDir(generatedSimd[0], generatedSimd[1]);
} catch (error) {
  console.warn('SIMD wasm build skipped:', error instanceof Error ? error.message : error);
  copyDir(generated[0], generatedSimd[0]);
  copyDir(generated[0], generatedSimd[1]);
}

console.log('Kewas WASM core built.');

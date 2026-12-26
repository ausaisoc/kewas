/**
 * Same-origin Parakeet / ONNX Runtime worker.
 * Model files, ORT WASM, and JS are loaded only from this origin.
 */
import { ParakeetModel } from 'parakeet.js/parakeet';
import { absolutePublicUrl } from '../origin';

let model: {
  transcribe: (audio: Float32Array | null, sampleRate: number, opts: Record<string, unknown>) => Promise<{
    utterance_text?: string;
    text?: string;
    words?: Array<{ text: string; start_time: number; end_time: number; confidence?: number }>;
    metrics?: unknown;
  }>;
} | null = null;

function ortWasmPaths(): { mjs: string; wasm: string } {
  return {
    mjs: new URL('../generated/ort/ort-wasm-simd-threaded.jsep.mjs', import.meta.url).href,
    wasm: new URL('../generated/ort/ort-wasm-simd-threaded.jsep.wasm', import.meta.url).href,
  };
}

async function configureOrt(cpuThreads: number): Promise<void> {
  const ort = await import('onnxruntime-web');
  const env = ort.env ?? (ort as unknown as { default?: { env?: typeof ort.env } }).default?.env;
  if (!env?.wasm) return;
  env.wasm.wasmPaths = ortWasmPaths();
  env.wasm.numThreads = cpuThreads;
  env.wasm.proxy = false;
  env.wasm.simd = true;
}

self.onmessage = async (event: MessageEvent) => {
  const { type, id, payload } = event.data as { type: string; id: string; payload: Record<string, unknown> };
  try {
    switch (type) {
      case 'LOAD': {
        const cpuThreads = Number(payload.cpuThreads) || 1;
        await configureOrt(cpuThreads);
        const backend = String(payload.backend);
        const encoder = absolutePublicUrl(String(payload.encoderPath));
        const decoder = absolutePublicUrl(String(payload.decoderPath));
        const tokenizer = absolutePublicUrl(String(payload.tokenizerPath));
        const backendMode = backend === 'wasm' ? 'wasm' : 'webgpu-hybrid';
        model = await ParakeetModel.fromUrls({
          encoderUrl: encoder,
          decoderUrl: decoder,
          tokenizerUrl: tokenizer,
          filenames: {
            encoder: encoder.split('/').pop() || 'encoder.onnx',
            decoder: decoder.split('/').pop() || 'decoder.onnx',
          },
          preprocessorBackend: 'js',
          backend: backendMode,
          cpuThreads,
          wasmPaths: ortWasmPaths() as unknown as string,
          verbose: false,
        });
        postMessage({ type: 'LOAD_DONE', id, payload: { backend: backendMode } });
        break;
      }
      case 'TRANSCRIBE': {
        if (!model) throw new Error('Model is not loaded');
        const features = payload.features as Float32Array;
        const result = await model.transcribe(null, 16000, {
          precomputedFeatures: {
            features,
            T: payload.T,
            melBins: payload.melBins,
          },
          frameStride: payload.frameStride ?? 1,
          returnTimestamps: true,
          enableProfiling: false,
          timeOffset: payload.timeOffset || 0,
          ...(payload.incrementalCache
            ? {
                incremental: payload.incrementalCache,
              }
            : {}),
        });
        const words = (result.words ?? []).map((w) => ({
          text: w.text,
          start_time: w.start_time,
          end_time: w.end_time,
          confidence: w.confidence ?? 1,
        }));
        postMessage({
          type: 'TRANSCRIBE_DONE',
          id,
          payload: {
            text: result.utterance_text || result.text || '',
            words,
          },
        });
        break;
      }
      default:
        throw new Error(`Unknown ASR message ${type}`);
    }
  } catch (error) {
    postMessage({ type: 'ERROR', id, payload: error instanceof Error ? error.message : String(error) });
  }
};

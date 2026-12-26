/**
 * Kewas process worker — hosts the Rust/WASM audio pipeline.
 * Glue JS is imported from src/generated (Vite cannot import `/public` files).
 */
import type { MergerDelta, MergerSnapshot, SentenceCue } from '../types';

type Engine = {
  push_file(samples: Float32Array): void;
  use_raw_audio(): void;
  reset(): void;
  push_pcm(samples: Float32Array): { is_speech: boolean; energy: number; snr: number; free(): void };
  silence_tail_sec(): number;
  take_window(requireSpeech: boolean): {
    start_frame: number;
    end_frame: number;
    duration_seconds: number;
    is_initial: boolean;
    t: number;
    mel_bins: number;
    time_offset: number;
    features: Float32Array;
    free(): void;
  } | undefined;
  ingest_asr(texts: string, starts: Float32Array, ends: Float32Array, confidences: Float32Array): WasmMerger;
  flush_timeout(): WasmMerger | undefined;
  force_finalize(): WasmMerger;
  advise(
    liveActive: boolean,
    liveQueue: number,
    fileQueue: number,
    lastLiveLatency: number,
    targetInterval: number,
    hwThreads: number,
    isolated: boolean,
    lowEnd: boolean,
  ): number;
  srt(): string;
  free(): void;
};

interface WasmMerger {
  mature_text: string;
  immature_text: string;
  full_text: string;
  mature_cursor_time: number;
  total_sentences: number;
  srt: string;
  mature_json: string;
  free(): void;
}

const engines = new Map<string, Engine>();
let wasmReady: Promise<{ SessionEngine: new () => Engine }> | null = null;

async function loadWasm(simd: boolean) {
  const load = async (variant: 'core' | 'core-simd') => {
    const mod = variant === 'core-simd'
      ? await import('../generated/wasm/core-simd/kewas_core.js')
      : await import('../generated/wasm/core/kewas_core.js');
    const wasmUrl = variant === 'core-simd'
      ? new URL('../generated/wasm/core-simd/kewas_core_bg.wasm', import.meta.url)
      : new URL('../generated/wasm/core/kewas_core_bg.wasm', import.meta.url);
    if (typeof mod.default === 'function') {
      await mod.default({ module_or_path: wasmUrl });
    }
    return { SessionEngine: mod.SessionEngine as unknown as new () => Engine };
  };
  if (simd) {
    try {
      return await load('core-simd');
    } catch {
      return load('core');
    }
  }
  return load('core');
}

async function wasmModule(simd: boolean): Promise<{ SessionEngine: new () => Engine }> {
  wasmReady ??= loadWasm(simd).catch(async (error) => {
    if (simd) return loadWasm(false);
    throw error;
  });
  if (!wasmReady) throw new Error('WASM loader missing');
  return wasmReady;
}

function parseSentences(json: string): SentenceCue[] {
  try {
    return JSON.parse(json) as SentenceCue[];
  } catch {
    return [];
  }
}

function deltaFrom(raw: WasmMerger): MergerDelta {
  try {
    return {
      immatureText: raw.immature_text,
      matureCursorTime: raw.mature_cursor_time,
      totalSentences: raw.total_sentences,
      sentences: parseSentences(raw.mature_json),
    };
  } finally {
    raw.free();
  }
}

function snapshotFrom(raw: WasmMerger): MergerSnapshot {
  try {
    const sentences = parseSentences(raw.mature_json);
    return {
      matureText: raw.mature_text,
      immatureText: raw.immature_text,
      fullText: raw.full_text,
      matureCursorTime: raw.mature_cursor_time,
      totalSentences: raw.total_sentences,
      srt: raw.srt,
      sentences,
    };
  } finally {
    raw.free();
  }
}

self.onmessage = async (event: MessageEvent) => {
  const { type, id, payload } = event.data as { type: string; id: string; payload: Record<string, unknown> };
  try {
    switch (type) {
      case 'INIT': {
        const simd = Boolean(payload.simd);
        const mod = await wasmModule(simd);
        const EngineCtor = mod.SessionEngine;
        const engine = new EngineCtor() as Engine;
        if (payload.raw) engine.use_raw_audio();
        engines.get(String(payload.sessionId))?.free?.();
        engines.set(String(payload.sessionId), engine);
        postMessage({ type: 'INIT_DONE', id });
        break;
      }
      case 'PUSH_FILE': {
        must(String(payload.sessionId)).push_file(payload.samples as Float32Array);
        postMessage({ type: 'PUSH_FILE_DONE', id });
        break;
      }
      case 'PUSH_PCM': {
        const engine = must(String(payload.sessionId));
        const samples = payload.samples as Float32Array;
        const vad = engine.push_pcm(samples);
        const result = { is_speech: vad.is_speech, energy: vad.energy, snr: vad.snr };
        vad.free();
        postMessage({ type: 'PUSH_PCM_DONE', id, payload: { ...result, silenceTailSec: engine.silence_tail_sec() } });
        break;
      }
      case 'TAKE_WINDOW': {
        const engine = must(String(payload.sessionId));
        const window = engine.take_window(Boolean(payload.requireSpeech));
        if (!window) {
          postMessage({ type: 'TAKE_WINDOW_DONE', id, payload: null });
          break;
        }
        let out;
        try {
          const raw = window.features;
          out = {
            startFrame: window.start_frame,
            endFrame: window.end_frame,
            durationSeconds: window.duration_seconds,
            isInitial: window.is_initial,
            t: window.t,
            melBins: window.mel_bins,
            timeOffset: window.time_offset,
            features: raw instanceof Float32Array ? raw : new Float32Array(raw),
          };
        } finally {
          window.free();
        }
        postMessage({ type: 'TAKE_WINDOW_DONE', id, payload: out }, [out.features.buffer]);
        break;
      }
      case 'INGEST_ASR': {
        const engine = must(String(payload.sessionId));
        const texts = (payload.texts as string[]).join('\u001f');
        const starts = payload.starts as Float32Array;
        const ends = payload.ends as Float32Array;
        const confidences = payload.confidences as Float32Array;
        const raw = engine.ingest_asr(texts, starts, ends, confidences);
        postMessage({ type: 'INGEST_ASR_DONE', id, payload: deltaFrom(raw) });
        break;
      }
      case 'FLUSH': {
        const engine = must(String(payload.sessionId));
        const raw = engine.flush_timeout();
        postMessage({ type: 'FLUSH_DONE', id, payload: raw ? deltaFrom(raw) : null });
        break;
      }
      case 'FINALIZE': {
        const engine = must(String(payload.sessionId));
        const raw = engine.force_finalize();
        postMessage({ type: 'FINALIZE_DONE', id, payload: snapshotFrom(raw) });
        break;
      }
      case 'ADVISE': {
        const engine = engines.get('__sched__') ?? engines.values().next().value as Engine | undefined;
        const kind = engine
          ? engine.advise(
            Boolean(payload.liveActive),
            Number(payload.liveQueue),
            Number(payload.fileQueue),
            Number(payload.lastLiveLatency),
            Number(payload.targetInterval),
            Number(payload.hwThreads),
            Boolean(payload.isolated),
            Boolean(payload.lowEnd),
          )
          : 0;
        postMessage({ type: 'ADVISE_DONE', id, payload: { kind } });
        break;
      }
      case 'DISPOSE': {
        const sessionId = String(payload.sessionId);
        engines.get(sessionId)?.free?.();
        engines.delete(sessionId);
        postMessage({ type: 'DISPOSE_DONE', id });
        break;
      }
      default:
        throw new Error(`Unknown process message ${type}`);
    }
  } catch (error) {
    postMessage({ type: 'ERROR', id, payload: error instanceof Error ? error.message : String(error) });
  }
};

function must(sessionId: string): Engine {
  const engine = engines.get(sessionId);
  if (!engine) throw new Error(`Process engine missing for ${sessionId}`);
  return engine;
}

export type SessionKind = 'live' | 'file';

export type SessionStatus =
  | 'idle'
  | 'recording'
  | 'decoding'
  | 'transcribing'
  | 'paused'
  | 'finalizing'
  | 'ready'
  | 'error';

export interface SentenceCue {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
}

export interface CapabilityReport {
  secureContext: boolean;
  crossOriginIsolated: boolean;
  webgpu: boolean;
  wasmThreads: boolean;
  simd: boolean;
  opfs: boolean;
  hardwareConcurrency: number;
  deviceMemoryGb: number | null;
  mediaRecorderType: string | null;
  recommendedBackend: 'webgpu-hybrid' | 'wasm-threaded' | 'wasm';
  lowEnd: boolean;
  notes: string[];
}

export interface ModelManifest {
  modelId: string;
  revision: string;
  attribution: string;
  files: Record<string, { path: string; sha256: string }>;
}

export interface MergerSnapshot {
  matureText: string;
  immatureText: string;
  fullText: string;
  matureCursorTime: number;
  totalSentences: number;
  srt: string;
  sentences: SentenceCue[];
}

/** Per-step merger output: only sentences matured since the previous step. */
export interface MergerDelta {
  immatureText: string;
  matureCursorTime: number;
  totalSentences: number;
  sentences: SentenceCue[];
}

export interface SessionRecord {
  id: string;
  kind: SessionKind;
  status: SessionStatus;
  title: string;
  speakers: string[];
  location?: string;
  liveNotes?: string[];
  wrapUp?: string;
  createdAt: number;
  durationSec: number;
  edited?: boolean;
  sourceName: string;
  error: string | null;
  snapshot: MergerSnapshot;
  fileProgress: number;
  recordingMime?: string;
  /** Subfolder inside the user-picked folder, when this note is stored there. */
  folderDir?: string;
}

declare const __KEWAS_VERSION__: string;
declare const __PARAKEET_VERSION__: string;
declare const __ONNXRUNTIME_VERSION__: string;
declare const __KEWAS_EXTENSION__: boolean;

export const KEWAS_VERSION = typeof __KEWAS_VERSION__ === 'string' ? __KEWAS_VERSION__ : '0.1.0';
export const PARAKEET_VERSION = typeof __PARAKEET_VERSION__ === 'string' ? __PARAKEET_VERSION__ : '1.4.4';
export const ONNX_VERSION = typeof __ONNXRUNTIME_VERSION__ === 'string' ? __ONNXRUNTIME_VERSION__ : '1.24.1';
export const IS_EXTENSION = typeof __KEWAS_EXTENSION__ !== 'undefined' && __KEWAS_EXTENSION__;

import type { CapabilityReport } from './types';

const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

export async function detectCapabilities(): Promise<CapabilityReport> {
  const notes: string[] = [];
  const secureContext = typeof window !== 'undefined' && window.isSecureContext;
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  const hw = typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
    ? Math.max(1, Math.floor(navigator.hardwareConcurrency))
    : 4;
  const deviceMemoryGb = typeof navigator !== 'undefined' && 'deviceMemory' in navigator
    ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory) || null
    : null;

  let webgpu = false;
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const adapter = await (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu?.requestAdapter();
      webgpu = Boolean(adapter);
    } catch {
      webgpu = false;
    }
  }

  let simd = false;
  try {
    simd = WebAssembly.validate(SIMD_PROBE);
  } catch {
    simd = false;
  }

  const wasmThreads = isolated && typeof SharedArrayBuffer !== 'undefined';
  const opfs = typeof navigator !== 'undefined' && Boolean(navigator.storage?.getDirectory);

  const mimeCandidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
  ];
  const mediaRecorderType = typeof MediaRecorder !== 'undefined'
    ? mimeCandidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? null
    : null;

  const lowEnd = hw <= 2 || (deviceMemoryGb !== null && deviceMemoryGb <= 4) || !isolated;
  let recommendedBackend: CapabilityReport['recommendedBackend'] = 'wasm';
  if (webgpu) {
    recommendedBackend = 'webgpu-hybrid';
    notes.push('WebGPU encoder is available and will be tried first.');
  } else if (wasmThreads) {
    recommendedBackend = 'wasm-threaded';
    notes.push('WebGPU is unavailable. Using multithreaded WASM.');
  } else {
    notes.push('Using single-thread WASM. Live transcription will be slower.');
  }

  if (!secureContext) notes.push('This page is not a secure context; microphone and OPFS will be blocked.');
  if (!isolated) notes.push('Cross-origin isolation is off; SharedArrayBuffer/WASM threads are disabled.');
  if (!opfs) notes.push('Origin private file system is unavailable; long recordings cannot be stored durably.');
  if (!mediaRecorderType) notes.push('MediaRecorder is unavailable; live MP3 export cannot be produced.');
  if (lowEnd) notes.push('This device is treated as low-resource: file work pauses while live recording is active.');

  return {
    secureContext,
    crossOriginIsolated: isolated,
    webgpu,
    wasmThreads,
    simd,
    opfs,
    hardwareConcurrency: hw,
    deviceMemoryGb,
    mediaRecorderType,
    recommendedBackend,
    lowEnd,
    notes,
  };
}

export function wasmThreadCount(hw: number, isolated: boolean): number {
  if (!isolated) return 1;
  if (hw <= 2) return 1;
  return Math.min(4, Math.max(2, hw - 2));
}

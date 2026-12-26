import { WorkerBridge } from './bridge';
import { IS_EXTENSION } from '../types';
import type { MergerDelta, MergerSnapshot } from '../types';

export interface ProcessWindow {
  startFrame: number;
  endFrame: number;
  durationSeconds: number;
  isInitial: boolean;
  t: number;
  melBins: number;
  timeOffset: number;
  features: Float32Array;
}

export class ProcessClient {
  private readonly bridge: WorkerBridge;

  constructor() {
    this.bridge = new WorkerBridge(new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' }));
  }

  init(sessionId: string, simd: boolean, raw = false): Promise<void> {
    return this.bridge.request('INIT', { sessionId, simd, raw });
  }

  pushPcm(sessionId: string, samples: Float32Array): Promise<{ is_speech: boolean; energy: number; snr: number; silenceTailSec: number }> {
    const copy = samples.slice();
    return this.bridge.request('PUSH_PCM', { sessionId, samples: copy }, [copy.buffer]);
  }

  pushFile(sessionId: string, pcm: Float32Array): Promise<void> {
    const samples = pcm.slice();
    return this.bridge.request('PUSH_FILE', {sessionId, samples}, [samples.buffer]);
  }

  takeWindow(sessionId: string, requireSpeech: boolean): Promise<ProcessWindow | null> {
    return this.bridge.request('TAKE_WINDOW', { sessionId, requireSpeech });
  }

  ingestAsr(sessionId: string, texts: string[], starts: Float32Array, ends: Float32Array, confidences: Float32Array): Promise<MergerDelta> {
    return this.bridge.request('INGEST_ASR', { sessionId, texts, starts, ends, confidences }, [starts.buffer, ends.buffer, confidences.buffer]);
  }

  flush(sessionId: string): Promise<MergerDelta | null> {
    return this.bridge.request('FLUSH', { sessionId });
  }

  finalize(sessionId: string): Promise<MergerSnapshot> {
    return this.bridge.request('FINALIZE', { sessionId });
  }

  release(sessionId: string): Promise<void> {
    return this.bridge.request('DISPOSE', { sessionId });
  }

  advise(input: {
    liveActive: boolean;
    liveQueue: number;
    fileQueue: number;
    lastLiveLatency: number;
    targetInterval: number;
    hwThreads: number;
    isolated: boolean;
    lowEnd: boolean;
  }): Promise<number> {
    return this.bridge.request('ADVISE', input).then((payload) => (payload as { kind: number }).kind);
  }

  dispose(): void {
    this.bridge.dispose();
  }
}

export class AsrClient {
  private readonly bridge: WorkerBridge;

  constructor(tiny = false) {
    this.bridge = new WorkerBridge(tiny
      ? new Worker(new URL('./tiny.worker.js', import.meta.url), { type: 'module' })
      : new Worker(new URL('./asr.worker.ts', import.meta.url), { type: 'module' }));
  }

  load(opts: {
    backend: string;
    cpuThreads: number;
    encoderPath: string;
    decoderPath: string;
    tokenizerPath: string;
  }): Promise<{ backend: string }> {
    return this.bridge.request('LOAD', opts);
  }

  transcribe(opts: {
    features: Float32Array;
    T: number;
    melBins: number;
    frameStride: number;
    timeOffset: number;
    incrementalCache?: { cacheKey: string; prefixSeconds: number };
  }): Promise<{ text: string; words: Array<{ text: string; start_time: number; end_time: number; confidence: number }> }> {
    return this.bridge.request('TRANSCRIBE', opts, [opts.features.buffer]);
  }

  dispose(): void {
    this.bridge.dispose();
  }
}

/** About five minutes of 20 s windows. Retire the decoder periodically to bound retained memory. */
export const FFMPEG_RECYCLE_WINDOWS = 15;

type FfmpegWorker = {
  bridge: WorkerBridge;
  loaded: Promise<void>;
  uses: number;
  inFlight: number;
  retired: boolean;
};

function createFfmpegWorker(): Worker {
  if (IS_EXTENSION) return new Worker(new URL('./ffmpeg.worker.ts', import.meta.url), { type: 'module' });
  return new Worker(new URL('./media.worker.ts', import.meta.url), { type: 'module' });
}

export class FfmpegClient {
  private current: FfmpegWorker | null = null;
  private readonly live = new Set<FfmpegWorker>();

  constructor(
    private readonly createWorker: () => Worker = createFfmpegWorker,
    private readonly recycleEvery = FFMPEG_RECYCLE_WINDOWS,
  ) {}

  get workerCount(): number {
    return this.live.size;
  }

  async decodeWindow(file: File, startSec: number, durationSec: number): Promise<Float32Array> {
    this.current ??= this.spawn();
    const worker = this.current;
    worker.uses += 1;
    const lastUse = worker.uses >= this.recycleEvery;
    if (lastUse) this.current = null;
    const payload = await this.run(worker, lastUse, (bridge) =>
      bridge.request<{ pcm: ArrayBuffer }>('DECODE_WINDOW', { file, startSec, durationSec }));
    return new Float32Array(payload.pcm);
  }

  /** Runs in a fresh worker that is terminated afterwards, so it never inherits a grown heap. */
  async toMp3(file: File): Promise<Blob> {
    if (file.type === 'audio/mpeg' || file.name.toLowerCase().endsWith('.mp3')) return file;
    const payload = await this.run(this.spawn(), true, (bridge) =>
      bridge.request<{ mp3: ArrayBuffer }>('TO_MP3', { file }));
    return new Blob([payload.mp3], { type: 'audio/mpeg' });
  }

  /** Retire the shared decode worker; it is terminated once in-flight requests finish. */
  release(): void {
    if (this.current) this.retire(this.current);
  }

  dispose(): void {
    for (const worker of this.live) worker.bridge.dispose();
    this.live.clear();
    this.current = null;
  }

  private spawn(): FfmpegWorker {
    const bridge = new WorkerBridge(this.createWorker());
    const worker: FfmpegWorker = { bridge, loaded: bridge.request('LOAD'), uses: 0, inFlight: 0, retired: false };
    worker.loaded.catch(() => undefined);
    this.live.add(worker);
    return worker;
  }

  private async run<T>(worker: FfmpegWorker, retireAfter: boolean, fn: (bridge: WorkerBridge) => Promise<T>): Promise<T> {
    worker.inFlight += 1;
    try {
      await worker.loaded;
      return await fn(worker.bridge);
    } catch (error) {
      this.retire(worker);
      throw error;
    } finally {
      worker.inFlight -= 1;
      if (retireAfter) worker.retired = true;
      this.stopIfIdle(worker);
    }
  }

  private retire(worker: FfmpegWorker): void {
    worker.retired = true;
    if (this.current === worker) this.current = null;
    this.stopIfIdle(worker);
  }

  private stopIfIdle(worker: FfmpegWorker): void {
    if (!worker.retired || worker.inFlight > 0 || !this.live.has(worker)) return;
    worker.bridge.dispose();
    this.live.delete(worker);
  }
}

declare module '*ffmpeg-core.js' {
  const factory: (opts: unknown) => Promise<unknown>;
  export default factory;
  export const createFFmpegCore: (opts: unknown) => Promise<unknown>;
}

declare module '*kewas_core.js' {
  export class SessionEngine {
    constructor();
    reset(): void;
    push_pcm(samples: Float32Array): { is_speech: boolean; energy: number; snr: number };
    silence_tail_sec(): number;
    take_window(requireSpeech: boolean): unknown;
    ingest_asr(texts: string, starts: Float32Array, ends: Float32Array, confidences: Float32Array): unknown;
    flush_timeout(): unknown;
    force_finalize(): unknown;
    advise(...args: never[]): number;
    srt(): string;
    free(): void;
  }
  export default function init(opts?: { module_or_path?: string | URL }): Promise<unknown>;
}

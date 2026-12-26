export interface MemorySample {
  at: number;
  sessionId: string;
  kind: string;
  durationSec: number;
  bytes: number;
  source: 'uasm' | 'jsheap';
}

type ActiveWork = { id: string; kind: string; durationSec: number } | null;

type MeasurablePerformance = Performance & {
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
  memory?: { usedJSHeapSize: number };
};

export const MEMORY_LOG_FLAG = 'kewas.memlog';

export function memoryLogEnabled(dev: boolean, store: Pick<Storage, 'getItem'> | null): boolean {
  if (dev) return true;
  try {
    return store?.getItem(MEMORY_LOG_FLAG) === '1';
  } catch {
    return false;
  }
}

async function measure(): Promise<{ bytes: number; source: MemorySample['source'] } | null> {
  const perf = performance as MeasurablePerformance;
  if (globalThis.crossOriginIsolated && perf.measureUserAgentSpecificMemory) {
    try {
      return { bytes: (await perf.measureUserAgentSpecificMemory()).bytes, source: 'uasm' };
    } catch {
      /* fall through to the JS heap figure */
    }
  }
  return perf.memory ? { bytes: perf.memory.usedJSHeapSize, source: 'jsheap' } : null;
}

/**
 * Samples page memory while a capture or file is in progress and logs it with the session length.
 * Samples are also kept on `globalThis.__kewasMemory` so a benchmark run can read them back.
 */
export function startMemorySampler(active: () => ActiveWork, intervalMs = 60_000): () => void {
  const samples: MemorySample[] = [];
  (globalThis as { __kewasMemory?: MemorySample[] }).__kewasMemory = samples;
  let busy = false;
  const timer = setInterval(() => {
    const work = active();
    if (!work || busy) return;
    busy = true;
    void measure().then((result) => {
      if (!result) return;
      const sample: MemorySample = {
        at: Date.now(),
        sessionId: work.id,
        kind: work.kind,
        durationSec: Math.round(work.durationSec),
        bytes: result.bytes,
        source: result.source,
      };
      samples.push(sample);
      console.info(
        `[kewas memory] ${work.kind} ${sample.durationSec}s · ${(result.bytes / 1048576).toFixed(1)} MB (${result.source})`,
      );
    }).finally(() => {
      busy = false;
    });
  }, intervalMs);
  return () => clearInterval(timer);
}

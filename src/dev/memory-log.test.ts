import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_LOG_FLAG, memoryLogEnabled, startMemorySampler } from './memory-log';

describe('memory log', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('is on in dev, or when the flag is set', () => {
    expect(memoryLogEnabled(true, null)).toBe(true);
    expect(memoryLogEnabled(false, null)).toBe(false);
    expect(memoryLogEnabled(false, { getItem: (key) => (key === MEMORY_LOG_FLAG ? '1' : null) })).toBe(true);
    expect(memoryLogEnabled(false, { getItem: () => '0' })).toBe(false);
    expect(memoryLogEnabled(false, { getItem: () => { throw new Error('blocked'); } })).toBe(false);
  });

  it('samples only while work is active', async () => {
    const perf = performance as Performance & { memory?: { usedJSHeapSize: number } };
    Object.defineProperty(perf, 'memory', { value: { usedJSHeapSize: 64 * 1048576 }, configurable: true });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    let work: { id: string; kind: string; durationSec: number } | null = null;
    const stop = startMemorySampler(() => work, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    work = { id: 'live-1', kind: 'live', durationSec: 61.4 };
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    const samples = (globalThis as { __kewasMemory?: Array<{ durationSec: number; bytes: number }> }).__kewasMemory!;
    expect(samples).toHaveLength(2);
    expect(samples[0]).toMatchObject({ durationSec: 61, bytes: 64 * 1048576 });
    delete (perf as { memory?: unknown }).memory;
  });
});

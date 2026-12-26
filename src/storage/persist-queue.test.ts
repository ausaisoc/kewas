import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersistQueue } from './persist-queue';

type Row = { id: string; n: number };

describe('PersistQueue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('writes the latest value once per delay while updates keep arriving', async () => {
    const writes: Row[] = [];
    const queue = new PersistQueue<Row>(async (row) => { writes.push({ ...row }); }, 5000);
    for (let n = 1; n <= 20; n++) {
      queue.schedule({ id: 'a', n });
      await vi.advanceTimersByTimeAsync(480);
    }
    expect(writes.map((row) => row.n)).toEqual([11]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes.map((row) => row.n)).toEqual([11, 20]);
    expect(queue.size).toBe(0);
  });

  it('flushes immediately on stop and does not write again later', async () => {
    const write = vi.fn(async (_row: Row) => undefined);
    const queue = new PersistQueue<Row>(write, 5000);
    queue.schedule({ id: 'a', n: 1 });
    queue.schedule({ id: 'a', n: 2 });
    await queue.now({ id: 'a', n: 3 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(write.mock.calls.map(([row]) => row.n)).toEqual([3]);
  });

  it('flushAll writes every pending id for pagehide', async () => {
    const write = vi.fn(async (_row: Row) => undefined);
    const queue = new PersistQueue<Row>(write, 5000);
    queue.schedule({ id: 'a', n: 1 });
    queue.schedule({ id: 'b', n: 2 });
    await queue.flushAll();
    expect(write.mock.calls.map(([row]) => row.id).sort()).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('cancel drops a pending write', async () => {
    const write = vi.fn(async (_row: Row) => undefined);
    const queue = new PersistQueue<Row>(write, 5000);
    queue.schedule({ id: 'a', n: 1 });
    queue.cancel('a');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(write).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from 'bun:test';
import { wasmThreadCount } from './capability';

describe('thread clamp', () => {
  it('forces one thread without isolation', () => {
    expect(wasmThreadCount(16, false)).toBe(1);
  });

  it('leaves headroom on large CPUs', () => {
    expect(wasmThreadCount(12, true)).toBe(4);
    expect(wasmThreadCount(2, true)).toBe(1);
  });
});

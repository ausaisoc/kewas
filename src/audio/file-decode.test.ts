import { describe, expect, it } from 'bun:test';
import { afterFileWindow, sizeDurationHintSec } from './file-decode';

const WINDOW = 20;
const RATE = 16000;
const TWO_HOURS = 2 * 60 * 60;

describe('file decode span', () => {
  it('does not stop a 35 minute recording at a 20 minute size estimate', () => {
    const hint = sizeDurationHintSec(20 * 60 * PCM_BYTES, TWO_HOURS);
    expect(hint).toBe(20 * 60);

    let start = 0;
    const target = 35 * 60;
    while (start < TWO_HOURS) {
      const samples = start + WINDOW < target ? WINDOW * RATE : Math.floor(8 * RATE);
      const step = afterFileWindow(start, samples, WINDOW, TWO_HOURS, RATE);
      start = step.nextStartSec;
      if (step.action !== 'continue') break;
    }
    expect(start).toBeGreaterThan(34 * 60);
    expect(start).toBeLessThan(36 * 60);
    expect(hint).toBeLessThan(start);
  });

  it('stops on an empty window and at the two hour cap', () => {
    expect(afterFileWindow(40, 0, WINDOW, TWO_HOURS).action).toBe('done');
    const full = WINDOW * RATE;
    expect(afterFileWindow(TWO_HOURS - 10, full, WINDOW, TWO_HOURS).action).toBe('limit');
  });
});

const PCM_BYTES = 16000;

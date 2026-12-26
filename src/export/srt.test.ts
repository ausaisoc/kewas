import { describe, expect, it } from 'bun:test';
import { sentencesToSrt, srtTimestamp } from './srt';

describe('SRT', () => {
  it('formats timestamps', () => {
    expect(srtTimestamp(0)).toBe('00:00:00,000');
    expect(srtTimestamp(3661.5)).toBe('01:01:01,500');
  });

  it('renders cues', () => {
    const srt = sentencesToSrt([
      { id: 's1', text: 'Hello world.', startTime: 1, endTime: 2.5 },
    ]);
    expect(srt).toContain('1\r\n00:00:01,000 --> 00:00:02,500\r\nHello world.');
  });
});

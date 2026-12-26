import { describe, expect, it } from 'bun:test';
import {
  formatTimedTranscript,
  hasTimeMarks,
  lengthMeta,
  stampSnapshot,
  TimedTranscriptBuilder,
  wordCount,
} from './transcript';
import { emptySnapshot } from '../storage/sessions';
import type { SentenceCue } from '../types';

function cue(text: string, start: number, end = start + 1, id = text): SentenceCue {
  return { id, text, startTime: start, endTime: end };
}

describe('timed transcript', () => {
  it('leaves short notes as a single paragraph', () => {
    expect(formatTimedTranscript([cue('Hello there.', 0), cue('How are you?', 40)])).toBe(
      'Hello there. How are you?',
    );
    expect(hasTimeMarks('Hello there.')).toBe(false);
  });

  it('inserts a blank line, timestamp, and blank line every two minutes', () => {
    const text = formatTimedTranscript([
      cue('Opening remarks.', 10),
      cue('We kept going.', 125),
      cue('Wrap up.', 250),
    ]);
    expect(text).toBe(
      'Opening remarks.\n\n[2:00]\n\nWe kept going.\n\n[4:00]\n\nWrap up.',
    );
    expect(hasTimeMarks(text)).toBe(true);
  });

  it('does not lead with a stamp when speech starts after two minutes', () => {
    expect(formatTimedTranscript([cue('Late start.', 130)])).toBe('Late start.');
  });

  it('places immature text after the current mark', () => {
    expect(formatTimedTranscript([cue('Intro.', 5)], 'and more', 130)).toBe(
      'Intro.\n\n[2:00]\n\nand more',
    );
  });

  it('counts words and length without timestamp lines', () => {
    const text = 'Hello world.\n\n[2:00]\n\nMore words here.';
    expect(wordCount(text)).toBe(5);
    expect(lengthMeta(125, text)).toBe('2:05 · 5 words');
    expect(lengthMeta(8, '')).toBe('0:08');
    expect(lengthMeta(3, 'Hi')).toBe('0:03 · 1 word');
  });

  it('builds the same text incrementally as in one pass', () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let run = 0; run < 25; run++) {
      const sentences: SentenceCue[] = [];
      let t = rand() * 200;
      for (let i = 0; i < 80; i++) {
        t += rand() < 0.1 ? 300 * rand() : 10 * rand();
        sentences.push(cue(rand() < 0.05 ? '  ' : `S${run}-${i}.`, t, t + 1, `${run}-${i}`));
      }
      const builder = new TimedTranscriptBuilder();
      for (let i = 0; i < sentences.length; i += 3) {
        builder.append(sentences.slice(i, i + 3));
        const done = sentences.slice(0, i + 3);
        const immatureStart = (done[done.length - 1]?.endTime ?? 0) + rand() * 200;
        expect(builder.text('tail words', immatureStart)).toBe(formatTimedTranscript(done, 'tail words', immatureStart));
        expect(builder.text()).toBe(formatTimedTranscript(done));
      }
      expect(builder.sentenceCount).toBe(sentences.length);
    }
  });

  it('stamps a merger snapshot into fullText', () => {
    const snapshot = stampSnapshot({
      ...emptySnapshot(),
      immatureText: '',
      sentences: [cue('First half.', 0), cue('Second half.', 121)],
    });
    expect(snapshot.fullText).toBe('First half.\n\n[2:00]\n\nSecond half.');
  });
});

import { formatClock } from '../origin';
import type { MergerSnapshot, SentenceCue } from '../types';

export const TRANSCRIPT_MARK_SEC = 120;

const MARK_LINE = /^\[[\d:]+\]$/;

export function hasTimeMarks(text: string): boolean {
  return text.split(/\r?\n/).some((line) => MARK_LINE.test(line.trim()));
}

export function wordCount(text: string): number {
  const stripped = text
    .split(/\r?\n/)
    .filter((line) => !MARK_LINE.test(line.trim()))
    .join(' ')
    .trim();
  if (!stripped) return 0;
  return stripped.split(/\s+/).length;
}

export function lengthMeta(durationSec: number, text: string): string {
  const words = wordCount(text);
  const clock = formatClock(durationSec);
  if (!words) return clock;
  return `${clock} · ${words} ${words === 1 ? 'word' : 'words'}`;
}

export function formatTimedTranscript(
  sentences: SentenceCue[],
  immatureText = '',
  immatureStart = 0,
): string {
  const chunks: Array<{ text: string; start: number }> = [];
  for (const sentence of sentences) {
    const text = sentence.text.trim();
    if (text) chunks.push({ text, start: Math.max(0, sentence.startTime) });
  }
  const immature = immatureText.trim();
  if (immature) {
    const last = chunks[chunks.length - 1];
    chunks.push({ text: immature, start: Math.max(0, immatureStart || last?.start || 0) });
  }

  let nextMark = TRANSCRIPT_MARK_SEC;
  const lines: string[] = [];
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    lines.push(paragraph.join(' '));
    paragraph = [];
  };

  for (const chunk of chunks) {
    while (chunk.start >= nextMark) {
      flushParagraph();
      if (lines.length) {
        lines.push('');
        lines.push(`[${formatClock(nextMark)}]`);
        lines.push('');
      }
      nextMark += TRANSCRIPT_MARK_SEC;
    }
    paragraph.push(chunk.text);
  }
  flushParagraph();
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Incremental form of `formatTimedTranscript` for long sessions. Completed
 * two-minute blocks are joined once; each step only formats the open block.
 */
export class TimedTranscriptBuilder {
  private settled = '';
  private paragraph: string[] = [];
  private nextMark = TRANSCRIPT_MARK_SEC;
  private count = 0;

  get sentenceCount(): number {
    return this.count;
  }

  append(sentences: SentenceCue[]): void {
    for (const sentence of sentences) {
      this.count += 1;
      const text = sentence.text.trim();
      if (!text) continue;
      const lines = this.advanceTo(Math.max(0, sentence.startTime), this.paragraph);
      if (lines.length) {
        this.paragraph = [];
        this.settle(lines);
      }
      this.paragraph.push(text);
    }
  }

  text(immatureText = '', immatureStart = 0): string {
    const paragraph = [...this.paragraph];
    let tail: string[] = [];
    const immature = immatureText.trim();
    if (immature) {
      const saved = this.nextMark;
      tail = this.advanceTo(Math.max(0, immatureStart), paragraph);
      if (tail.length) paragraph.length = 0;
      this.nextMark = saved;
      paragraph.push(immature);
    }
    const lines = [...tail];
    if (paragraph.length) lines.push(paragraph.join(' '));
    const rest = lines.join('\n');
    const joined = this.settled && rest ? `${this.settled}\n${rest}` : this.settled || rest;
    return joined.replace(/\n{3,}/g, '\n\n').trim();
  }

  /** Lines to emit before a chunk starting at `start`; mutates `nextMark`. */
  private advanceTo(start: number, paragraph: string[]): string[] {
    const lines: string[] = [];
    let open = paragraph.length > 0;
    while (start >= this.nextMark) {
      if (open) {
        lines.push(paragraph.join(' '));
        open = false;
      }
      if (lines.length || this.settled) {
        lines.push('', `[${formatClock(this.nextMark)}]`, '');
      }
      this.nextMark += TRANSCRIPT_MARK_SEC;
    }
    return lines;
  }

  private settle(lines: string[]): void {
    const block = lines.join('\n');
    this.settled = (this.settled ? `${this.settled}\n${block}` : block).replace(/\n{3,}/g, '\n\n');
  }
}

export function stampSnapshot(snapshot: MergerSnapshot): MergerSnapshot {
  if (!snapshot.sentences.length) return snapshot;
  const last = snapshot.sentences[snapshot.sentences.length - 1];
  return {
    ...snapshot,
    fullText: formatTimedTranscript(snapshot.sentences, snapshot.immatureText, last?.endTime ?? snapshot.matureCursorTime),
  };
}

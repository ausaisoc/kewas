import type { SentenceCue } from '../types';

export function srtTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function sentencesToSrt(sentences: SentenceCue[]): string {
  return sentences
    .map((sentence, index) => {
      const start = srtTimestamp(sentence.startTime);
      const end = srtTimestamp(Math.max(sentence.endTime, sentence.startTime + 0.2));
      return `${index + 1}\r\n${start} --> ${end}\r\n${sentence.text.trim()}\r\n`;
    })
    .join('\r\n');
}

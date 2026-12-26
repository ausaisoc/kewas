import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const forbidden = ['huggingface.co', 'api.github.com', 'jsdelivr.net', 'unpkg.com', 'google-analytics'];

describe('source must not phone home', () => {
  it('keeps runtime TS free of third-party hosts', () => {
    const files = [
      'src/app.ts',
      'src/main.ts',
      'src/workers/asr.worker.ts',
      'src/workers/ffmpeg.worker.ts',
      'src/workers/process.worker.ts',
      'src/capability.ts',
      'index.html',
    ];
    for (const file of files) {
      const text = readFileSync(path.join(process.cwd(), file), 'utf8');
      for (const needle of forbidden) {
        expect(text, `${file} contains ${needle}`).not.toContain(needle);
      }
    }
  });
});

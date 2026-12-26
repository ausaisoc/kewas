import { describe, expect, it } from 'bun:test';
import { FfmpegClient } from './clients';

type Message = { type: string; id: string };

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  terminated = false;
  readonly seen: string[] = [];
  held: Message[] = [];
  hold = false;
  failNext: string | null = null;

  constructor() {
    FakeWorker.all.push(this);
  }

  postMessage(message: Message): void {
    this.seen.push(message.type);
    if (this.hold && message.type !== 'LOAD') {
      this.held.push(message);
      return;
    }
    queueMicrotask(() => this.reply(message));
  }

  release(): void {
    const held = this.held;
    this.held = [];
    this.hold = false;
    for (const message of held) this.reply(message);
  }

  reply(message: Message): void {
    if (this.terminated) return;
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      this.onmessage?.({ data: { type: 'ERROR', id: message.id, payload: error } });
      return;
    }
    const payload = message.type === 'DECODE_WINDOW'
      ? { pcm: new Float32Array(4).buffer }
      : message.type === 'TO_MP3' ? { mp3: new Uint8Array(3).buffer } : undefined;
    this.onmessage?.({ data: { type: `${message.type}_DONE`, id: message.id, payload } });
  }

  terminate(): void {
    this.terminated = true;
  }
}

function client(recycleEvery = 3): FfmpegClient {
  FakeWorker.all = [];
  return new FfmpegClient(() => new FakeWorker() as unknown as Worker, recycleEvery);
}

const mp4 = () => new File([new Uint8Array(8)], 'talk.mp4', { type: 'video/mp4' });

describe('FfmpegClient recycling', () => {
  it('replaces the decode worker after the configured number of windows', async () => {
    const ffmpeg = client(3);
    for (let i = 0; i < 7; i++) await ffmpeg.decodeWindow(mp4(), i * 20, 20);
    expect(FakeWorker.all).toHaveLength(3);
    expect(FakeWorker.all.map((w) => w.terminated)).toEqual([true, true, false]);
    expect(FakeWorker.all[0].seen.filter((t) => t === 'DECODE_WINDOW')).toHaveLength(3);
    expect(ffmpeg.workerCount).toBe(1);
  });

  it('runs toMp3 in a fresh worker and terminates it afterwards', async () => {
    const ffmpeg = client(15);
    await ffmpeg.decodeWindow(mp4(), 0, 20);
    const mp3 = await ffmpeg.toMp3(mp4());
    expect(mp3.type).toBe('audio/mpeg');
    expect(FakeWorker.all).toHaveLength(2);
    expect(FakeWorker.all[1].seen).toEqual(['LOAD', 'TO_MP3']);
    expect(FakeWorker.all[1].terminated).toBe(true);
    expect(FakeWorker.all[0].seen).not.toContain('TO_MP3');
  });

  it('returns MP3 uploads unchanged without starting a worker', async () => {
    const ffmpeg = client();
    const file = new File([new Uint8Array(2)], 'note.mp3', { type: 'audio/mpeg' });
    expect(await ffmpeg.toMp3(file)).toBe(file);
    expect(FakeWorker.all).toHaveLength(0);
  });

  it('waits for in-flight decodes before terminating a retired worker', async () => {
    const ffmpeg = client(15);
    const pending = ffmpeg.decodeWindow(mp4(), 0, 20);
    const worker = FakeWorker.all[0];
    worker.hold = true;
    await new Promise((r) => setTimeout(r, 0));
    expect(worker.held).toHaveLength(1);
    ffmpeg.release();
    expect(worker.terminated).toBe(false);
    worker.release();
    await pending;
    expect(worker.terminated).toBe(true);
  });

  it('retires a worker after an error so the next window gets a clean heap', async () => {
    const ffmpeg = client(15);
    await ffmpeg.decodeWindow(mp4(), 0, 20);
    FakeWorker.all[0].failNext = 'memory access out of bounds';
    await expect(ffmpeg.decodeWindow(mp4(), 20, 20)).rejects.toThrow(/out of bounds/);
    expect(FakeWorker.all[0].terminated).toBe(true);
    await ffmpeg.decodeWindow(mp4(), 20, 20);
    expect(FakeWorker.all).toHaveLength(2);
  });

  it('release retires the idle decode worker', async () => {
    const ffmpeg = client(15);
    await ffmpeg.decodeWindow(mp4(), 0, 20);
    ffmpeg.release();
    expect(FakeWorker.all[0].terminated).toBe(true);
    expect(ffmpeg.workerCount).toBe(0);
  });
});

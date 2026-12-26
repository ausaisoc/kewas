import { describe, expect, it } from 'bun:test';
import { pcm16ToMono, readWavLayout, resampleLinear, wavDurationSec, wavWindowRange } from './wav';

function pcmWav(samples: Int16Array, sampleRate = 16000): ArrayBuffer {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataSize, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, s, true));
  return buffer;
}

describe('wav decoder', () => {
  it('decodes 16-bit mono PCM', () => {
    const samples = new Int16Array([0, 16384, -16384]);
    const wav = pcmWav(samples);
    const layout = readWavLayout(wav);
    const pcm = pcm16ToMono(wav.slice(layout.dataOffset), layout);
    expect(pcm.length).toBe(3);
    expect(pcm[1]).toBeCloseTo(0.5, 2);
  });

  it('decodes a window from a byte slice without loading the whole file', () => {
    const samples = new Int16Array(16000 * 3);
    samples[16000 * 2] = 16384;
    const wav = pcmWav(samples);
    const layout = readWavLayout(wav.slice(0, 64));
    expect(wavDurationSec(layout)).toBeCloseTo(3, 5);
    const range = wavWindowRange(layout, 2, 20);
    expect(range.end).toBe(wav.byteLength);
    const window = pcm16ToMono(wav.slice(range.start, range.end), layout);
    expect(window.length).toBe(16000);
    expect(window[0]).toBeCloseTo(0.5, 2);
    const past = wavWindowRange(layout, 5, 20);
    expect(past.end - past.start).toBe(0);
  });

  it('rejects non-16-bit and non-RIFF input', () => {
    const wav = pcmWav(new Int16Array(4));
    new DataView(wav).setUint16(34, 24, true);
    expect(() => readWavLayout(wav)).toThrow(/bit depth/);
    expect(() => readWavLayout(new ArrayBuffer(64))).toThrow(/RIFF/);
  });

  it('rejects zero rates, oversized headers, empty audio and unrecognised formats', () => {
    for (const [address, value] of [[8,0], [16,2], [20,7], [22,0], [24,0], [24,500000], [40,0], [40,5]]) {
      const wav = pcmWav(new Int16Array(2));
      new DataView(wav).setUint32(address, value, true);
      expect(() => readWavLayout(wav)).toThrow();
    }
  });

  it('resamples linearly', () => {
    const input = new Float32Array([0, 1]);
    const out = resampleLinear(input, 8000, 16000);
    expect(out.length).toBe(4);
  });
});

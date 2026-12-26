const SAMPLE_RATE = 16000;

export interface WavLayout {
  sampleRate: number;
  channels: number;
  bits: number;
  dataOffset: number;
  dataLength: number;
}

/** Parse the RIFF header. `buffer` only needs to cover the chunks before `data`. */
export function readWavLayout(buffer: ArrayBuffer): WavLayout {
  const view = new DataView(buffer);
  if (view.byteLength < 44 || String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)) !== 'RIFF') {
    throw new Error('Not a RIFF WAV file');
  }
  if (view.getUint32(8) !== 0x57415645) throw new Error('Not a WAVE stream');
  let offset = 12;
  let sampleRate = 0;
  let channels = 1;
  let bits = 16;
  let dataOffset = 0;
  let dataLength = 0;
  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      if (size < 16 || offset + 24 > view.byteLength || view.getUint16(offset + 8, true) !== 1) {
        throw new Error('Expected a 16-bit PCM WAV file.');
      }
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bits = view.getUint16(offset + 22, true);
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataLength = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!dataOffset) throw new Error('WAV data chunk missing');
  if (bits !== 16) throw new Error(`Unsupported WAV bit depth ${bits}`);
  if (sampleRate < 8000 || sampleRate > 192000 || channels < 1 || channels > 8 || !dataLength || dataLength % (2 * channels)) {
    throw new Error('Invalid WAV format or length.');
  }
  return { sampleRate, channels, bits, dataOffset, dataLength };
}

/** First channel of interleaved 16-bit PCM, resampled to 16 kHz. */
export function pcm16ToMono(bytes: ArrayBuffer, layout: WavLayout): Float32Array {
  const view = new DataView(bytes);
  const frameBytes = 2 * layout.channels;
  const frames = Math.floor(view.byteLength / frameBytes);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    mono[i] = view.getInt16(i * frameBytes, true) / 32768;
  }
  return resampleLinear(mono, layout.sampleRate, SAMPLE_RATE);
}

/** Byte range of a window inside the data chunk, aligned to whole frames. */
export function wavWindowRange(layout: WavLayout, startSec: number, durationSec: number): { start: number; end: number } {
  const frameBytes = 2 * layout.channels;
  const totalFrames = Math.floor(layout.dataLength / frameBytes);
  const firstFrame = Math.min(totalFrames, Math.floor(startSec * layout.sampleRate));
  const lastFrame = Math.min(totalFrames, firstFrame + Math.floor(durationSec * layout.sampleRate));
  return {
    start: layout.dataOffset + firstFrame * frameBytes,
    end: layout.dataOffset + lastFrame * frameBytes,
  };
}

export function wavDurationSec(layout: WavLayout): number {
  return layout.dataLength / (2 * layout.channels * layout.sampleRate);
}

export function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLength = Math.floor(input.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const src = i * ratio;
    const floor = Math.floor(src);
    const ceil = Math.min(floor + 1, input.length - 1);
    const t = src - floor;
    out[i] = input[floor] * (1 - t) + input[ceil] * t;
  }
  return out;
}

export function isWavFile(file: File): boolean {
  return file.type === 'audio/wav' || file.name.toLowerCase().endsWith('.wav');
}

/** Browser-only audio input and export. Work on one short window at a time. */
import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp3OutputFormat, Output, WavOutputFormat } from 'mediabunny';
import { registerMp3Encoder } from '@mediabunny/mp3-encoder';
import { absolutePublicUrl } from '../origin';
import { pcm16ToMono, readWavLayout } from '../audio/wav';

Reflect.set(globalThis, Symbol.for('@mediabunny/mp3-encoder:workerUrl'), absolutePublicUrl('audio/mp3-worker.js'));
registerMp3Encoder();

async function convert(file: File, start?: number, length = 20): Promise<ArrayBuffer> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const windowed = start !== undefined;
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) throw new Error('This browser cannot read that audio. Try a 16-bit WAV file.');
    const first = await track.getFirstTimestamp();
    const from = first + (start ?? 0);
    if (windowed && from >= (await track.computeDuration())) return new ArrayBuffer(0);
    const output = new Output({
      format: windowed ? new WavOutputFormat() : new Mp3OutputFormat(),
      target: new BufferTarget(),
    });
    const conversion = await Conversion.init({
      input, output, tracks: 'primary', tags: {}, copy: false, showWarnings: false,
      trim: windowed ? { start: from, end: from + length } : undefined,
      video: { discard: true },
      audio: { codec: windowed ? 'pcm-s16' : 'mp3', sampleRate: 16000, numberOfChannels: 1,
        ...(windowed ? {} : { bitrate: 64000 }) },
    });
    if (!conversion.isValid) throw new Error('The audio format is unsupported. Try a 16-bit WAV file.');
    await conversion.execute();
    const bytes = output.target.buffer;
    if (!bytes) throw new Error('Could not read the audio.');
    if (!windowed) return bytes;
    const layout = readWavLayout(bytes);
    const end = layout.dataOffset + Math.min(layout.dataLength, length * 32000);
    return pcm16ToMono(bytes.slice(layout.dataOffset, end), layout).slice().buffer;
  } finally {
    input.dispose();
  }
}

self.onmessage = async ({ data }: MessageEvent) => {
  const { type, id, payload } = data;
  try {
    if (type === 'LOAD') { postMessage({ type: 'LOAD_DONE', id }); return; }
    if (type !== 'DECODE_WINDOW' && type !== 'TO_MP3') throw new Error('Unknown audio operation.');
    const audio = type === 'TO_MP3' ? await convert(payload.file) :
      await convert(payload.file, payload.startSec, payload.durationSec);
    const field = type === 'TO_MP3' ? 'mp3' : 'pcm';
    postMessage({ type: type + '_DONE', id, payload: { [field]: audio } }, [audio]);
  } catch (err) {
    postMessage({ type: 'ERROR', id, payload: err instanceof Error ? err.message : 'Could not read this file.' });
  }
};

import { stubGlobal, resetGlobals } from '../test/globals';
import { afterEach, expect, it } from 'bun:test';
import { ChunkedRecorder } from './recorder';

afterEach(() => resetGlobals());

it('waits for queued writes including the last chunk before closing the recording', async () => {
  class TestRecorder extends EventTarget {
    state = 'recording';
    mimeType = 'audio/webm';
    ondataavailable?: (event: {data: Blob}) => void;
    start() { this.chunk('one'); this.chunk('two'); }
    chunk(text: string) { this.ondataavailable?.({ data: new Blob([text]) }); }
    stop() {
      this.chunk('three');
      this.state = 'inactive';
      this.dispatchEvent(new Event('stop'));
    }
  }
  stubGlobal('MediaRecorder', TestRecorder);
  const output: string[] = [];
  let release!: () => void;
  const deferred = new Promise<void>(r => { release = r; });
  const recorder = new ChunkedRecorder(async (chunk, mime) => {
    expect(mime).toBe('audio/webm');
    if (output.length === 0) await deferred;
    output.push(await chunk.text());
  });
  recorder.start({} as MediaStream, null);
  const stopped = recorder.stop().then(() => output.push('closed'));
  await Promise.resolve();
  expect(output).toEqual([]);
  release();
  await stopped;
  expect(output).toEqual(['one', 'two', 'three', 'closed']);
});

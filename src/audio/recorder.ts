export class ChunkedRecorder {
  private recorder: MediaRecorder | null = null;
  private mimeType = '';

  private written = Promise.resolve();

  constructor(private readonly onChunk: (blob: Blob, mimeType: string) => Promise<void> | void,
    private readonly onError?: (error: unknown) => void) {}

  start(stream: MediaStream, preferredType: string | null): void {
    const mimeType = preferredType && MediaRecorder.isTypeSupported(preferredType)
      ? preferredType
      : '';
    this.recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    this.mimeType = this.recorder.mimeType || mimeType || 'audio/webm';
    this.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.written = this.written.then(() => this.onChunk(event.data, this.mimeType));
    };
    this.recorder.onerror = () => this.onError?.(new Error('The browser stopped recording. Check your microphone.'));
    this.recorder.start(4000);
  }

  async stop(): Promise<void> {
    const recorder = this.recorder;
    if (!recorder) return;
    if (recorder.state === 'inactive') {
      this.recorder = null;
      await this.written;
      return;
    }
    await new Promise<void>((resolve) => {
      recorder.addEventListener('stop', () => resolve(), { once: true });
      recorder.stop();
    });
    this.recorder = null;
    await this.written;
  }
}

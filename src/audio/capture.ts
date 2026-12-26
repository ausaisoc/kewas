import { publicUrl } from '../origin';

export type PcmHandler = (samples: Float32Array) => void;

export class MicCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private worklet: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private handler: PcmHandler | null = null;

  constructor(private readonly deviceId?: string) {}

  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  async start(onPcm: PcmHandler): Promise<void> {
    this.handler = onPcm;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: this.deviceId ? { exact: this.deviceId } : undefined,
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const track = this.stream.getAudioTracks()[0];
    const inputRate = track.getSettings().sampleRate ?? 48000;
    this.context = new AudioContext({ sampleRate: inputRate, latencyHint: 'interactive' });
    await this.context.audioWorklet.addModule(publicUrl('assets/capture-processor.js'));
    this.worklet = new AudioWorkletNode(this.context, 'kewas-capture', {
      processorOptions: { inputSampleRate: this.context.sampleRate, targetSampleRate: 16000 },
    });
    this.worklet.port.onmessage = (event: MessageEvent<{ type: string; samples: Float32Array }>) => {
      if (event.data?.type === 'audio' && event.data.samples) {
        this.handler?.(event.data.samples);
      }
    };
    this.source = this.context.createMediaStreamSource(this.stream);
    this.source.connect(this.worklet);
    const mute = this.context.createGain();
    mute.gain.value = 0;
    this.worklet.connect(mute);
    mute.connect(this.context.destination);
    if (this.context.state === 'suspended') await this.context.resume();
  }

  async stop(): Promise<void> {
    this.handler = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.worklet?.port.close();
    this.worklet?.disconnect();
    this.source?.disconnect();
    this.worklet = null;
    this.source = null;
    if (this.context) {
      await this.context.close();
      this.context = null;
    }
  }
}

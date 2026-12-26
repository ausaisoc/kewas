class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super(options);
    const opts = options?.processorOptions || {};
    this.inputSampleRate = opts.inputSampleRate || sampleRate;
    this.targetSampleRate = opts.targetSampleRate || 16000;
    this.ratio = this.inputSampleRate / this.targetSampleRate;
    this.bufferSize = Math.round(0.08 * this.inputSampleRate);
    this.buffer = new Float32Array(this.bufferSize);
    this.index = 0;
  }

  _emit() {
    let out;
    if (this.targetSampleRate === this.inputSampleRate) {
      out = this.buffer.slice(0, this.bufferSize);
    } else {
      const outLength = Math.floor(this.bufferSize / this.ratio);
      out = new Float32Array(outLength);
      for (let i = 0; i < outLength; i++) {
        const srcIndex = i * this.ratio;
        const srcFloor = Math.floor(srcIndex);
        const srcCeil = Math.min(srcFloor + 1, this.bufferSize - 1);
        const t = srcIndex - srcFloor;
        out[i] = this.buffer[srcFloor] * (1 - t) + this.buffer[srcCeil] * t;
      }
    }
    this.port.postMessage({ type: 'audio', samples: out }, [out.buffer]);
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.buffer[this.index++] = channel[i];
      if (this.index >= this.bufferSize) {
        this._emit();
        this.index = 0;
      }
    }
    return true;
  }
}

registerProcessor('kewas-capture', CaptureProcessor);

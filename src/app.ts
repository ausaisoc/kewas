import { installed, prepareSpeech } from './models/browser';
import { detectCapabilities, wasmThreadCount } from './capability';
import { MicCapture } from './audio/capture';
import { ChunkedRecorder } from './audio/recorder';
import { afterFileWindow } from './audio/file-decode';
import { isWavFile, pcm16ToMono, readWavLayout, wavDurationSec, wavWindowRange } from './audio/wav';
import { AsrClient, FfmpegClient, ProcessClient } from './workers/clients';
import {
  appendEncryptedBlob,
  assertQuota,
  createSession,
  deleteSession,
  emptySnapshot,
  loadSessions,
  persistSession,
  recoverInterrupted,
  requestPersistentStorage,
  writeUtf8,
  MAX_DURATION_SEC,
  parseSpeakers,
} from './storage/sessions';
import { PersistQueue } from './storage/persist-queue';
import { memoryLogEnabled, startMemorySampler } from './dev/memory-log';
import { extensionFor, type LiveSink, NoteStorage, originalExtension } from './storage/note-storage';
import { buildZip, downloadBlob } from './export/zip';
import { sentencesToSrt } from './export/srt';
import { formatTimedTranscript, hasTimeMarks, stampSnapshot, TimedTranscriptBuilder } from './export/transcript';
import { installNetworkGuard } from './network';
import { fetchSameOrigin, formatClock, safeFileStem } from './origin';
import type { CapabilityReport, MergerDelta, MergerSnapshot, ModelManifest, SessionRecord } from './types';
import { loadModelSettings } from './models/settings';
import { IS_EXTENSION, KEWAS_VERSION, ONNX_VERSION, PARAKEET_VERSION } from './types';

const FILE_WINDOW_SEC = 20;
const LIVE_TICK_MS = 480;
const PERSIST_DELAY_MS = 5000;
const EDIT_PERSIST_DELAY_MS = 800;
const ORIGINAL_CHUNK_BYTES = 8 * 1024 * 1024;

export class KewasApp {
  readonly process = new ProcessClient();
  tiny = !IS_EXTENSION && (() => {
    try { return localStorage.getItem('kewas-engine') !== 'parakeet'; } catch { return true; }
  })();
  asr = new AsrClient(this.tiny);

  selectEngine(tiny: boolean): void {
    if (this.busy || this.modelBusy || this.liveSession() || this.sessions.some(s =>
      ['transcribing','decoding','paused','finalizing'].includes(s.status)) || tiny === this.tiny) return;
    this.asr.dispose();
    this.tiny = tiny;
    this.asr = new AsrClient(tiny);
    try { localStorage.setItem('kewas-engine', tiny ? 'tiny' : 'parakeet'); } catch { /* session only */ }
    this.modelOffered = true;
    this.modelReady = false;
    this.modelProgress = 0;
    this.modelMessage = 'Load the selected model to start. Saved notes stay on this device.';
    this.emit();
  }
  readonly ffmpeg = new FfmpegClient();
  capabilities: CapabilityReport | null = null;
  sessions: SessionRecord[] = [];
  modelReady = false;
  modelBusy = false;
  modelOffered = false;
  modelProgress = 0;
  private models?: ModelManifest;
  modelMessage = 'Model not loaded';
  busy = false;
  liveCapture: MicCapture | null = null;
  liveRecorder: ChunkedRecorder | null = null;
  liveMime = 'audio/webm';
  private inference?: Promise<void>;
  private get liveBusy(): boolean { return Boolean(this.inference); }
  lastUiEmit = 0;
  lastLiveLatency = 0;
  tickTimer: number | null = null;
  fileAbort = new Map<string, boolean>();
  filePaused = new Set<string>();
  asrLock: Promise<void> = Promise.resolve();
  private readonly transcripts = new Map<string, TimedTranscriptBuilder>();
  private readonly saver = new PersistQueue<SessionRecord>(persistSession, PERSIST_DELAY_MS);
  private readonly notes = new NoteStorage((text) => {
    this.storageNote = text;
    this.emit();
  });
  private liveSink: LiveSink | null = null;
  private stopMemoryLog: (() => void) | null = null;
  storageNote = '';
  onChange: () => void = () => undefined;

  async boot(): Promise<void> {
    installNetworkGuard();
    this.capabilities = await detectCapabilities();
    const loaded = await loadSessions();
    this.sessions = recoverInterrupted(loaded).map(hydrateTimedTranscript);
    await Promise.all(this.sessions
      .filter((session, i) => session !== loaded[i])
      .map((session) => persistSession(session)));
    window.addEventListener('pagehide', () => {
      if (this.liveSession()) void this.stopLive();
      void this.saver.flushAll();
    });
    if (memoryLogEnabled(false, localStorage)) {
      this.stopMemoryLog = startMemorySampler(() => {
        const work = this.liveSession()
          ?? this.sessions.find((s) => s.status === 'transcribing' || s.status === 'decoding' || s.status === 'finalizing');
        return work ? { id: work.id, kind: work.kind, durationSec: work.durationSec } : null;
      });
    }
    await requestPersistentStorage();
    try {
      await this.process.init('__sched__', Boolean(this.capabilities.simd));
    } catch (error) {
      this.modelMessage = `WASM core failed: ${error instanceof Error ? error.message : String(error)}`;
      this.emit();
    }
    this.emit();
    try {
      const manifest = this.models = await this.loadManifest();
      const speech = this.tiny ? [manifest.files.tiny, manifest.files.vad] : [manifest.files.encoder_int8, manifest.files.decoder_int8, manifest.files.tokenizer];
      if (IS_EXTENSION || await installed(speech)) {
        await this.prepareModel();
      } else {
        this.modelOffered = true;
        this.modelMessage = 'Choose a model to get started. You can switch later.';
        this.emit();
      }
    } catch (error) {
      this.modelMessage = error instanceof Error ? error.message : String(error);
      this.emit();
    }
    this.startScheduler();
  }

  private emit(): void {
    this.onChange();
  }

  private async loadManifest(): Promise<ModelManifest> {
    const response = await fetchSameOrigin('models/manifest.json');
    if (!response.ok) throw new Error('Pinned model manifest is missing. Run npm run fetch-assets on this machine, then reload.');
    return response.json() as Promise<ModelManifest>;
  }

  async prepareModel(): Promise<void> {
    if (this.modelBusy || this.modelReady) return;
    this.modelBusy = true;
    this.modelMessage = 'Checking saved speech files…';
    this.emit();
    try {
      await this.loadModel();
    } catch (error) {
      this.asr.dispose();
      this.asr = new AsrClient(this.tiny);
      this.modelMessage = 'Could not load speech recognition. ' + (error instanceof Error ? error.message : 'Check your connection.');
      this.modelOffered = true;
    } finally {
      this.modelBusy = false;
      this.emit();
    }
  }

  async loadModel(): Promise<void> {
    if (!this.capabilities) this.capabilities = await detectCapabilities();
    const cap = this.capabilities;
    const manifest = this.models ?? await this.loadManifest();
    const preferred = !this.tiny && cap.recommendedBackend === 'webgpu-hybrid' ? 'webgpu-hybrid' : 'wasm';
    const encoder = manifest.files.encoder_int8 ?? manifest.files.encoder_fp16;
    const decoder = manifest.files.decoder_int8 ?? manifest.files.decoder_fp16;
    const tokenizer = manifest.files.tokenizer;
    if (!encoder || !decoder || !tokenizer) {
      throw new Error('Model files are not installed. Run npm run fetch-assets.');
    }
    let encoderPath = encoder.path;
    let decoderPath = decoder.path;
    let tokenizerPath = tokenizer.path;
    let release = () => {};
    if (IS_EXTENSION) {
      const { ensureModelCached } = await import('./models/cache');
      const format = (received: number, total: number) => {
        const pct = total ? Math.min(100, Math.round((received / total) * 100)) : 0;
        const mb = (received / 1048576).toFixed(0);
        const of = total ? ` / ${(total / 1048576).toFixed(0)} MB` : ' MB';
        return `${pct}% (${mb}${of})`;
      };
      encoderPath = await ensureModelCached(encoder, (p) => {
        this.modelMessage = `Downloading encoder ${format(p.received, p.total)}`;
        this.emit();
      });
      decoderPath = await ensureModelCached(decoder, (p) => {
        this.modelMessage = `Downloading decoder ${format(p.received, p.total)}`;
        this.emit();
      });
      tokenizerPath = await ensureModelCached(tokenizer, (p) => {
        this.modelMessage = `Downloading tokenizer ${format(p.received, p.total)}`;
        this.emit();
      });
    } else {
      const speech = await prepareSpeech(this.tiny ? [manifest.files.tiny, manifest.files.vad] : [encoder, decoder, tokenizer], (done, total) => {
        this.modelProgress = Math.floor(done / total * 100);
        this.modelMessage = 'Checking speech files · ' + Math.round(done / 1e6) + ' of ' + Math.round(total / 1e6) + ' MB';
        this.emit();
      });
      [encoderPath, decoderPath, tokenizerPath] = speech.paths;
      release = speech.dispose;
    }
    const tryBackend = async (backend: 'webgpu-hybrid' | 'wasm') => {
      this.modelMessage = `Starting English transcription…`;
      this.emit();
      const timeoutMs = backend === 'webgpu-hybrid' ? 90_000 : 180_000;
      await Promise.race([
        this.asr.load({
          backend,
          cpuThreads: wasmThreadCount(cap.hardwareConcurrency, cap.crossOriginIsolated),
          encoderPath,
          decoderPath,
          tokenizerPath,
        }),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error(`${backend} model load timed out`)), timeoutMs);
        }),
      ]);
      return backend;
    };
    try {
      await tryBackend(preferred);
    } catch (error) {
      if (preferred === 'wasm') throw error;
      this.asr.dispose();
      this.asr = new AsrClient(this.tiny);
      this.modelMessage = 'WebGPU did not start. Falling back to quantized WASM…';
      this.emit();
      await tryBackend('wasm');
    } finally { release(); }
    this.modelReady = true;
    this.modelMessage = (this.tiny ? 'TinyASR' : 'Parakeet') + ' · Ready to record in English. Ask everyone’s permission before you start.';
    this.emit();
  }

  async startLive(deviceId?: string, meta?: { title?: string; location?: string; speakers?: string[] }): Promise<void> {
    if (this.busy || this.liveSession()) return;
    this.busy = true;
    this.emit();
    try {
      await this.openMicrophone(deviceId, meta);
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  private async openMicrophone(deviceId?: string, meta?: { title?: string; location?: string; speakers?: string[] }): Promise<void> {
    if (!this.modelReady) throw new Error('Load the local model before recording.');
    if (!this.capabilities?.opfs) throw new Error('OPFS is required to store a two-hour session on this device.');
    await assertQuota(80 * 1024 * 1024);
    const title = meta?.title?.trim() || 'Live recording';
    const session = createSession('live', title, meta?.speakers ?? []);
    session.location = meta?.location;
    await this.notes.prepare(session, title);
    const micId = deviceId || (await loadModelSettings()).preferredMicId || undefined;
    const sink = this.notes.liveSink(session);
    this.liveSink = sink;
    this.liveCapture = new MicCapture(micId);
    const failed = (error: unknown) => {
      session.error = error instanceof Error ? error.message : String(error);
      if (session.status === 'recording') void this.stopLive();
    };
    this.liveRecorder = new ChunkedRecorder(async (blob, mime) => {
      this.liveMime = mime;
      try {
        session.recordingMime = mime;
        await sink.write(blob, mime);
      } catch (error) {
        failed(error);
      }
    }, failed);
    try {
      await this.process.init(session.id, Boolean(this.capabilities?.simd), this.tiny);
      await this.liveCapture.start((pcm) => {
        if (session.status !== 'recording') return;
        session.durationSec += pcm.length / 16000;
        if (session.durationSec >= MAX_DURATION_SEC) {
          void this.stopLive();
          return;
        }
        void this.process.pushPcm(session.id, pcm).catch(failed);
        if (performance.now() - this.lastUiEmit > 250) {
          this.lastUiEmit = performance.now();
          this.emit();
        }
      });
      if (!this.liveCapture.mediaStream) throw new Error('The microphone did not open.');
      this.liveCapture.mediaStream.getAudioTracks()[0]?.addEventListener('ended', () => {
        if (session.status === 'recording') void this.stopLive();
      }, { once: true });
      this.liveRecorder.start(this.liveCapture.mediaStream, this.capabilities?.mediaRecorderType ?? null);
      session.status = 'recording';
      this.sessions.unshift(session);
      this.saver.schedule(session, 0);
    } catch (error) {
      await this.liveCapture.stop().catch(() => undefined);
      await sink.close().catch(() => undefined);
      this.liveCapture = null;
      this.liveRecorder = null;
      this.liveSink = null;
      this.sessions = this.sessions.filter((item) => item.id !== session.id);
      void this.process.release(session.id).catch(() => undefined);
      await deleteSession(session.id).catch(() => undefined);
      this.emit();
      throw error;
    }
  }

  async stopLive(): Promise<void> {
    const session = this.liveSession();
    if (!session) return;
    session.status = 'finalizing';
    this.busy = true;
    this.emit();
    try {
      try {
        // Stop the hardware before waiting for storage or for any recognition in flight.
        const saved = this.liveRecorder?.stop();
        await Promise.all([saved, this.liveCapture?.stop()]);
      } finally {
        await this.liveSink?.close();
      }
      await this.inference;
      // The scheduler only previews the trailing words. Decode the final audio once,
      // including short clips, before the Rust merger commits its last sentence.
      await this.finishWindow(session);
      const flushed = await this.process.flush(session.id);
      if (flushed) this.applyDelta(session, flushed);
      this.applyFinal(session, await this.process.finalize(session.id));
      await this.notes.saveText(session);
      session.status = session.error ? 'error' : 'ready';
      if (!session.title.trim() || session.title === 'Live recording') {
        session.title = `Live ${new Date(session.createdAt).toLocaleString()}`;
      }
    } catch (error) {
      session.status = 'error';
      session.error = error instanceof Error ? error.message : String(error);
      this.transcripts.delete(session.id);
      void this.process.release(session.id).catch(() => undefined);
    }
    this.liveRecorder = null;
    this.liveCapture = null;
    this.liveSink = null;
    try { await this.saver.now(session); }
    catch { session.error = 'Could not save the note in this browser. Download it before leaving.'; }
    this.busy = false;
    this.emit();
  }

  private async finishWindow(session: SessionRecord): Promise<void> {
    const remaining = session.durationSec - session.snapshot.matureCursorTime;
    if (remaining <= 0) return;
    if (remaining < 3.1) {
      await this.process.pushPcm(session.id, new Float32Array(Math.ceil((3.1 - remaining) * 16000)));
    }
    await this.runInference(session, false);
  }

  liveSession(): SessionRecord | undefined {
    return this.sessions.find((s) => s.kind === 'live' && s.status === 'recording');
  }

  async enqueueFile(file: File, title="", location="", attendees=""): Promise<void> {
    if (!this.modelReady) throw new Error('Set up speech recognition before opening a file.');
    if (this.sessions.some(s => !['ready', 'error'].includes(s.status))) throw new Error('Wait for the current recording to finish.');
    if (file.size > 2 * 1024 * 1024 * 1024) throw new Error('File exceeds the 2 GB browser limit.');
    await assertQuota(file.size + 32 * 1024 * 1024);
    const session = createSession('file', file.name,parseSpeakers(attendees));
    session.location = location;
    if(title.trim())session.title=title.trim();
    await this.notes.prepare(session, file.name.replace(/\.[^.]+$/, ''));
    session.status = 'decoding';
    this.sessions.unshift(session);
    await this.saver.now(session);
    await this.process.init(session.id, Boolean(this.capabilities?.simd), this.tiny);
    this.fileAbort.set(session.id, false);
    this.emit();
    void this.processFile(session, file);
  }

  cancelFile(id: string): void {
    this.fileAbort.set(id, true);
    this.filePaused.delete(id);
    const session = this.sessions.find((s) => s.id === id);
    if (session && (session.status === 'transcribing' || session.status === 'decoding' || session.status === 'paused')) {
      session.status = 'error';
      session.error = 'Cancelled';
      void this.saver.now(session);
      this.emit();
    }
  }

  pauseFile(id: string): void {
    this.filePaused.add(id);
    const session = this.sessions.find((s) => s.id === id);
    if (session && session.status === 'transcribing') {
      session.status = 'paused';
      void this.saver.now(session);
      this.emit();
    }
  }

  resumeFile(id: string): void {
    this.filePaused.delete(id);
    const session = this.sessions.find((s) => s.id === id);
    if (session && session.status === 'paused') {
      session.status = 'transcribing';
      void this.saver.now(session);
      this.emit();
    }
  }

  private async processFile(session: SessionRecord, file: File): Promise<void> {
    try {
      const wav = isWavFile(file) ? readWavLayout(await file.slice(0, 64 * 1024).arrayBuffer()) : null;
      if (wav && wav.dataOffset + wav.dataLength > file.size) throw new Error('The WAV file is incomplete.');
      if (wav && wavDurationSec(wav) > MAX_DURATION_SEC) {
        throw new Error('This portal supports files up to two hours.');
      }
      session.status = 'transcribing';
      await this.saver.now(session);
      this.emit();
      if (wav) {
        const total = wavDurationSec(wav);
        for (let start = 0; start < total; start += FILE_WINDOW_SEC) {
          if (this.fileAbort.get(session.id)) throw new Error('Cancelled');
          await this.waitForFileSlot(session.id);
          const range = wavWindowRange(wav, start, FILE_WINDOW_SEC);
          const pcm = pcm16ToMono(await file.slice(range.start, range.end).arrayBuffer(), wav);
          if (pcm.length > 0) await this.feedPcm(session, pcm);
          session.durationSec = Math.min(total, start + FILE_WINDOW_SEC);
          session.fileProgress = Math.min(0.99, session.durationSec / total);
          this.emit();
        }
        session.fileProgress = 1;
      } else {
        let start = 0;
        while (start < MAX_DURATION_SEC) {
          if (this.fileAbort.get(session.id)) throw new Error('Cancelled');
          await this.waitForFileSlot(session.id);
          const pcm = await this.ffmpeg.decodeWindow(file, start, FILE_WINDOW_SEC);
          const step = afterFileWindow(start, pcm.length, FILE_WINDOW_SEC, MAX_DURATION_SEC);
          if (pcm.length > 0) await this.feedPcm(session, pcm);
          start = step.nextStartSec;
          session.durationSec = start;
          session.fileProgress = Math.min(0.99, start / MAX_DURATION_SEC);
          this.emit();
          if (step.action === 'limit') {
            throw new Error('This portal supports files up to two hours.');
          }
          if (step.action === 'done') break;
        }
        session.fileProgress = 1;
      }
      if (session.durationSec <= 0) throw new Error('This recording contains no audio.');
      if (session.durationSec < 1.5) await this.finishWindow(session);
      this.ffmpeg.release();
      this.applyFinal(session, await this.process.finalize(session.id));
      await this.notes.saveText(session);
      session.status = 'finalizing';
      this.emit();
      await this.saveUploadAudio(session, file);
      session.status = 'ready';
    } catch (error) {
      session.status = 'error';
      session.error = error instanceof Error ? error.message : String(error);
      this.transcripts.delete(session.id);
      void this.process.release(session.id).catch(() => undefined);
    } finally {
      this.fileAbort.delete(session.id);
      this.filePaused.delete(session.id);
    }
    await this.saver.now(session);
    this.emit();
  }

  /** MP3 failure after a good transcript is a warning: keep the original upload for the ZIP instead. */
  private async saveUploadAudio(session: SessionRecord, file: File): Promise<void> {
    try {
      await this.notes.saveMp3(session, await this.ffmpeg.toMp3(file));
      return;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      session.error = `Transcript saved. MP3 conversion failed (${reason}), so the ZIP includes the original file.`;
    }
    try {
      session.recordingMime = file.type || 'application/octet-stream';
      let index = 0;
      for (let offset = 0; offset < file.size; offset += ORIGINAL_CHUNK_BYTES) {
        await appendEncryptedBlob(session.id, file.slice(offset, offset + ORIGINAL_CHUNK_BYTES), index++);
      }
    } catch {
      session.error = 'Transcript saved. MP3 conversion failed and the original file could not be stored, so the ZIP has text only.';
    }
  }

  private async feedPcm(session: SessionRecord, pcm: Float32Array): Promise<void> {
    // Transfer once per file window. Rust still runs the detector on 100 ms frames.
    if (this.fileAbort.get(session.id)) throw new Error('Cancelled');
    await this.process.pushFile(session.id, pcm);
    await this.runInference(session, false);
  }

  private async waitForFileSlot(sessionId: string): Promise<void> {
    for (;;) {
      if (this.fileAbort.get(sessionId)) throw new Error('Cancelled');
      if (this.filePaused.has(sessionId)) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      if (!this.capabilities) return;
      const live = this.liveSession();
      const kind = await this.process.advise({
        liveActive: Boolean(live),
        liveQueue: live && !this.liveBusy ? 1 : 0,
        fileQueue: 1,
        lastLiveLatency: this.lastLiveLatency,
        targetInterval: LIVE_TICK_MS,
        hwThreads: this.capabilities.hardwareConcurrency,
        isolated: this.capabilities.crossOriginIsolated,
        lowEnd: this.capabilities.lowEnd,
      });
      if (kind === 2 || !live) return;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  private startScheduler(): void {
    const loop = async () => {
      const live = this.liveSession();
      if (live && !this.liveBusy) {
        this.inference = this.runInference(live, true);
        try {
          await this.inference;
        } catch (error) {
          live.error = error instanceof Error ? error.message : String(error);
          if (live.status === 'recording') void this.stopLive();
        } finally {
          this.inference = undefined;
          this.emit();
        }
      }
      this.tickTimer = window.setTimeout(loop, LIVE_TICK_MS);
    };
    void loop();
  }

  private async runInference(session: SessionRecord, requireSpeech: boolean): Promise<void> {
    const window = await this.process.takeWindow(session.id, requireSpeech);
    if (!window) return;
    const started = performance.now();
    const result = await this.withAsr(() => this.asr.transcribe({
      features: window.features,
      T: window.t,
      melBins: window.melBins,
      frameStride: 1,
      timeOffset: window.timeOffset,
    }));
    const latency = performance.now() - started;
    if (session.kind === 'live') this.lastLiveLatency = latency;
    if (requireSpeech && window.durationSeconds < 10) {
      // A pause or an incomplete word can change the sense of a whole sentence.
      // Show the preview without moving the audio cursor.
      const prior = session.snapshot;
      session.snapshot = {
        ...prior, immatureText: result.text,
        fullText: formatTimedTranscript(prior.sentences, result.text, window.timeOffset),
      };
      this.saver.schedule(session);
      return;
    }
    const starts = new Float32Array(result.words.map((w) => w.start_time));
    const ends = new Float32Array(result.words.map((w) => w.end_time));
    const conf = new Float32Array(result.words.map((w) => w.confidence));
    this.applyDelta(session, await this.process.ingestAsr(
      session.id,
      result.words.map((w) => w.text),
      starts,
      ends,
      conf,
    ));
    // Bound unpunctuated speech so the next window cannot outrun the audio buffer.
    if (window.durationSeconds >= (requireSpeech ? 24 : FILE_WINDOW_SEC - .05)
      && session.snapshot.matureCursorTime <= window.timeOffset + .05) {
      const delta = await this.process.flush(session.id);
      if (delta) this.applyDelta(session, delta);
    }
    this.saver.schedule(session);
  }

  private applyDelta(session: SessionRecord, delta: MergerDelta): void {
    let builder = this.transcripts.get(session.id);
    if (!builder) {
      builder = new TimedTranscriptBuilder();
      builder.append(session.snapshot.sentences);
      this.transcripts.set(session.id, builder);
    }
    builder.append(delta.sentences);
    const sentences = session.snapshot.sentences;
    sentences.push(...delta.sentences);
    const last = sentences[sentences.length - 1];
    session.snapshot = {
      ...session.snapshot,
      sentences,
      immatureText: delta.immatureText,
      matureCursorTime: delta.matureCursorTime,
      totalSentences: delta.totalSentences,
      fullText: builder.text(delta.immatureText, last?.endTime ?? delta.matureCursorTime),
    };
  }

  private applyFinal(session: SessionRecord, snapshot: MergerSnapshot): void {
    this.transcripts.delete(session.id);
    session.snapshot = stampSnapshot({ ...snapshot, matureText: '' });
    void this.process.release(session.id).catch(() => undefined);
  }

  async playback(id: string): Promise<Blob> {
    const session = this.sessions.find(s => s.id === id);
    if (!session) throw new Error('That note is no longer saved.');
    const blob = await this.notes.loadMp3(session)
      ?? await this.notes.loadRecording(session, session.recordingMime || 'audio/webm');
    if (!blob) throw new Error('Audio is unavailable. Check your folder permissions or the original recording.');
    return blob;
  }

  async exportSession(id: string): Promise<void> {
    const session = this.sessions.find((s) => s.id === id);
    if (!session) throw new Error('That note is no longer saved.');
    const stem = safeFileStem(session.title);
    const files: Array<{ name: string; data: Blob }> = [
      { name: `${stem}.txt`, data: new Blob([session.snapshot.fullText], { type: 'text/plain' }) },
      { name: `${stem}.srt`, data: new Blob([session.snapshot.srt || sentencesToSrt(session.snapshot.sentences)], { type: 'text/plain' }) },
    ];
    const audio = await this.audioForExport(session);
    if (audio) files.unshift({ name: `${stem}${audio.ext}`, data: audio.blob });
    const zip = await buildZip(files);
    const savedTo = await this.notes.saveExport(session, `${stem}.zip`, zip);
    if (savedTo) {
      this.storageNote = `Saved ${savedTo}.`;
      this.emit();
      return;
    }
    await downloadBlob(zip, `${stem}.zip`);
  }

  /** MP3 when possible; otherwise the stored original recording or upload. */
  private async audioForExport(session: SessionRecord): Promise<{ blob: Blob; ext: string } | null> {
    const existing = await this.notes.loadMp3(session);
    if (existing) return { blob: existing, ext: '.mp3' };
    const mime = session.recordingMime || this.liveMime;
    const ext = session.kind === 'file' ? originalExtension(session.sourceName, mime) : extensionFor(mime);
    const recording = await this.notes.loadRecording(session, mime);
    if (!recording) return null;
    try {
      const mp3 = await this.ffmpeg.toMp3(new File([recording], `recording${ext}`, { type: mime }));
      await this.notes.saveMp3(session, mp3);
      return { blob: mp3, ext: '.mp3' };
    } catch {
      return { blob: recording, ext };
    }
  }

  async remove(id: string): Promise<void> {
    if (this.sessions.some(s => s.id === id && !['ready', 'error'].includes(s.status))) return;
    this.sessions = this.sessions.filter((s) => s.id !== id);
    this.transcripts.delete(id);
    this.saver.cancel(id);
    void this.process.release(id).catch(() => undefined);
    await deleteSession(id);
    this.emit();
  }

  updateMeeting(note: SessionRecord, data: Pick<SessionRecord,'liveNotes'|'location'|'wrapUp'>): void {
    if(!this.sessions.includes(note)) return;
    Object.assign(note,data);
    this.saver.schedule(note, EDIT_PERSIST_DELAY_MS);
  }

  editTitle(id: string, title: string): void {
    const session = this.sessions.find((s) => s.id === id);
    if (!session) return;
    session.title = title;
    this.saver.schedule(session, EDIT_PERSIST_DELAY_MS);
  }

  editSpeakers(id: string, raw: string): void {
    const session = this.sessions.find((s) => s.id === id);
    if (!session) return;
    session.speakers = parseSpeakers(raw);
    this.saver.schedule(session, EDIT_PERSIST_DELAY_MS);
  }

  editTranscript(id: string, text: string): void {
    const session = this.sessions.find((s) => s.id === id);
    if (!session || !['ready', 'error'].includes(session.status)) return;
    session.edited = true;
    session.snapshot = { ...session.snapshot, fullText: text, matureText: text, immatureText: '' };
    this.saver.schedule(session, EDIT_PERSIST_DELAY_MS);
    void writeUtf8(id, 'transcript.txt', text);
  }

  editSentence(id: string, sentenceId: string, text: string): void {
    const session = this.sessions.find((s) => s.id === id);
    if (!session) return;
    const sentences = session.snapshot.sentences.map((sentence) => (
      sentence.id === sentenceId ? { ...sentence, text } : sentence
    ));
    const last = sentences[sentences.length - 1];
    const fullText = formatTimedTranscript(sentences, '', last?.endTime ?? 0);
    const srt = sentencesToSrt(sentences);
    session.snapshot = { ...session.snapshot, sentences, fullText, matureText: fullText, srt };
    this.saver.schedule(session, EDIT_PERSIST_DELAY_MS);
    void writeUtf8(id, 'transcript.txt', fullText);
    void writeUtf8(id, 'captions.srt', srt);
    this.emit();
  }

  private withAsr<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.asrLock.then(fn, fn);
    this.asrLock = run.then(() => undefined, () => undefined);
    return run;
  }

  dispose(): void {
    if (this.tickTimer) window.clearTimeout(this.tickTimer);
    this.stopMemoryLog?.();
    this.process.dispose();
    this.asr.dispose();
    this.ffmpeg.dispose();
  }
}

function hydrateTimedTranscript(session: SessionRecord): SessionRecord {
  if (session.edited || !session.snapshot.sentences.length || hasTimeMarks(session.snapshot.fullText)) return session;
  return { ...session, snapshot: stampSnapshot(session.snapshot) };
}


export function versionLine(): string {
  return `Kewas ${KEWAS_VERSION} · parakeet.js ${PARAKEET_VERSION} · ONNX Runtime ${ONNX_VERSION}`;
}

export { formatClock, emptySnapshot };

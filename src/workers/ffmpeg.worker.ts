import { absolutePublicUrl } from '../origin';

type FfmpegModule = {
  FS: {
    mkdir: (path: string) => void;
    unlink: (path: string) => void;
    readFile: (path: string) => Uint8Array;
    analyzePath: (path: string) => { exists: boolean };
    mount: (type: unknown, opts: unknown, path: string) => void;
    unmount: (path: string) => void;
    filesystems: { WORKERFS: unknown };
  };
  exec: (...args: string[]) => number;
};

let ffmpeg: FfmpegModule | null = null;
let loaded = false;

async function ensureLoaded(): Promise<FfmpegModule> {
  if (ffmpeg && loaded) return ffmpeg;
  const jsUrl = absolutePublicUrl('ffmpeg/ffmpeg-core.js');
  const wasmUrl = absolutePublicUrl('ffmpeg/ffmpeg-core.wasm');
  const coreMod = await import(/* @vite-ignore */ jsUrl) as {
    default?: (opts: unknown) => Promise<FfmpegModule>;
    createFFmpegCore?: (opts: unknown) => Promise<FfmpegModule>;
  };
  const factory = coreMod.default || coreMod.createFFmpegCore;
  if (typeof factory !== 'function') throw new Error('FFmpeg core factory missing. Run npm run fetch-assets.');
  const mainScriptUrlOrBlob = `${jsUrl}#${btoa(JSON.stringify({ wasmURL: wasmUrl, workerURL: '' }))}`;
  ffmpeg = await factory({
    mainScriptUrlOrBlob,
    noInitialRun: true,
    print: () => undefined,
    printErr: () => undefined,
  });
  loaded = true;
  return ffmpeg!;
}

function run(mod: FfmpegModule, args: string[]): void {
  const code = mod.exec('-hide_banner', ...args);
  if (code !== 0 && code !== undefined) {
    throw new Error(`FFmpeg exited with code ${code}`);
  }
}

self.onmessage = async (event: MessageEvent) => {
  const { type, id, payload } = event.data as { type: string; id: string; payload: Record<string, unknown> };
  try {
    switch (type) {
      case 'LOAD': {
        await ensureLoaded();
        postMessage({ type: 'LOAD_DONE', id });
        break;
      }
      case 'DECODE_WINDOW': {
        const mod = await ensureLoaded();
        const file = payload.file as File;
        const startSec = Number(payload.startSec) || 0;
        const durationSec = Number(payload.durationSec) || 30;
        try {
          mod.FS.mkdir('/in');
        } catch {
          /* exists */
        }
        try {
          mod.FS.unmount('/in');
        } catch {
          /* not mounted */
        }
        mod.FS.mount(mod.FS.filesystems.WORKERFS, { files: [file] }, '/in');
        const outPath = '/window.f32';
        try {
          if (mod.FS.analyzePath(outPath).exists) mod.FS.unlink(outPath);
        } catch {
          /* ignore */
        }
        run(mod, [
          '-ss',
          String(startSec),
          '-t',
          String(durationSec),
          '-i',
          `/in/${file.name}`,
          '-ac',
          '1',
          '-ar',
          '16000',
          '-f',
          'f32le',
          outPath,
        ]);
        const pcm = mod.FS.readFile(outPath);
        mod.FS.unlink(outPath);
        try {
          mod.FS.unmount('/in');
        } catch {
          /* ignore */
        }
        const copy = pcm.slice().buffer;
        postMessage({ type: 'DECODE_WINDOW_DONE', id, payload: { pcm: copy } }, [copy]);
        break;
      }
      case 'TO_MP3': {
        const mod = await ensureLoaded();
        const file = payload.file as File;
        const alreadyMp3 = file.type === 'audio/mpeg' || file.name.toLowerCase().endsWith('.mp3');
        if (alreadyMp3) {
          const buf = await file.arrayBuffer();
          postMessage({ type: 'TO_MP3_DONE', id, payload: { mp3: buf, passthrough: true } }, [buf]);
          break;
        }
        try {
          mod.FS.mkdir('/in');
        } catch {
          /* exists */
        }
        try {
          mod.FS.unmount('/in');
        } catch {
          /* ignore */
        }
        mod.FS.mount(mod.FS.filesystems.WORKERFS, { files: [file] }, '/in');
        const outPath = '/note.mp3';
        try {
          if (mod.FS.analyzePath(outPath).exists) mod.FS.unlink(outPath);
        } catch {
          /* ignore */
        }
        run(mod, [
          '-i',
          `/in/${file.name}`,
          '-ac',
          '1',
          '-ar',
          '16000',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '64k',
          outPath,
        ]);
        const mp3 = mod.FS.readFile(outPath);
        mod.FS.unlink(outPath);
        try {
          mod.FS.unmount('/in');
        } catch {
          /* ignore */
        }
        const copy = mp3.slice().buffer;
        postMessage({ type: 'TO_MP3_DONE', id, payload: { mp3: copy, passthrough: false } }, [copy]);
        break;
      }
      default:
        throw new Error(`Unknown ffmpeg message ${type}`);
    }
  } catch (error) {
    postMessage({ type: 'ERROR', id, payload: error instanceof Error ? error.message : String(error) });
  }
};

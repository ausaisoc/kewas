import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionRecord } from '../types';

const folder = vi.hoisted(() => ({
  target: 'folder' as 'folder' | 'opfs',
  root: null as FileSystemDirectoryHandle | null,
  appended: [] as string[],
  failAfter: Infinity,
  written: [] as string[],
}));
const opfs = vi.hoisted(() => ({ chunks: [] as number[], files: [] as string[] }));

vi.mock('./folder', () => ({
  loadStorageTarget: () => folder.target,
  ensureFolderPermission: async () => folder.root,
  sessionFolderName: (title: string, id: string) => `${title}-${id}`,
  readSessionFile: async () => null,
  writeSessionFile: async (_root: unknown, dir: string, name: string) => {
    folder.written.push(`${dir}/${name}`);
  },
  FolderAppender: class {
    async append(blob: Blob) {
      if (folder.appended.length >= folder.failAfter) throw new Error('NotAllowedError');
      folder.appended.push(await blob.text());
    }
    async close() {}
  },
}));

vi.mock('./sessions', () => ({
  appendEncryptedBlob: async (_id: string, _blob: Blob, index: number) => {
    opfs.chunks.push(index);
  },
  assembleRecording: async () => new Blob([]),
  readEncryptedFile: async () => {
    throw new Error('missing');
  },
  writeEncryptedFile: async (_id: string, name: string) => {
    opfs.files.push(name);
  },
  writeUtf8: async (_id: string, name: string) => {
    opfs.files.push(name);
  },
}));

const { NoteStorage, extensionFor, originalExtension } = await import('./note-storage');

function session(): SessionRecord {
  return {
    id: 'live-1', kind: 'live', status: 'recording', title: 'Standup', speakers: [], createdAt: 1,
    durationSec: 0, sourceName: 'mic', error: null, fileProgress: 0,
    snapshot: { matureText: '', immatureText: '', fullText: 'Hi.', matureCursorTime: 0, totalSentences: 0, srt: '', sentences: [] },
  };
}

beforeEach(() => {
  folder.target = 'folder';
  folder.root = { name: 'Notes' } as FileSystemDirectoryHandle;
  folder.appended = [];
  folder.failAfter = Infinity;
  folder.written = [];
  opfs.chunks = [];
  opfs.files = [];
});

describe('NoteStorage', () => {
  it('leaves notes in OPFS when the target is browser storage', async () => {
    folder.target = 'opfs';
    const notes: string[] = [];
    const s = session();
    await new NoteStorage((t) => notes.push(t)).prepare(s, 'Standup');
    expect(s.folderDir).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it('falls back to OPFS with a note when folder access is not granted', async () => {
    folder.root = null;
    const notes: string[] = [];
    const s = session();
    await new NoteStorage((t) => notes.push(t)).prepare(s, 'Standup');
    expect(s.folderDir).toBeUndefined();
    expect(notes[0]).toMatch(/browser storage/);
  });

  it('writes live chunks to the folder and switches to OPFS when a write fails', async () => {
    const notes: string[] = [];
    const storage = new NoteStorage((t) => notes.push(t));
    const s = session();
    await storage.prepare(s, 'Standup');
    expect(s.folderDir).toBe('Standup-live-1');
    folder.failAfter = 2;
    const sink = storage.liveSink(s);
    for (const part of ['a', 'b', 'c', 'd']) await sink.write(new Blob([part]), 'audio/webm');
    await sink.close();
    expect(folder.appended).toEqual(['a', 'b']);
    expect(opfs.chunks).toEqual([0, 1]);
    expect(notes.at(-1)).toMatch(/rest of this recording is kept in browser storage/);
  });

  it('writes transcript files to both OPFS and the folder', async () => {
    const storage = new NoteStorage(() => undefined);
    const s = session();
    await storage.prepare(s, 'Standup');
    await storage.saveText(s);
    expect(opfs.files).toEqual(['transcript.txt', 'captions.srt']);
    expect(folder.written).toEqual(['Standup-live-1/transcript.txt', 'Standup-live-1/captions.srt']);
  });

  it('saves the ZIP into the folder and reports the path', async () => {
    const storage = new NoteStorage(() => undefined);
    const s = session();
    await storage.prepare(s, 'Standup');
    expect(await storage.saveExport(s, 'Standup.zip', new Blob(['PK']))).toBe('Notes/Standup-live-1/Standup.zip');
    s.folderDir = undefined;
    expect(await storage.saveExport(s, 'Standup.zip', new Blob(['PK']))).toBeNull();
  });

  it('picks file extensions from the name or MIME type', () => {
    expect(originalExtension('Talk.MP4', 'video/mp4')).toBe('.mp4');
    expect(originalExtension('noext', 'audio/webm;codecs=opus')).toBe('.webm');
    expect(extensionFor('audio/mp4')).toBe('.m4a');
    expect(extensionFor('audio/ogg')).toBe('.ogg');
  });
});

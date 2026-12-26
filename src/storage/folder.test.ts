import { describe, expect, it } from 'bun:test';
import {
  FolderAppender,
  isSafeEntryName,
  loadStorageTarget,
  saveStorageTarget,
  sessionFolderName,
  STORAGE_TARGET_KEY,
  writeSessionFile,
} from './folder';

function memoryStore() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

/** Mimics Chrome: writes go to a swap buffer and become visible only on close. */
class MemFile {
  committed = new Uint8Array(0);
  opens: boolean[] = [];

  async createWritable(opts?: { keepExistingData?: boolean }) {
    this.opens.push(Boolean(opts?.keepExistingData));
    let swap = opts?.keepExistingData ? this.committed.slice() : new Uint8Array(0);
    const place = async (position: number, data: Blob | string) => {
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(await data.arrayBuffer());
      const next = new Uint8Array(Math.max(swap.length, position + bytes.length));
      next.set(swap);
      next.set(bytes, position);
      swap = next;
    };
    let cursor = 0;
    const sink = {
      write: async (chunk: Blob | string | { type: 'write'; position: number; data: Blob }) => {
        if (typeof chunk === 'object' && !(chunk instanceof Blob)) {
          await place(chunk.position, chunk.data);
          cursor = chunk.position + chunk.data.size;
        } else {
          await place(cursor, chunk);
          cursor = swap.length;
        }
      },
      close: async () => {
        this.committed = swap;
      },
      abort: async () => undefined,
    };
    const stream = new WritableStream<Uint8Array<ArrayBuffer>>({
      write: (chunk) => place(cursor, new Blob([chunk])).then(() => { cursor = swap.length; }),
      close: () => sink.close(),
    });
    return Object.assign(stream, { write: sink.write, close: sink.close, abort: sink.abort });
  }

  text(): string {
    return new TextDecoder().decode(this.committed);
  }
}

class MemDir {
  readonly dirs = new Map<string, MemDir>();
  readonly files = new Map<string, MemFile>();
  constructor(readonly name = 'root') {}

  async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
    let dir = this.dirs.get(name);
    if (!dir) {
      if (!opts?.create) throw new DOMException('missing', 'NotFoundError');
      dir = new MemDir(name);
      this.dirs.set(name, dir);
    }
    return dir;
  }

  async getFileHandle(name: string, opts?: { create?: boolean }) {
    let file = this.files.get(name);
    if (!file) {
      if (!opts?.create) throw new DOMException('missing', 'NotFoundError');
      file = new MemFile();
      this.files.set(name, file);
    }
    return file;
  }
}

const asRoot = (dir: MemDir) => dir as unknown as FileSystemDirectoryHandle;

describe('storage target setting', () => {
  it('defaults to OPFS and stores the folder choice', () => {
    const store = memoryStore();
    expect(loadStorageTarget(store)).toBe('opfs');
    saveStorageTarget('folder', store);
    expect(loadStorageTarget(store)).toBe('folder');
    store.setItem(STORAGE_TARGET_KEY, 'cloud');
    expect(loadStorageTarget(store)).toBe('opfs');
  });

  it('rejects unknown targets', () => {
    expect(() => saveStorageTarget('cloud' as never, memoryStore())).toThrow(/Unknown storage target/);
  });
});

describe('folder names', () => {
  it('builds a readable, collision-safe subfolder name', () => {
    expect(sessionFolderName('Board meeting: Q3/Q4 review', 'live-mbx12-abc123')).toBe('Board-meeting-Q3-Q4-review-abc123');
    expect(sessionFolderName('', 'live-1-zz9')).toBe('ve1zz9');
    expect(sessionFolderName('   ../../etc', 'file-1-aaaaaa')).toBe('etc-aaaaaa');
    expect(isSafeEntryName(sessionFolderName('x'.repeat(500), 'id-123456'))).toBe(true);
  });

  it('rejects path-like or empty entry names', () => {
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a\0b', 'x'.repeat(121)]) {
      expect(isSafeEntryName(bad)).toBe(false);
    }
    expect(isSafeEntryName('transcript.txt')).toBe(true);
  });
});

describe('folder writes', () => {
  it('writes text and blobs into the note subfolder', async () => {
    const root = new MemDir();
    await writeSessionFile(asRoot(root), 'note-1', 'transcript.txt', 'Hello.');
    await writeSessionFile(asRoot(root), 'note-1', 'notes.zip', new Blob(['PK']));
    const dir = root.dirs.get('note-1')!;
    expect(dir.files.get('transcript.txt')!.text()).toBe('Hello.');
    expect(dir.files.get('notes.zip')!.text()).toBe('PK');
  });

  it('refuses unsafe names', async () => {
    const root = new MemDir();
    await expect(writeSessionFile(asRoot(root), '..', 'a.txt', 'x')).rejects.toThrow(/Invalid folder name/);
    await expect(writeSessionFile(asRoot(root), 'ok', '../a.txt', 'x')).rejects.toThrow(/Invalid file name/);
  });

  it('appends chunks in order and commits every N chunks', async () => {
    const root = new MemDir();
    const appender = new FolderAppender(asRoot(root), 'live-1', 'recording.webm', 3);
    for (const part of ['a', 'b', 'c', 'd', 'e']) await appender.append(new Blob([part]));
    const file = root.dirs.get('live-1')!.files.get('recording.webm')!;
    expect(file.text()).toBe('abc');
    expect(file.opens).toEqual([false, true]);
    await appender.close();
    expect(file.text()).toBe('abcde');
  });

  it('keeps order when appends are not awaited', async () => {
    const root = new MemDir();
    const appender = new FolderAppender(asRoot(root), 'live-2', 'recording.webm', 2);
    const writes = ['1', '2', '3', '4', '5'].map((part) => appender.append(new Blob([part])));
    await Promise.all(writes);
    await appender.close();
    expect(root.dirs.get('live-2')!.files.get('recording.webm')!.text()).toBe('12345');
  });
});

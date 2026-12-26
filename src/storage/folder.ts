/**
 * Optional storage in a user-picked folder (File System Access API, Chromium only).
 * Files written here are plain, not encrypted. OPFS stays the default.
 */
export type StorageTarget = 'opfs' | 'folder';

export const STORAGE_TARGET_KEY = 'kewas.storageTarget';
const HANDLE_DB = 'kewas-storage-v1';
const HANDLE_STORE = 'handles';
const HANDLE_KEY = 'folder';

type PermissionMode = { mode: 'readwrite' };
type PermissionedHandle = FileSystemDirectoryHandle & {
  queryPermission?: (opts: PermissionMode) => Promise<PermissionState>;
  requestPermission?: (opts: PermissionMode) => Promise<PermissionState>;
};
type DirectoryPicker = (opts: { mode: 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;
type TargetStore = { getItem(key: string): string | null; setItem(key: string, value: string): void };

function defaultStore(): TargetStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function picker(): DirectoryPicker | null {
  const fn = (globalThis as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  return typeof fn === 'function' ? fn.bind(globalThis) : null;
}

export function folderSupported(): boolean {
  return picker() !== null;
}

export function loadStorageTarget(store: TargetStore | null = defaultStore()): StorageTarget {
  try {
    return store?.getItem(STORAGE_TARGET_KEY) === 'folder' ? 'folder' : 'opfs';
  } catch {
    return 'opfs';
  }
}

export function saveStorageTarget(target: StorageTarget, store: TargetStore | null = defaultStore()): void {
  if (target !== 'opfs' && target !== 'folder') throw new Error(`Unknown storage target ${String(target)}`);
  store?.setItem(STORAGE_TARGET_KEY, target);
}

/** Folder name for one note: readable title plus an id suffix so renames and repeats never collide. */
export function sessionFolderName(title: string, id: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[^\w\s-]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  const suffix = id.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'note';
  return slug ? `${slug}-${suffix}` : suffix;
}

export function isSafeEntryName(name: string): boolean {
  return Boolean(name) && name.length <= 120 && !/[/\\\0]/.test(name) && name !== '.' && name !== '..';
}

function openHandles(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(HANDLE_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function handleTx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openHandles();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, mode);
      const req = fn(tx.objectStore(HANDLE_STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadFolderHandle(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const handle = await handleTx('readonly', (store) => store.get(HANDLE_KEY));
    return handle && typeof handle === 'object' && (handle as FileSystemHandle).kind === 'directory'
      ? handle as FileSystemDirectoryHandle
      : null;
  } catch {
    return null;
  }
}

/** Must run inside a click handler: Chrome only shows the picker with user activation. */
export async function pickFolder(): Promise<FileSystemDirectoryHandle> {
  const show = picker();
  if (!show) throw new Error('This browser cannot save to a folder. Use Chrome or Edge, or keep browser storage.');
  const handle = await show({ mode: 'readwrite', id: 'kewas' });
  await handleTx('readwrite', (store) => store.put(handle, HANDLE_KEY));
  return handle;
}

export async function forgetFolder(): Promise<void> {
  await handleTx('readwrite', (store) => store.delete(HANDLE_KEY));
}

/**
 * Returns the folder when it is writable. With `prompt`, asks Chrome for access again,
 * which only works during a user gesture such as Start capture.
 */
export async function ensureFolderPermission(prompt = false): Promise<FileSystemDirectoryHandle | null> {
  const handle = await loadFolderHandle() as PermissionedHandle | null;
  if (!handle) return null;
  const mode: PermissionMode = { mode: 'readwrite' };
  try {
    let state = handle.queryPermission ? await handle.queryPermission(mode) : 'granted';
    if (state !== 'granted' && prompt && handle.requestPermission) state = await handle.requestPermission(mode);
    return state === 'granted' ? handle : null;
  } catch {
    return null;
  }
}

async function sessionDirectory(root: FileSystemDirectoryHandle, dirName: string): Promise<FileSystemDirectoryHandle> {
  if (!isSafeEntryName(dirName)) throw new Error('Invalid folder name for this note.');
  return root.getDirectoryHandle(dirName, { create: true });
}

export async function writeSessionFile(
  root: FileSystemDirectoryHandle,
  dirName: string,
  name: string,
  data: Blob | string,
): Promise<void> {
  if (!isSafeEntryName(name)) throw new Error('Invalid file name.');
  const dir = await sessionDirectory(root, dirName);
  const file = await dir.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  try {
    if (typeof data === 'string') await writable.write(data);
    else await data.stream().pipeTo(writable);
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
  if (typeof data === 'string') await writable.close();
}

export async function readSessionFile(root: FileSystemDirectoryHandle, dirName: string, name: string): Promise<File | null> {
  try {
    const dir = await root.getDirectoryHandle(dirName);
    return await (await dir.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

/**
 * Appends recorder chunks to one file. Chrome commits a writable only on close, so the stream is
 * closed and reopened (keeping data) every `commitEvery` chunks to bound loss after a crash.
 */
export class FolderAppender {
  private writable: FileSystemWritableFileStream | null = null;
  private handle: FileSystemFileHandle | null = null;
  private position = 0;
  private sinceCommit = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly root: FileSystemDirectoryHandle,
    private readonly dirName: string,
    private readonly name: string,
    private readonly commitEvery = 30,
  ) {}

  append(blob: Blob): Promise<void> {
    const run = this.queue.then(() => this.write(blob));
    this.queue = run.catch(() => undefined);
    return run;
  }

  async close(): Promise<void> {
    await this.queue;
    await this.commit();
  }

  private async write(blob: Blob): Promise<void> {
    if (!this.writable) await this.open();
    await this.writable!.write({ type: 'write', position: this.position, data: blob });
    this.position += blob.size;
    this.sinceCommit += 1;
    if (this.sinceCommit >= this.commitEvery) await this.commit();
  }

  private async open(): Promise<void> {
    if (!isSafeEntryName(this.name)) throw new Error('Invalid file name.');
    if (!this.handle) {
      const dir = await sessionDirectory(this.root, this.dirName);
      this.handle = await dir.getFileHandle(this.name, { create: true });
      this.position = 0;
      this.writable = await this.handle.createWritable({ keepExistingData: false });
      return;
    }
    this.writable = await this.handle.createWritable({ keepExistingData: true });
  }

  private async commit(): Promise<void> {
    const writable = this.writable;
    this.writable = null;
    this.sinceCommit = 0;
    if (writable) await writable.close();
  }
}

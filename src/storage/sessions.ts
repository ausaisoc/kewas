import { decryptChunk, deleteSessionKey, encryptChunk, getOrCreateSessionKey } from './crypto';
import type { MergerSnapshot, SessionKind, SessionRecord, SessionStatus } from '../types';

const ROOT_DIR = 'kewas-sessions';
const META_DB = 'kewas-sessions-v1';
const META_STORE = 'sessions';
const MAX_DURATION_SEC = 2 * 60 * 60;
export const HISTORY_KEY = 'kewas.history';
export const HISTORY_OPEN_KEY = 'kewas.history.open';

export type HistoryStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function defaultHistoryStore(): HistoryStore | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function normalizeRecord(value: unknown): SessionRecord | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<SessionRecord>;
  if (typeof row.id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(row.id)) return null;
  const snapshot = row.snapshot && typeof row.snapshot === 'object' ? row.snapshot : emptySnapshot();
  return {
    id: row.id,
    edited: row.edited === true,
    kind: row.kind === 'file' ? 'file' : 'live',
    status: (row.status as SessionRecord['status']) || 'ready',
    title: typeof row.title === 'string' && row.title ? row.title : 'Note',
    location: typeof row.location === 'string' ? row.location : '',
    liveNotes: Array.isArray(row.liveNotes) ? row.liveNotes.filter(s=>typeof s==='string') : [],
    wrapUp: typeof row.wrapUp === 'string' ? row.wrapUp : '',
    speakers: Array.isArray(row.speakers)
      ? row.speakers.filter((name): name is string => typeof name === 'string' && Boolean(name.trim())).map((name) => name.trim())
      : [],
    createdAt: Number(row.createdAt) || 0,
    durationSec: Number(row.durationSec) || 0,
    sourceName: typeof row.sourceName === 'string' ? row.sourceName : '',
    error: typeof row.error === 'string' ? row.error : null,
    snapshot: {
      ...emptySnapshot(),
      ...snapshot,
      fullText: typeof snapshot.fullText === 'string' ? snapshot.fullText : '',
    },
    fileProgress: Number(row.fileProgress) || 0,
    recordingMime: typeof row.recordingMime === 'string' ? row.recordingMime : undefined,
    folderDir: typeof row.folderDir === 'string' && row.folderDir ? row.folderDir : undefined,
  };
}

export const PREVIEW_CHARS = 200;

/** What `localStorage` keeps per note. The transcript itself lives in IndexedDB. */
export interface SessionIndexEntry {
  id: string;
  kind: SessionKind;
  status: SessionStatus;
  title: string;
  speakers: string[];
  createdAt: number;
  durationSec: number;
  sourceName: string;
  error: string | null;
  recordingMime?: string;
  folderDir?: string;
  preview: string;
}

export interface LocalHistory {
  index: SessionIndexEntry[];
  /** Rows written by older builds that still carry the full snapshot. */
  legacy: SessionRecord[];
}

export function previewText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1)}…` : flat;
}

export function toIndexEntry(record: SessionRecord): SessionIndexEntry {
  return {
    id: record.id,
    kind: record.kind,
    status: record.status,
    title: record.title,
    speakers: record.speakers,
    createdAt: record.createdAt,
    durationSec: record.durationSec,
    sourceName: record.sourceName,
    error: record.error,
    recordingMime: record.recordingMime,
    folderDir: record.folderDir,
    preview: previewText(record.snapshot.fullText),
  };
}

function fromIndexEntry(entry: SessionIndexEntry): SessionRecord {
  return normalizeRecord({ ...entry, snapshot: { ...emptySnapshot(), fullText: entry.preview } }) as SessionRecord;
}

function withIndexMeta(record: SessionRecord, entry: SessionIndexEntry): SessionRecord {
  return {
    ...record,
    status: entry.status,
    title: entry.title,
    speakers: entry.speakers,
    durationSec: entry.durationSec,
    error: entry.error,
    recordingMime: entry.recordingMime ?? record.recordingMime,
    folderDir: entry.folderDir ?? record.folderDir,
  };
}

export function readLocalHistory(store: HistoryStore | null = defaultHistoryStore()): LocalHistory {
  const empty: LocalHistory = { index: [], legacy: [] };
  if (!store) return empty;
  try {
    const raw = store.getItem(HISTORY_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return empty;
    const out: LocalHistory = { index: [], legacy: [] };
    for (const row of parsed) {
      const record = normalizeRecord(row);
      if (!record) continue;
      const { snapshot, preview } = row as { snapshot?: unknown; preview?: unknown };
      if (snapshot) out.legacy.push(record);
      else out.index.push({ ...toIndexEntry(record), preview: typeof preview === 'string' ? previewText(preview) : '' });
    }
    return out;
  } catch {
    return empty;
  }
}

export function writeLocalHistory(sessions: SessionRecord[], store: HistoryStore | null = defaultHistoryStore()): void {
  writeHistoryIndex(sessions.map(toIndexEntry), store);
}

function writeHistoryIndex(
  index: SessionIndexEntry[],
  store: HistoryStore | null = defaultHistoryStore(),
  legacy: SessionRecord[] = [],
): void {
  if (!store) return;
  try {
    store.setItem(HISTORY_KEY, JSON.stringify([...legacy, ...index]));
  } catch {
    /* quota */
  }
}

export interface MergeResult {
  sessions: SessionRecord[];
  /** Records whose best copy is not yet in IndexedDB (legacy migration or index-only rows). */
  toStore: SessionRecord[];
  /** Ids only known from the index, so the transcript is a preview until restored from OPFS. */
  previewOnly: string[];
}

/**
 * IndexedDB holds the full record. The index is written synchronously before IndexedDB on every
 * save, so its metadata (title, speakers, status) is at least as fresh and wins on conflict.
 */
export function mergeSessions(indexed: SessionRecord[], local: LocalHistory): MergeResult {
  const map = new Map(indexed.map((row) => [row.id, row]));
  const toStore = new Map<string, SessionRecord>();
  for (const row of local.legacy) {
    const prev = map.get(row.id);
    if (!prev || row.snapshot.fullText.length > prev.snapshot.fullText.length) {
      const next = prev ? { ...prev, snapshot: row.snapshot } : row;
      map.set(row.id, next);
      toStore.set(row.id, next);
    }
  }
  const previewOnly: string[] = [];
  for (const entry of local.index) {
    const prev = map.get(entry.id);
    if (prev) {
      map.set(entry.id, withIndexMeta(prev, entry));
      if (toStore.has(entry.id)) toStore.set(entry.id, map.get(entry.id) as SessionRecord);
    } else {
      map.set(entry.id, fromIndexEntry(entry));
      previewOnly.push(entry.id);
    }
  }
  return {
    sessions: [...map.values()].sort((a, b) => b.createdAt - a.createdAt),
    toStore: [...toStore.values()],
    previewOnly,
  };
}

export function rememberOpenNote(id: string | null, store: HistoryStore | null = defaultHistoryStore()): void {
  if (!store) return;
  try {
    if (id) store.setItem(HISTORY_OPEN_KEY, id);
    else store.setItem(HISTORY_OPEN_KEY, '');
  } catch {
    /* ignore */
  }
}

export function lastOpenNote(store: HistoryStore | null = defaultHistoryStore()): string | null {
  if (!store) return null;
  try {
    return store.getItem(HISTORY_OPEN_KEY) || null;
  } catch {
    return null;
  }
}

async function opfsRoot(): Promise<FileSystemDirectoryHandle> {
  if (!navigator.storage?.getDirectory) throw new Error('OPFS is not available');
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(ROOT_DIR, { create: true });
}

async function sessionDir(id: string, create = true): Promise<FileSystemDirectoryHandle> {
  const root = await opfsRoot();
  return root.getDirectoryHandle(id, { create });
}

function openMeta(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(META_DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(META_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let metaDb: Promise<IDBDatabase> | null = null;

function metaDbOnce(): Promise<IDBDatabase> {
  metaDb ??= openMeta().catch((error) => {
    metaDb = null;
    throw error;
  });
  return metaDb;
}

async function putRecords(records: SessionRecord[]): Promise<void> {
  if (!records.length) return;
  const db = await metaDbOnce();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(META_STORE, 'readwrite');
    const store = tx.objectStore(META_STORE);
    for (const record of records) store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function upsertHistoryIndex(record: SessionRecord, store: HistoryStore | null = defaultHistoryStore()): void {
  const { index, legacy } = readLocalHistory(store);
  const entry = toIndexEntry(record);
  const at = index.findIndex((row) => row.id === record.id);
  if (at >= 0) index[at] = entry;
  else index.push(entry);
  writeHistoryIndex(
    index.sort((a, b) => b.createdAt - a.createdAt),
    store,
    legacy.filter((row) => row.id !== record.id),
  );
}

export function dropFromHistoryIndex(id: string, store: HistoryStore | null = defaultHistoryStore()): void {
  const { index, legacy } = readLocalHistory(store);
  writeHistoryIndex(
    index.filter((entry) => entry.id !== id),
    store,
    legacy.filter((row) => row.id !== id),
  );
}

export async function persistSession(record: SessionRecord): Promise<void> {
  upsertHistoryIndex(record);
  try {
    await putRecords([record]);
  } catch {
    /* The index keeps the note listed; finished transcripts also have an OPFS transcript.txt. */
  }
}

async function readIndexedRecords(): Promise<SessionRecord[]> {
  const db = await metaDbOnce();
  const rows = await new Promise<unknown[]>((resolve, reject) => {
    const tx = db.transaction(META_STORE, 'readonly');
    const req = tx.objectStore(META_STORE).getAll();
    req.onsuccess = () => resolve(req.result as unknown[]);
    req.onerror = () => reject(req.error);
  });
  return rows.map(normalizeRecord).filter((row): row is SessionRecord => Boolean(row));
}

/** Loads notes and migrates older full-text `localStorage` rows into IndexedDB. */
export async function loadSessions(): Promise<SessionRecord[]> {
  const local = readLocalHistory();
  let indexed: SessionRecord[] = [];
  let dbReady = true;
  try {
    indexed = await readIndexedRecords();
  } catch {
    dbReady = false;
  }
  const merged = mergeSessions(indexed, local);
  const restored = new Map(merged.toStore.map((row) => [row.id, row]));
  for (const id of merged.previewOnly) {
    const row = merged.sessions.find((session) => session.id === id);
    if (!row) continue;
    try {
      const text = await readUtf8(id, 'transcript.txt');
      if (text.length > row.snapshot.fullText.length) row.snapshot = { ...row.snapshot, fullText: text };
      restored.set(id, row);
    } catch {
      /* No backup in OPFS; keep the preview. */
    }
  }
  if (dbReady) {
    try {
      await putRecords([...restored.values()]);
    } catch {
      dbReady = false;
    }
  }
  if (dbReady || !local.legacy.length) writeLocalHistory(merged.sessions);
  return merged.sessions;
}

export async function deleteSession(id: string): Promise<void> {
  dropFromHistoryIndex(id);
  if (lastOpenNote() === id) rememberOpenNote(null);
  try {
    const db = await metaDbOnce();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* IndexedDB may be unavailable; local history already dropped the note. */
  }
  try {
    const root = await opfsRoot();
    await root.removeEntry(id, { recursive: true });
  } catch {
    // Directory may already be gone.
  }
  await deleteSessionKey(id);
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    return Boolean(await navigator.storage?.persist?.());
  } catch {
    return false;
  }
}

export async function assertQuota(neededBytes: number): Promise<void> {
  const estimate = await navigator.storage?.estimate?.();
  if (!estimate?.quota) return;
  const remaining = estimate.quota - (estimate.usage ?? 0);
  if (remaining < neededBytes + 32 * 1024 * 1024) {
    throw new Error('Not enough local storage for a two-hour session. Free space or export/delete old notes.');
  }
}

export function emptySnapshot(): MergerSnapshot {
  return {
    matureText: '',
    immatureText: '',
    fullText: '',
    matureCursorTime: 0,
    totalSentences: 0,
    srt: '',
    sentences: [],
  };
}

export function parseSpeakers(raw: string): string[] {
  return raw.split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
}

export function createSession(kind: SessionKind, sourceName: string, speakers: string[] = []): SessionRecord {
  const id = `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    kind,
    status: 'idle',
    title: sourceName,
    speakers: parseSpeakers(speakers.join('\n')),
    createdAt: Date.now(),
    durationSec: 0,
    sourceName,
    error: null,
    snapshot: emptySnapshot(),
    fileProgress: 0,
  };
}

export async function appendEncryptedBlob(sessionId: string, blob: Blob, index: number): Promise<void> {
  const key = await getOrCreateSessionKey(sessionId);
  const packed = await encryptChunk(key, await blob.arrayBuffer());
  const dir = await sessionDir(sessionId);
  const handle = await dir.getFileHandle(`chunk-${String(index).padStart(6, '0')}.bin`, { create: true });
  const writable = await handle.createWritable();
  await writable.write(packed);
  await writable.close();
}

export async function writeEncryptedFile(sessionId: string, name: string, data: Blob | ArrayBuffer): Promise<void> {
  const key = await getOrCreateSessionKey(sessionId);
  const buffer = data instanceof Blob ? await data.arrayBuffer() : data;
  const packed = await encryptChunk(key, buffer);
  const dir = await sessionDir(sessionId);
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(packed);
  await writable.close();
}

export async function readEncryptedFile(sessionId: string, name: string): Promise<ArrayBuffer> {
  const key = await getOrCreateSessionKey(sessionId);
  const dir = await sessionDir(sessionId, false);
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  return decryptChunk(key, await file.arrayBuffer());
}

export async function listChunkNames(sessionId: string): Promise<string[]> {
  const dir = await sessionDir(sessionId, false);
  const names: string[] = [];
  for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
    if (handle.kind === 'file' && name.startsWith('chunk-')) names.push(name);
  }
  return names.sort();
}

export async function assembleRecording(sessionId: string, mimeType: string): Promise<Blob> {
  const key = await getOrCreateSessionKey(sessionId);
  const names = await listChunkNames(sessionId);
  const parts: Blob[] = [];
  for (const name of names) {
    const dir = await sessionDir(sessionId, false);
    const file = await (await dir.getFileHandle(name)).getFile();
    const plain = await decryptChunk(key, await file.arrayBuffer());
    parts.push(new Blob([plain]));
  }
  return new Blob(parts, { type: mimeType });
}

export async function writeUtf8(sessionId: string, name: string, text: string): Promise<void> {
  await writeEncryptedFile(sessionId, name, new TextEncoder().encode(text).buffer);
}

export async function readUtf8(sessionId: string, name: string): Promise<string> {
  return new TextDecoder().decode(await readEncryptedFile(sessionId, name));
}

export { MAX_DURATION_SEC };

const IN_FLIGHT: SessionStatus[] = ['recording', 'decoding', 'transcribing', 'finalizing', 'paused'];

export function recoverInterrupted(sessions: SessionRecord[]): SessionRecord[] {
  return sessions.map((session) => {
    if (!IN_FLIGHT.includes(session.status)) return session;
    const hasText = Boolean(session.snapshot.fullText.trim());
    return {
      ...session,
      status: hasText ? 'ready' : 'error',
      error: hasText
        ? 'Recovered after a browser interruption. Review the transcript before export.'
        : 'This session was interrupted before a transcript was saved.',
    };
  });
}

export function asStatus(value: SessionStatus): SessionStatus {
  return value;
}

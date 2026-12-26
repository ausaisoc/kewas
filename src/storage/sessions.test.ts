import { describe, expect, it } from 'bun:test';
import {
  dropFromHistoryIndex,
  emptySnapshot,
  HISTORY_KEY,
  mergeSessions,
  parseSpeakers,
  PREVIEW_CHARS,
  previewText,
  readLocalHistory,
  recoverInterrupted,
  toIndexEntry,
  upsertHistoryIndex,
  writeLocalHistory,
} from './sessions';
import type { SessionRecord } from '../types';

function session(status: SessionRecord['status'], text = '', id = 'live-1'): SessionRecord {
  return {
    id,
    kind: 'live',
    status,
    title: 'Live',
    speakers: [],
    createdAt: 1,
    durationSec: 12,
    sourceName: 'mic',
    error: null,
    snapshot: { ...emptySnapshot(), fullText: text },
    fileProgress: 0,
  };
}

function memoryStore() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe('crash recovery', () => {
  it('promotes interrupted sessions with text to ready', () => {
    const [recovered] = recoverInterrupted([session('recording', 'Hello.')]);
    expect(recovered.status).toBe('ready');
    expect(recovered.error).toMatch(/interrupt/i);
  });

  it('marks empty interrupted sessions as errors', () => {
    const [recovered] = recoverInterrupted([session('transcribing')]);
    expect(recovered.status).toBe('error');
  });

  it('leaves finished sessions alone', () => {
    const [ready] = recoverInterrupted([session('ready', 'Done.')]);
    expect(ready.status).toBe('ready');
    expect(ready.error).toBeNull();
  });
});

function twoHourTranscript(): string {
  const words: string[] = [];
  for (let i = 0; i < 150 * 120; i++) words.push(`word${i % 97}`);
  return words.join(' ');
}

describe('local history index', () => {
  it('keeps only a small index in localStorage for a two-hour transcript', () => {
    const store = memoryStore();
    const note = session('ready', twoHourTranscript(), 'live-long');
    note.speakers = ['Alice Chen', 'Bob Smith'];
    note.snapshot.sentences = Array.from({ length: 1500 }, (_, i) => ({
      id: `s${i}`, text: 'Sentence.', startTime: i * 4.8, endTime: i * 4.8 + 4,
    }));
    writeLocalHistory([note], store);
    const raw = store.getItem(HISTORY_KEY) ?? '';
    expect(raw.length).toBeLessThan(1024);
    expect(raw).not.toContain('sentences');
    const { index, legacy } = readLocalHistory(store);
    expect(legacy).toEqual([]);
    expect(index[0]).toMatchObject({ id: 'live-long', title: 'Live', speakers: ['Alice Chen', 'Bob Smith'] });
    expect(index[0].preview.length).toBeLessThanOrEqual(PREVIEW_CHARS);
  });

  it('migrates legacy full rows into IndexedDB without losing text', () => {
    const store = memoryStore();
    const full = 'Full legacy transcript that only lives in localStorage.';
    store.setItem(HISTORY_KEY, JSON.stringify([session('ready', full, 'old-1')]));
    const local = readLocalHistory(store);
    expect(local.legacy.map((row) => row.id)).toEqual(['old-1']);
    const merged = mergeSessions([], local);
    expect(merged.sessions[0].snapshot.fullText).toBe(full);
    expect(merged.toStore.map((row) => row.snapshot.fullText)).toEqual([full]);
    writeLocalHistory(merged.sessions, store);
    const after = readLocalHistory(store);
    expect(after.legacy).toEqual([]);
    expect(after.index[0].preview).toBe(full);
  });

  it('keeps the longer transcript and does not rewrite IndexedDB when it is already newer', () => {
    const indexed = session('ready', 'Hi there, longer copy.', 'n1');
    const legacyShort = session('ready', 'Hi', 'n1');
    const merged = mergeSessions([indexed], { index: [], legacy: [legacyShort] });
    expect(merged.sessions[0].snapshot.fullText).toBe('Hi there, longer copy.');
    expect(merged.toStore).toEqual([]);
  });

  it('takes title, speakers and status from the index over IndexedDB', () => {
    const indexed = session('recording', 'Body text.', 'n1');
    const fresher = { ...session('ready', 'Body text.', 'n1'), title: 'Renamed', speakers: ['Ana'] };
    const merged = mergeSessions([indexed], { index: [toIndexEntry(fresher)], legacy: [] });
    expect(merged.sessions[0]).toMatchObject({ title: 'Renamed', speakers: ['Ana'], status: 'ready' });
    expect(merged.sessions[0].snapshot.fullText).toBe('Body text.');
    expect(merged.previewOnly).toEqual([]);
  });

  it('lists index-only notes as preview-only so the OPFS backup can restore them', () => {
    const entry = toIndexEntry(session('ready', 'Short preview.', 'lost-db'));
    const merged = mergeSessions([], { index: [entry], legacy: [] });
    expect(merged.previewOnly).toEqual(['lost-db']);
    expect(merged.sessions[0].snapshot.fullText).toBe('Short preview.');
  });

  it('upserts and drops index entries while leaving unmigrated legacy rows intact', () => {
    const store = memoryStore();
    store.setItem(HISTORY_KEY, JSON.stringify([session('ready', 'Legacy body.', 'old-1')]));
    upsertHistoryIndex(session('ready', 'New body.', 'new-1'), store);
    let local = readLocalHistory(store);
    expect(local.legacy.map((row) => row.id)).toEqual(['old-1']);
    expect(local.index.map((row) => row.id)).toEqual(['new-1']);
    dropFromHistoryIndex('new-1', store);
    local = readLocalHistory(store);
    expect(local.index).toEqual([]);
    expect(local.legacy[0].snapshot.fullText).toBe('Legacy body.');
  });

  it('ignores corrupt or malformed history', () => {
    const store = memoryStore();
    store.setItem(HISTORY_KEY, '{not json');
    expect(readLocalHistory(store)).toEqual({ index: [], legacy: [] });
    store.setItem(HISTORY_KEY, JSON.stringify({ id: 'x' }));
    expect(readLocalHistory(store)).toEqual({ index: [], legacy: [] });
    store.setItem(HISTORY_KEY, JSON.stringify([null, 3, { title: 'no id' }, { id: 'ok', preview: 42 }]));
    const { index } = readLocalHistory(store);
    expect(index.map((row) => row.id)).toEqual(['ok']);
    expect(index[0].preview).toBe('');
  });

  it('collapses whitespace and caps the preview length', () => {
    expect(previewText('  a\n\n[2:00]\n\n b  ')).toBe('a [2:00] b');
    expect(previewText('x'.repeat(500))).toHaveLength(PREVIEW_CHARS);
  });

  it('parses speakers one per line', () => {
    expect(parseSpeakers('Alice Chen\n\nBob Smith\n ')).toEqual(['Alice Chen', 'Bob Smith']);
  });
});

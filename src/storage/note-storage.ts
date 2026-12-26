import type { SessionRecord } from '../types';
import {
  ensureFolderPermission,
  FolderAppender,
  loadStorageTarget,
  readSessionFile,
  sessionFolderName,
  writeSessionFile,
} from './folder';
import {
  appendEncryptedBlob,
  assembleRecording,
  readEncryptedFile,
  writeEncryptedFile,
  writeUtf8,
} from './sessions';

export function extensionFor(mime: string): string {
  if (mime.includes('mp4')) return '.m4a';
  if (mime.includes('mpeg')) return '.mp3';
  if (mime.includes('ogg')) return '.ogg';
  return '.webm';
}

export function originalExtension(name: string, mime: string): string {
  const match = /\.[a-z0-9]{1,5}$/i.exec(name);
  return match ? match[0].toLowerCase() : extensionFor(mime);
}

export interface LiveSink {
  write(blob: Blob, mime: string): Promise<void>;
  close(): Promise<void>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Routes a note's audio and text to the user-picked folder when that target is active,
 * and to encrypted OPFS otherwise or whenever the folder stops being writable.
 */
export class NoteStorage {
  constructor(private readonly onNote: (text: string) => void) {}

  /** Call during a user gesture so Chrome can re-ask for folder access. */
  async prepare(session: SessionRecord, title: string): Promise<void> {
    if (loadStorageTarget() !== 'folder') return;
    const root = await ensureFolderPermission(true);
    if (!root) {
      this.onNote('Folder access is not granted, so this note is saved in browser storage. Choose the folder again in Config.');
      return;
    }
    session.folderDir = sessionFolderName(title, session.id);
    this.onNote(`Saving this note to ${root.name}/${session.folderDir}.`);
  }

  private async root(session: SessionRecord, prompt = false): Promise<FileSystemDirectoryHandle | null> {
    if (!session.folderDir) return null;
    return ensureFolderPermission(prompt);
  }

  liveSink(session: SessionRecord): LiveSink {
    let appender: FolderAppender | null = null;
    let useFolder = Boolean(session.folderDir);
    let index = 0;
    return {
      write: async (blob, mime) => {
        if (useFolder) {
          try {
            if (!appender) {
              const root = await this.root(session);
              if (!root) throw new Error('folder access was lost');
              appender = new FolderAppender(root, session.folderDir!, `recording${extensionFor(mime)}`);
            }
            await appender.append(blob);
            return;
          } catch (error) {
            useFolder = false;
            this.onNote(`Saving to the folder failed (${message(error)}). The rest of this recording is kept in browser storage.`);
          }
        }
        await appendEncryptedBlob(session.id, blob, index++);
      },
      close: async () => {
        try {
          await appender?.close();
        } catch (error) {
          this.onNote(`The folder copy of the recording may be incomplete (${message(error)}).`);
        }
      },
    };
  }

  async saveText(session: SessionRecord): Promise<void> {
    const { fullText, srt } = session.snapshot;
    await writeUtf8(session.id, 'transcript.txt', fullText);
    await writeUtf8(session.id, 'captions.srt', srt);
    const root = await this.root(session);
    if (!root) return;
    try {
      await writeSessionFile(root, session.folderDir!, 'transcript.txt', fullText);
      await writeSessionFile(root, session.folderDir!, 'captions.srt', srt);
    } catch (error) {
      this.onNote(`Transcript kept in browser storage; the folder copy failed (${message(error)}).`);
    }
  }

  async saveMp3(session: SessionRecord, mp3: Blob): Promise<void> {
    const root = await this.root(session);
    if (root) {
      try {
        await writeSessionFile(root, session.folderDir!, 'recording.mp3', mp3);
        return;
      } catch (error) {
        this.onNote(`MP3 kept in browser storage; the folder copy failed (${message(error)}).`);
      }
    }
    await writeEncryptedFile(session.id, 'note.mp3', mp3);
  }

  async loadMp3(session: SessionRecord): Promise<Blob | null> {
    const root = await this.root(session);
    const fromFolder = root ? await readSessionFile(root, session.folderDir!, 'recording.mp3') : null;
    if (fromFolder) return fromFolder;
    try {
      return new Blob([await readEncryptedFile(session.id, 'note.mp3')], { type: 'audio/mpeg' });
    } catch {
      return null;
    }
  }

  /** Folder part (if any) followed by OPFS chunks written after a folder fallback. */
  async loadRecording(session: SessionRecord, mime: string): Promise<Blob | null> {
    const parts: Blob[] = [];
    const root = await this.root(session);
    if (root) {
      const file = await readSessionFile(root, session.folderDir!, `recording${extensionFor(mime)}`);
      if (file) parts.push(file);
    }
    try {
      const chunks = await assembleRecording(session.id, mime);
      if (chunks.size) parts.push(chunks);
    } catch {
      /* no OPFS chunks for this note */
    }
    const blob = new Blob(parts, { type: mime });
    return blob.size ? blob : null;
  }

  /** Returns where the ZIP was saved, or null when the caller should download it instead. */
  async saveExport(session: SessionRecord, name: string, zip: Blob): Promise<string | null> {
    const root = await this.root(session, true);
    if (!root) return null;
    try {
      await writeSessionFile(root, session.folderDir!, name, zip);
      return `${root.name}/${session.folderDir}/${name}`;
    } catch (error) {
      this.onNote(`Could not save the ZIP to the folder (${message(error)}), so it was downloaded instead.`);
      return null;
    }
  }
}

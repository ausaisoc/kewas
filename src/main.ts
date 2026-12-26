import { MinutesPanel } from './workers/minutes';
import { readForButton } from './audio/playback';
import './sw-register';
import { webCredits } from './copyright';
import { KewasApp, formatClock } from './app';
import { lastOpenNote, rememberOpenNote } from './storage/sessions';
import { lengthMeta } from './export/transcript';
import { IS_EXTENSION, type SessionRecord } from './types';

const app = new KewasApp();
const rootEl = document.getElementById('app');
if (!rootEl) throw new Error('#app missing');
const root = rootEl;
let lastFocus: { id: string; start: number; end: number } | null = null;
let revealOpenedNote = false;
const minutes = IS_EXTENSION ? null : new MinutesPanel(app,activeSession);
let draftLocation = '';
let draftTitle = '';
let draftSpeakers = '';
let playbackUrl: string | null = null;
function releaseAudio() {
  root.querySelector('audio')?.pause();
  if (playbackUrl) URL.revokeObjectURL(playbackUrl);
  playbackUrl = null;
}
window.addEventListener('pagehide', releaseAudio);
function showPlayer(target: HTMLButtonElement | null) {
  return readForButton(root, target, id => app.playback(id), (button, audio) => {
    releaseAudio();
    const player = document.createElement('audio');
    player.controls = true;
    player.setAttribute('aria-label', 'Listen to the recording');
    player.src = playbackUrl = URL.createObjectURL(audio);
    button.replaceWith(player);
    player.focus();
  });
}

app.onChange = render;
bindPortal();
void app.boot().then(render).catch(() => {
  app.modelMessage = 'Kewas needs local storage and WebAssembly. Check browser permissions and reload.';
  renderFull();
});


function rememberDraft(): void {
  const title = root.querySelector('#next-title') as HTMLInputElement | null;
  const speakers = root.querySelector('#next-speakers') as HTMLTextAreaElement | null;
  if (title) draftTitle = title.value;
  if (speakers) draftSpeakers = speakers.value;
}

function rememberFocus(): void {
  rememberDraft();
  lastFocus = null;
  const el = document.activeElement as HTMLTextAreaElement | HTMLInputElement | null;
  if (el && el.id && 'selectionStart' in el) {
    lastFocus = { id: el.id, start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 };
  }
}

function restoreFocus(): void {
  if (!lastFocus) return;
  const el = document.getElementById(lastFocus.id) as HTMLTextAreaElement | HTMLInputElement | null;
  if (!el) return;
  el.focus();
  try {
    el.setSelectionRange(lastFocus.start, lastFocus.end);
  } catch {
    /* not all inputs support it */
  }
}

function noteIdFromHash(): string | null {
  const match = /^#note\/([a-zA-Z0-9_-]{1,96})$/.exec(location.hash);
  return match?.[1] ?? null;
}

function openNote(id: string | null): void {
  rememberOpenNote(id);
  const next = id ? `#note/${encodeURIComponent(id)}` : '#';
  if (location.hash !== next) history.replaceState(null, '', next === '#' ? location.pathname + location.search : next);
}

function activeSession(): SessionRecord | undefined {
  const live = app.liveSession();
  if (live) return live;
  const wanted = noteIdFromHash() || lastOpenNote();
  if (wanted) {
    const found = app.sessions.find((session) => session.id === wanted);
    if (found) return found;
  }
  return app.sessions[0];
}

function statusLabel(): { text: string; kind: 'ready' | 'live' | 'wait' | 'warn' } {
  if (app.liveSession()) return { text: 'Listening', kind: 'live' };
  if (app.modelOffered && !app.modelBusy && !app.modelReady) return { text: 'On this device', kind: 'wait' };
  if (app.modelReady) return { text: 'Ready', kind: 'ready' };
  if (/fail|error|missing|not present/i.test(app.modelMessage)) return { text: 'Needs setup', kind: 'warn' };
  return { text: 'Loading', kind: 'wait' };
}

function nearTranscriptBottom(el: HTMLTextAreaElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 72;
}

function followTranscript(el: HTMLTextAreaElement, force = false): void {
  if (force || nearTranscriptBottom(el)) el.scrollTop = el.scrollHeight;
}

function writeLiveTranscript(el: HTMLTextAreaElement, text: string): void {
  const pinned = nearTranscriptBottom(el);
  const focused = document.activeElement === el;
  if (focused && !pinned) return;
  if (el.value !== text) el.value = text;
  followTranscript(el, !focused || pinned);
}

function revealOpenedTranscript(): void {
  const stage = root.querySelector('.stage');
  const box = root.querySelector('.stage textarea:not(.speakers-box)') as HTMLTextAreaElement | null;
  if (box) box.scrollTop = 0;
  stage?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const FILE_WORKING: SessionRecord['status'][] = ['decoding', 'transcribing', 'paused', 'finalizing'];
let lastLayoutKey = '';

/** Everything that changes the portal's structure. Progress text is excluded on purpose. */
function layoutKey(active: SessionRecord | undefined, live: SessionRecord | undefined): string {
  return [
    active?.id ?? '',
    live?.id ?? '',
    app.tiny,
    app.modelReady,
    app.modelBusy,
    app.busy,
    app.modelMessage,
    app.storageNote,
    ...app.sessions.map((session) => `${session.id}:${session.status}:${session.error ?? ''}:${session.snapshot.fullText ? 1 : 0}`),
  ].join('|');
}

/** Updates clock, stage meta, transcript, and history row text while files transcribe. */
function updateFileProgress(active: SessionRecord | undefined): boolean {
  const working = app.sessions.filter((session) => FILE_WORKING.includes(session.status));
  if (!working.length || !root.querySelector('.portal')) return false;
  for (const session of working) {
    const meta = root.querySelector(`#row-meta-${CSS.escape(session.id)}`);
    if (meta) meta.textContent = rowMeta(session, lengthMeta(session.durationSec, session.snapshot.fullText));
    const preview = root.querySelector(`#row-preview-${CSS.escape(session.id)}`);
    if (preview) preview.textContent = previewText(session);
  }
  if (active && FILE_WORKING.includes(active.status)) {
    const clock = root.querySelector('#live-clock');
    if (clock) clock.textContent = formatClock(active.durationSec);
    const stageMeta = root.querySelector('#stage-meta');
    if (stageMeta) stageMeta.textContent = lengthMeta(active.durationSec, active.snapshot.fullText);
    const box = root.querySelector(`#t-${CSS.escape(active.id)}`) as HTMLTextAreaElement | null;
    if (box) writeLiveTranscript(box, active.snapshot.fullText);
  }
  return true;
}

function renderFull(): void {
  lastLayoutKey = '';
  render();
}

function writeStorageNote(): void {
  const note = root.querySelector<HTMLElement>('#storage-note');
  if (!note) return;
  if (note.textContent !== app.storageNote) note.textContent = app.storageNote;
  note.hidden = !app.storageNote;
}

function render(): void {
  minutes?.tick();
  const live = app.liveSession();
  const active = activeSession();
  if (live && root.querySelector('.is-live') && root.querySelector(`#t-${live.id}`) && root.querySelector('#live-clock') && root.querySelector('.portal')) {
    const clock = root.querySelector('#live-clock');
    if (clock) clock.textContent = formatClock(live.durationSec);
    const transcript = root.querySelector(`#t-${live.id}`) as HTMLTextAreaElement | null;
    if (transcript) writeLiveTranscript(transcript, live.snapshot.fullText);
    const meta = root.querySelector('#stage-meta');
    if (meta) meta.textContent = lengthMeta(live.durationSec, live.snapshot.fullText);
    const copy = root.querySelector<HTMLButtonElement>('#copy');
    if (copy) copy.disabled = !live.snapshot.fullText;
    writeStorageNote();
    return;
  }
  const key = layoutKey(active, live);
  if (key === lastLayoutKey && updateFileProgress(active)) return;
  lastLayoutKey = key;
  rememberFocus();
  releaseAudio();
  const status = statusLabel();
  const historyNotes = app.sessions.filter((session) => session.id !== live?.id);
  const working = app.sessions.some(s => FILE_WORKING.includes(s.status));
  const canStart = app.modelReady && !live && !app.busy && !working;
  const finished = active && ['ready','error'].includes(active.status);
  const canStop = Boolean(live);
  const chooser = IS_EXTENSION ? '' : `<label class="engine">Speech model
    <select id="engine" ${app.modelBusy || app.busy || live || working ? 'disabled' : ''}>
      <option value="tiny" ${app.tiny ? 'selected' : ''}>TinyASR · 35 MB</option>
      <option value="parakeet" ${!app.tiny ? 'selected' : ''}>Parakeet · 661 MB</option>
    </select></label>`;
  const canExport = Boolean(finished && (active.status === 'ready' || active.snapshot.fullText));
  const transcript = active?.snapshot.fullText ?? '';
  const viewingHistory = Boolean(active && !live);
  root.innerHTML = `
    <div class="portal${!app.modelReady && !app.sessions.length ? ' setup-only' : ''}">
      <header class="portal-top">
        <div>
          <h1><img src="./favicon.svg" alt="" width="38" height="38">Kewas</h1>
          <p>A recorder and notebook for spoken English.</p>
        </div>
        <div class="portal-nav">
          <span class="status-pill ${status.kind}" aria-live="polite">${escapeHtml(status.text)}</span>
          <a class="text-link" href="./config.html">Settings</a>
        </div>
      </header>
      ${minutes?.html()??''}

      ${!app.modelReady && (app.modelBusy || app.modelOffered) ? `
        <section class="set-up" aria-labelledby="speech-title">
          <div>
            <p class="edition">Browser edition &nbsp; / &nbsp; English</p>
            <h2 id="speech-title">${app.modelBusy ? 'Preparing the recorder' : 'Your voice notes stay with you.'}</h2>
            <p>Kewas writes down what you say. The work happens on this device. Kewas never sends your recording or transcript to the server.</p>
            ${chooser}
            <p class="size">${app.tiny ? 'TinyASR is the default. Its compact English model and speech detector download together.' : 'Parakeet is a larger English model. Allow extra time and storage for the first download.'}</p>
            <p class="setup-state" role="status">${escapeHtml(app.modelMessage)}</p>
          </div>
          ${app.modelBusy ? `<progress aria-label="Speech files verified" value="${app.modelProgress}" max="100"></progress>` :
            `<button type="button" class="primary" id="load-model">${app.modelProgress > 0 ? 'Resume setup' : app.tiny ? 'Load TinyASR' : 'Load Parakeet'}</button>`}
        </section>
        <ol class="guide">
          <li><b>Record</b>Speak into your microphone or open an audio file.</li>
          <li><b>Read</b>Listen back. Check the spelling of names and the dates you agreed on.</li>
          <li><b>Keep a copy</b>Download the recording, transcript and captions in one ZIP.</li>
        </ol>
      ` : `${app.modelReady ? chooser : ""}<p class="meta portal-msg" role="status">${escapeHtml(app.modelMessage)}</p>`}
      <p class="meta portal-msg" id="storage-note" role="status" ${app.storageNote ? '' : 'hidden'}>${escapeHtml(app.storageNote)}</p>

      <section class="capture-bar" aria-label="Live capture">
        <button type="button" class="record-btn ${live ? 'is-live' : 'primary'}" id="live-toggle" ${canStart || canStop ? '' : 'disabled'}>
          ${live ? 'Stop' : app.busy ? (working ? 'Finishing…' : 'Opening microphone…') : 'Start recording'}
        </button>
        <p class="clock" id="live-clock">${formatClock(live?.durationSec ?? active?.durationSec ?? 0)}</p>
        <input id="file" hidden type="file" accept="audio/*,video/mp4,video/webm,.mp3,.wav,.m4a,.ogg,.webm,.mp4" />
        <button type="button" class="secondary" id="upload" ${canStart ? '' : 'disabled'}>Open audio file</button>
      </section>
      ${!live && !working ? `
      <section class="next-take" aria-label="Next recording">
        <label class="field-label" for="next-title">Meeting title for the next recording or file</label>
        <input id="next-title" type="text" maxlength="180" placeholder="Untitled recording" value="${escapeHtml(draftTitle)}" />
        <label class="field-label" for="next-location">Location (optional)</label>
        <input id="next-location" type="text" maxlength="180" placeholder="Room, city or online" value="${escapeHtml(draftLocation)}" />
        <label class="field-label" for="next-speakers">Attendees (optional)</label>
        <textarea id="next-speakers" rows="2" maxlength="1024" placeholder="One name per line">${escapeHtml(draftSpeakers)}</textarea>
      </section>
      ` : ''}

      <section class="stage card" id="transcript-stage" aria-label="Transcript">
        ${active ? `
        <label class="sr-only" for="title-${active.id}">Recording title</label>
        <input class="stage-title" id="title-${active.id}" data-title="${active.id}" type="text" maxlength="180" placeholder="Recording title" value="${escapeHtml(active.title)}" />
        <p class="stage-label" id="stage-meta">${escapeHtml(lengthMeta(active.durationSec, transcript))}</p>
        ${active.error ? `<p class="stage-note" role="status">${escapeHtml(active.error)}</p>` : ''}
        <label class="field-label" for="location-${active.id}">Meeting location</label>
        <input class="meeting-place" id="location-${active.id}" maxlength="180" data-place="${active.id}" value="${escapeHtml(active.location||'')}" />
        <label class="field-label" for="speakers-${active.id}">Attendees · one name per line</label>
        <textarea class="speakers-box" id="speakers-${active.id}" data-speakers="${active.id}" rows="2" maxlength="1024" placeholder="One name per line">${escapeHtml((active.speakers || []).join('\n'))}</textarea>
        ` : `<p class="stage-label" id="stage-meta">Transcript</p>`}
        ${finished && active ? `<button class="secondary" data-listen="${active.id}">Listen back</button>` : ''}
        <label class="sr-only" for="${active ? `t-${active.id}` : 't-empty'}">Transcript</label>
        <textarea id="${active ? `t-${active.id}` : 't-empty'}" ${finished && active ? `data-edit="${active.id}"` : 'readonly'} placeholder="Start recording or open an audio file. The words will appear here.">${escapeHtml(transcript)}</textarea>
        ${live ? '<p class="meta">Live draft. Words may change when you stop.</p>' : ''}
        ${active?.status === 'finalizing' ? '<p class="meta" role="status">Saving audio and text…</p>' : ''}
        ${finished ? '<p class="meta">Edit the transcript here. Captions keep the original words and timing.</p>' : ''}
        <div class="actions">
          <button type="button" class="secondary" id="copy" ${transcript ? '' : 'disabled'}>Copy</button>
          <button type="button" class="primary" id="export" ${canExport && active ? '' : 'disabled'} ${active ? `data-id="${active.id}"` : ''}>Download ZIP</button>
          ${viewingHistory && finished && active ? `<button type="button" class="danger" data-delete="${active.id}">Delete</button>` : ''}
        </div>
      </section>

      ${minutes && active ? `<section class="meeting-review">
        <p id="changes"></p><button class="secondary" hidden id="apply-names">Apply matches to transcript</button>
        <button class="secondary" hidden id="wrap">Generate wrap-up</button>
        <div id="drafts"></div>
        <small>AI drafts can be wrong. Check names, figures and decisions against the recording.</small>
      </section>` : ''}
      <section class="notes-rail" aria-label="History">
        <h2>History</h2>
        ${historyNotes.length
          ? historyNotes.map((session) => noteRow(session, session.id === active?.id && !live)).join('')
          : '<p class="meta">Saved notes stay in this browser until you delete them.</p>'}
      </section>

      <footer class="footer">
        <p><a href="./config.html">Settings</a> · <a href="./PRIVACY.md">Privacy</a> · <a href="./THIRD_PARTY_NOTICES.md">Credits</a> · <a href="./licences.txt">Licences</a> · <a href="./audio-sources.zip">Audio library sources</a> · <a href="https://github.com/ausaisoc/kewas">Kewas source code</a>${IS_EXTENSION ? '' : ' · <a href="https://evanmorrison.com.au/writing/signals-that-matter/">Read the article</a>'}</p>
        <p><a href="https://github.com/dkaraush/tinyasr">TinyASR by dkaraush</a> (GPLv3 or later) is the default English recogniser. The optional model is NVIDIA Parakeet TDT 0.6B v2, licensed under CC BY 4.0. ONNX conversion by ysdede.</p>
        ${webCredits()}
      </footer>
    </div>
  `;
  minutes?.attach();
  if (revealOpenedNote && viewingHistory) {
    lastFocus = null;
    revealOpenedNote = false;
    requestAnimationFrame(() => revealOpenedTranscript());
  } else {
    restoreFocus();
  }
  if (live) {
    const liveBox = root.querySelector(`#t-${live.id}`) as HTMLTextAreaElement | null;
    if (liveBox) requestAnimationFrame(() => followTranscript(liveBox, true));
  }
}

function previewText(session: SessionRecord): string {
  const text = session.snapshot.fullText
    .split(/\r?\n/)
    .filter((line) => !/^\[[\d:]+\]$/.test(line.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return session.error || 'No transcript yet';
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}

function rowMeta(session: SessionRecord, words: string): string {
  return `${session.kind === 'live' ? 'Recorded' : 'File'} · ${session.status} · ${words}`;
}

function noteRow(session: SessionRecord, open: boolean): string {
  const words = lengthMeta(session.durationSec, session.snapshot.fullText);
  return `
    <article class="note-row ${open ? 'is-open' : ''}">
      <div class="note-main">
        <label class="sr-only" for="hist-title-${session.id}">Rename recording</label>
        <input class="note-title" id="hist-title-${session.id}" data-title="${session.id}" type="text" value="${escapeHtml(session.title)}" />
        <button type="button" class="note-open" data-open="${session.id}" ${open ? 'aria-current="true"' : ''}>
          <span class="meta" id="row-meta-${session.id}">${escapeHtml(rowMeta(session, words))}</span>
          <span class="note-preview" id="row-preview-${session.id}">${escapeHtml(previewText(session))}</span>
        </button>
      </div>
      <div class="actions">
        <button type="button" class="secondary" data-export="${session.id}" ${session.status === 'ready' || (session.status === 'error' && session.snapshot.fullText) ? '' : 'disabled'}>ZIP</button>
        <button type="button" class="danger" data-delete="${session.id}" ${FILE_WORKING.includes(session.status) ? 'disabled' : ''}>Delete</button>
      </div>
    </article>
  `;
}

function bindPortal(): void {
  root.addEventListener('change', event => {
    if (event.target instanceof HTMLSelectElement && event.target.id === 'engine') {
      rememberDraft();
      app.selectEngine(event.target.value === 'tiny');
    }
  });
  root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const listen = target.closest<HTMLButtonElement>('[data-listen]');
    if (listen) { void handle(showPlayer(listen)); return; }
    if (target.closest('#load-model')) {
      rememberDraft();
      void app.prepareModel();
      return;
    }
    const exportBtn = target.closest<HTMLElement>('[data-export], #export');
    if (exportBtn && !exportBtn.hasAttribute('disabled')) {
      event.preventDefault();
      event.stopPropagation();
      const id = exportBtn.dataset.export || exportBtn.dataset.id;
      if (id) void handle(app.exportSession(id));
      return;
    }
    const deleteBtn = target.closest<HTMLElement>('[data-delete]');
    if (deleteBtn?.dataset.delete) {
      event.preventDefault();
      event.stopPropagation();
      const id = deleteBtn.dataset.delete;
      if (deleteBtn.dataset.armed !== '1') {
        root.querySelectorAll<HTMLElement>('[data-delete][data-armed="1"]').forEach((btn) => {
          btn.dataset.armed = '0';
          btn.textContent = 'Delete';
        });
        deleteBtn.dataset.armed = '1';
        deleteBtn.textContent = 'Confirm';
        return;
      }
      void handle(app.remove(id)).then(() => {
        if (noteIdFromHash() === id || lastOpenNote() === id) openNote(app.sessions[0]?.id ?? null);
        renderFull();
      });
      return;
    }
    const openBtn = target.closest<HTMLElement>('[data-open]');
    if (openBtn?.dataset.open) {
      if (app.liveSession()) return;
      revealOpenedNote = true;
      openNote(openBtn.dataset.open);
      renderFull();
      return;
    }
    if (target.closest('#live-toggle')) {
      if (app.liveSession()) {
        void handle(app.stopLive()).then(() => {
          const done = app.sessions[0];
          if (done) {
            openNote(done.id);
            renderFull();
          }
        });
      } else {
        rememberDraft();
        void handle(app.startLive(undefined, {
          title: draftTitle, location:draftLocation,
          speakers: draftSpeakers.split(/\r?\n/).map((name) => name.trim()).filter(Boolean),
        })).then(() => {
          const live = app.liveSession();
          if (live) openNote(live.id);
        });
      }
      return;
    }
    if (target.closest('#upload')) {
      (root.querySelector('#file') as HTMLInputElement | null)?.click();
      return;
    }
    if (target.closest('#copy')) {
      const text = activeSession()?.snapshot.fullText || '';
      if (!text) return;
      void navigator.clipboard.writeText(text).then(() => {
        const btn = root.querySelector('#copy');
        if (btn) btn.textContent = 'Copied';
      }).catch((error: unknown) => {
        alert(error instanceof Error ? error.message : String(error));
      });
    }
  });
  root.addEventListener('input', (event) => {
    const field = event.target;
    if(field instanceof HTMLInputElement && field.id==='next-location')draftLocation=field.value;
    if(field instanceof HTMLInputElement && field.dataset.place){
      const note=activeSession();
      if(note && note.id===field.dataset.place)app.updateMeeting(note,{location:field.value});
    }
    if (field instanceof HTMLInputElement && field.id === 'next-title') {
      draftTitle = field.value;
      return;
    }
    if (field instanceof HTMLTextAreaElement && field.id === 'next-speakers') {
      draftSpeakers = field.value;
      return;
    }
    if (field instanceof HTMLInputElement && field.dataset.title) {
      app.editTitle(field.dataset.title, field.value);
      root.querySelectorAll<HTMLInputElement>(`[data-title="${field.dataset.title}"]`).forEach((el) => {
        if (el !== field) el.value = field.value;
      });
      return;
    }
    if (field instanceof HTMLTextAreaElement && field.dataset.speakers) {
      app.editSpeakers(field.dataset.speakers, field.value);
      minutes?.paint();
    }
  });
  root.addEventListener('change', (event) => {
    const field = event.target;
    if (field instanceof HTMLTextAreaElement && field.dataset.edit) {
      app.editTranscript(field.dataset.edit, field.value);
      minutes?.paint();
    }
    if (field instanceof HTMLInputElement && field.id === 'file' && field.files?.[0]) {
      void handle(app.enqueueFile(field.files[0],draftTitle,draftLocation,draftSpeakers)).then(() => {
        if (app.sessions[0]?.kind === 'file') {
          openNote(app.sessions[0].id);
          renderFull();
        }
      });
      field.value = '';
    }
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

async function handle(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    alert(error instanceof Error ? error.message : String(error));
  }
}

window.addEventListener('hashchange', () => renderFull());
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && app.liveSession()) {
    void handle(app.stopLive());
  }
});

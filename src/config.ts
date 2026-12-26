import { detectCapabilities } from './capability';
import { webCredits } from './copyright';
import { clearModelCache } from './models/cache';
import { folderSupported, loadFolderHandle, loadStorageTarget, pickFolder, saveStorageTarget } from './storage/folder';
import { loadModelSettings, saveModelSettings, type ModelSourceKind } from './models/settings';
import { assertHfRepo, assertHfRevision, parseCustomModelBase } from './models/validate';
import { IS_EXTENSION, KEWAS_VERSION, ONNX_VERSION, PARAKEET_VERSION } from './types';

declare const __KEWAS_EXTENSION__: boolean;

const rootEl = document.getElementById('config');
if (!rootEl) throw new Error('#config missing');
const root = rootEl;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function captureHref(): string {
  return IS_EXTENSION ? './index.html' : './';
}

async function listMics(): Promise<Array<{ id: string; label: string }>> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((device) => device.kind === 'audioinput')
    .map((device, index) => ({
      id: device.deviceId,
      label: device.label || `Microphone ${index + 1}`,
    }));
}

async function unlockMicLabels(): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  for (const track of stream.getTracks()) track.stop();
}

function sourceValue(form: HTMLFormElement): ModelSourceKind {
  const checked = form.querySelector<HTMLInputElement>('input[name="source"]:checked');
  return checked?.value === 'custom' ? 'custom' : 'huggingface';
}

function readForm(form: HTMLFormElement) {
  return {
    source: sourceValue(form),
    hfRepo: (form.elements.namedItem('hfRepo') as HTMLInputElement).value,
    hfRevision: (form.elements.namedItem('hfRevision') as HTMLInputElement).value,
    customBaseUrl: (form.elements.namedItem('customBaseUrl') as HTMLInputElement).value,
    preferredMicId: (form.elements.namedItem('preferredMicId') as HTMLSelectElement).value,
  };
}

function setStatus(message: string): void {
  const status = root.querySelector('#status');
  if (status) status.textContent = message;
}

function toggleFields(form: HTMLFormElement): void {
  const custom = sourceValue(form) === 'custom';
  root.querySelector('#hf-fields')?.toggleAttribute('hidden', custom);
  root.querySelector('#custom-fields')?.toggleAttribute('hidden', !custom);
}

async function render(): Promise<void> {
  const [settings, cap, mics, folder] = await Promise.all([
    loadModelSettings(),
    detectCapabilities(),
    listMics(),
    loadFolderHandle(),
  ]);
  const canFolder = folderSupported();
  const target = canFolder ? loadStorageTarget() : 'opfs';
  const folderName = folder?.name ?? '';
  const micOptions = [
    `<option value="">System default</option>`,
    ...mics.map((mic) => `<option value="${escapeHtml(mic.id)}" ${mic.id === settings.preferredMicId ? 'selected' : ''}>${escapeHtml(mic.label)}</option>`),
  ].join('');
  root.innerHTML = `
    <div class="app config-page">
      <header class="header">
        <div>
          <p class="eyebrow"><a href="${escapeHtml(captureHref())}">← Live capture</a></p>
          <h1>Recording settings</h1>
          <p>Choose your microphone and where to keep your notes.</p>
        </div>
      </header>

      <form id="form">
        <section class="card">
          <h2>Capture</h2>
          <label>Microphone
            <select id="preferredMicId" name="preferredMicId">${micOptions}</select>
          </label>
          <p class="meta">Chrome hides device names until the microphone has been used once on this origin.</p>
          <div class="actions">
            <button type="button" class="secondary" id="unlock-mics">List microphones</button>
          </div>
        </section>

        <section class="card" id="storage-card">
          <h2>Where notes are saved</h2>
          <fieldset>
            <legend>Storage target</legend>
            <label>
              <input type="radio" name="storageTarget" value="opfs" ${target === 'opfs' ? 'checked' : ''} />
              Browser storage on this device
            </label>
            <label>
              <input type="radio" name="storageTarget" value="folder" ${target === 'folder' ? 'checked' : ''} ${canFolder ? '' : 'disabled'} />
              Folder on this computer
            </label>
          </fieldset>
          ${canFolder ? `
          <div id="folder-fields" ${target === 'folder' ? '' : 'hidden'}>
            <p class="meta">Files in this folder are plain, not encrypted. Anyone with access to the folder can play the audio and read the transcripts.</p>
            <p class="meta" id="folder-name">${folderName ? `Folder: <strong>${escapeHtml(folderName)}</strong>` : 'No folder chosen yet.'}</p>
            <div class="actions">
              <button type="button" class="secondary" id="pick-folder">${folderName ? 'Change folder' : 'Choose folder'}</button>
            </div>
          </div>
          ` : '<p class="meta">This browser cannot save to a folder, so notes stay in browser storage. Chrome and Edge support folders.</p>'}
          <p class="meta">Each note gets its own subfolder with the recording, <code>transcript.txt</code>, <code>captions.srt</code>, and exported ZIPs. Live audio is written to disk as it records, so long sessions do not fill browser storage.</p>
        </section>

        <section class="card" ${IS_EXTENSION ? '' : 'hidden'}>
          <h2>Model source</h2>
          <p class="meta">${IS_EXTENSION
            ? 'Speech weights are downloaded on demand, hashed against the bundled manifest, and cached in this profile. No JavaScript is fetched from the network.'
            : 'This app gets the speech model from its own site.'}</p>
          <fieldset>
            <legend>Where to download pinned weights</legend>
            <label>
              <input type="radio" name="source" value="huggingface" ${settings.source === 'huggingface' ? 'checked' : ''} />
              Hugging Face (default pinned Parakeet repo)
            </label>
            <label>
              <input type="radio" name="source" value="custom" ${settings.source === 'custom' ? 'checked' : ''} />
              Local or private HTTP(S) server
            </label>
          </fieldset>
          <fieldset id="hf-fields" ${settings.source === 'custom' ? 'hidden' : ''}>
            <legend>Hugging Face</legend>
            <label>Repository
              <input id="hfRepo" name="hfRepo" spellcheck="false" autocomplete="off" value="${escapeHtml(settings.hfRepo)}" />
            </label>
            <label>Revision
              <input id="hfRevision" name="hfRevision" spellcheck="false" autocomplete="off" value="${escapeHtml(settings.hfRevision)}" />
            </label>
            <p class="meta">In the extension, Save asks Chrome for permission to that host and its file CDN. Files are SHA-256 checked before they are stored.</p>
          </fieldset>
          <fieldset id="custom-fields" ${settings.source === 'custom' ? '' : 'hidden'}>
            <legend>Local server</legend>
            <label>Base URL
              <input id="customBaseUrl" name="customBaseUrl" spellcheck="false" autocomplete="off" value="${escapeHtml(settings.customBaseUrl)}" placeholder="http://127.0.0.1:8080/models/" />
            </label>
            <p class="meta">Serve the same pinned filenames (<code>encoder-model.int8.onnx</code>, <code>decoder_joint-model.int8.onnx</code>, <code>vocab.txt</code>).</p>
          </fieldset>
        </section>

        <section class="card">
          <h2>This device</h2>
          <p class="meta">Kewas ${escapeHtml(KEWAS_VERSION)} · parakeet.js ${escapeHtml(PARAKEET_VERSION)} · ONNX Runtime ${escapeHtml(ONNX_VERSION)}</p>
          <p class="meta">Backend ${escapeHtml(cap.recommendedBackend)} · ${cap.hardwareConcurrency} threads · isolation ${cap.crossOriginIsolated ? 'on' : 'off'} · SIMD ${cap.simd ? 'on' : 'off'} · WebGPU ${cap.webgpu ? 'yes' : 'no'}</p>
          <ul class="notes">${cap.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul>
        </section>

        <p class="status" id="status" role="status"></p>
        <div class="actions">
          <button type="submit" class="primary">Save</button>
          <button type="button" class="secondary" id="clear">Clear cached models</button>
        </div>
      </form>
      <div class="actions">
        <a class="button-link" href="${escapeHtml(captureHref())}">Open recorder</a>
      </div>

      <section class="card">
        <h2>Privacy</h2>
        <p>Microphone audio, transcripts, and exports stay in this origin. Read the <a href="./PRIVACY.md">privacy policy</a>, <a href="./THREAT_MODEL.md">security notes</a>, and <a href="./THIRD_PARTY_NOTICES.md">notices</a>.</p>
      </section>
      ${IS_EXTENSION ? '' : `<footer class="footer">${webCredits()}</footer>`}
    </div>
  `;
  bind();
}

async function chooseFolder(): Promise<boolean> {
  try {
    await pickFolder();
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return false;
    setStatus(error instanceof Error ? error.message : String(error));
    return false;
  }
}

function bind(): void {
  const form = root.querySelector('#form') as HTMLFormElement | null;
  if (!form) return;
  form.addEventListener('change', () => toggleFields(form));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      const settings = readForm(form);
      try {
        if (settings.source === 'huggingface') {
          assertHfRepo(settings.hfRepo);
          assertHfRevision(settings.hfRevision);
        } else {
          parseCustomModelBase(settings.customBaseUrl);
        }
        // Literal define (not IS_EXTENSION) so the web build drops the chunk that names model hosts.
        if (__KEWAS_EXTENSION__) {
          const { requestHostPermission } = await import('../extension/config-permissions');
          await requestHostPermission(settings);
        }
        await saveModelSettings(settings);
        setStatus(IS_EXTENSION
          ? 'Saved. Open capture to download and verify weights if they are not cached yet.'
          : 'Saved on this origin.');
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
      }
    })();
  });
  const storageCard = root.querySelector('#storage-card');
  storageCard?.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement | null;
    if (input?.name !== 'storageTarget') return;
    event.stopPropagation();
    void (async () => {
      if (input.value === 'folder' && !(await loadFolderHandle())) {
        if (!(await chooseFolder())) {
          await render();
          setStatus('No folder chosen, so notes stay in browser storage.');
          return;
        }
      }
      saveStorageTarget(input.value === 'folder' ? 'folder' : 'opfs');
      await render();
      setStatus(input.value === 'folder'
        ? 'New notes are saved to the chosen folder.'
        : 'New notes are saved in browser storage.');
    })();
  });
  root.querySelector('#pick-folder')?.addEventListener('click', () => {
    void (async () => {
      if (await chooseFolder()) {
        saveStorageTarget('folder');
        await render();
        setStatus('Folder saved. New notes are written there.');
      }
    })();
  });
  root.querySelector('#clear')?.addEventListener('click', () => {
    const clear = IS_EXTENSION ? clearModelCache() : caches.delete('kewas-verified-speech-v1');
    void clear.then(() => setStatus('Speech files removed from this browser. Your notes are still here.'))
      .catch(() => setStatus('This browser could not clear the speech files.'));
  });
  root.querySelector('#unlock-mics')?.addEventListener('click', () => {
    void (async () => {
      try {
        await unlockMicLabels();
        await render();
        setStatus('Microphone list updated.');
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
      }
    })();
  });
}

void render().catch((error: unknown) => {
  root.textContent = error instanceof Error ? error.message : String(error);
});

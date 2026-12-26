import type { ModelSourceSettings } from '../src/models/settings';
import { customModelUrl, HF_HOST_PERMISSIONS, huggingFaceResolveUrl, originPattern } from './model-urls';

export async function requestHostPermission(settings: ModelSourceSettings): Promise<void> {
  const api = (globalThis as { chrome?: { permissions?: { request: (opts: { origins: string[] }) => Promise<boolean> } } }).chrome;
  if (!api?.permissions?.request) {
    throw new Error('Host permission can only be granted in the Chrome extension.');
  }
  if (settings.source === 'huggingface') {
    huggingFaceResolveUrl(settings.hfRepo, settings.hfRevision, 'vocab.txt');
    const granted = await api.permissions.request({ origins: HF_HOST_PERMISSIONS });
    if (!granted) throw new Error('Hugging Face permission is required to download weights.');
    return;
  }
  const sample = customModelUrl(settings.customBaseUrl, 'vocab.txt');
  const granted = await api.permissions.request({ origins: [originPattern(sample)] });
  if (!granted) throw new Error('Permission for that model server was not granted.');
}

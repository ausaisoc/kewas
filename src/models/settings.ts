export type ModelSourceKind = 'huggingface' | 'custom';

export interface ModelSourceSettings {
  source: ModelSourceKind;
  hfRepo: string;
  hfRevision: string;
  customBaseUrl: string;
  preferredMicId: string;
}

export const DEFAULT_MODEL_SETTINGS: ModelSourceSettings = {
  source: 'huggingface',
  hfRepo: 'ysdede/parakeet-tdt-0.6b-v2-onnx',
  hfRevision: 'main',
  customBaseUrl: 'http://127.0.0.1:8080/models/',
  preferredMicId: '',
};

const STORAGE_KEY = 'kewas.modelSource';

type StorageArea = {
  get: (keys: string | string[]) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function chromeLocal(): StorageArea | null {
  const api = (globalThis as { chrome?: { storage?: { local?: StorageArea } } }).chrome;
  return api?.storage?.local ?? null;
}

export function normalizeSettings(input: Partial<ModelSourceSettings> | undefined): ModelSourceSettings {
  const source = input?.source === 'custom' ? 'custom' : 'huggingface';
  return {
    source,
    hfRepo: (input?.hfRepo || DEFAULT_MODEL_SETTINGS.hfRepo).trim(),
    hfRevision: (input?.hfRevision || DEFAULT_MODEL_SETTINGS.hfRevision).trim(),
    customBaseUrl: (input?.customBaseUrl || DEFAULT_MODEL_SETTINGS.customBaseUrl).trim(),
    preferredMicId: (input?.preferredMicId || '').trim(),
  };
}

export async function loadModelSettings(): Promise<ModelSourceSettings> {
  const local = chromeLocal();
  if (local) {
    const stored = await local.get(STORAGE_KEY);
    return normalizeSettings(stored[STORAGE_KEY] as Partial<ModelSourceSettings> | undefined);
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return normalizeSettings(raw ? (JSON.parse(raw) as Partial<ModelSourceSettings>) : undefined);
  } catch {
    return { ...DEFAULT_MODEL_SETTINGS };
  }
}

export async function saveModelSettings(settings: ModelSourceSettings): Promise<void> {
  const next = normalizeSettings(settings);
  const local = chromeLocal();
  if (local) {
    await local.set({ [STORAGE_KEY]: next });
    return;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}

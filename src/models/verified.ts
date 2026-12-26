export const MODEL_VERIFIED_KEY = 'kewas.modelVerified';

export interface VerifiedModelFile {
  sha256: string;
  bytes: number;
  verifiedAt: number;
}

export type VerifiedModels = Record<string, VerifiedModelFile>;

type StorageArea = {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

function localArea(): StorageArea | null {
  return (globalThis as { chrome?: { storage?: { local?: StorageArea } } }).chrome?.storage?.local ?? null;
}

export function parseVerified(value: unknown): VerifiedModels {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: VerifiedModels = {};
  for (const [name, row] of Object.entries(value as Record<string, unknown>)) {
    if (!row || typeof row !== 'object') continue;
    const { sha256, bytes, verifiedAt } = row as Partial<VerifiedModelFile>;
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) continue;
    out[name] = { sha256, bytes: Number(bytes) || 0, verifiedAt: Number(verifiedAt) || 0 };
  }
  return out;
}

export function isVerified(models: VerifiedModels, filename: string, sha256: string): boolean {
  return models[filename]?.sha256 === sha256.toLowerCase();
}

export async function readVerified(): Promise<VerifiedModels> {
  const area = localArea();
  if (!area) return {};
  try {
    return parseVerified((await area.get(MODEL_VERIFIED_KEY))[MODEL_VERIFIED_KEY]);
  } catch {
    return {};
  }
}

export async function markVerified(filename: string, sha256: string, bytes: number): Promise<void> {
  const area = localArea();
  if (!area) return;
  const models = await readVerified();
  models[filename] = { sha256: sha256.toLowerCase(), bytes, verifiedAt: Date.now() };
  await area.set({ [MODEL_VERIFIED_KEY]: models });
}

export async function forgetVerified(filename?: string): Promise<void> {
  const area = localArea();
  if (!area) return;
  const models = filename ? await readVerified() : {};
  if (filename) delete models[filename];
  await area.set({ [MODEL_VERIFIED_KEY]: models });
}

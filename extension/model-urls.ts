import { assertHfRepo, assertHfRevision, assertModelFilename, isSafeModelFilename, parseCustomModelBase } from '../src/models/validate';

export { isSafeModelFilename };

export const HF_HOST_PERMISSIONS = [
  'https://huggingface.co/*',
  'https://*.huggingface.co/*',
  'https://hf.co/*',
  'https://*.hf.co/*',
  'https://*.xethub.hf.co/*',
];

export function huggingFaceResolveUrl(repo: string, revision: string, filename: string): string {
  const repoSafe = assertHfRepo(repo);
  const revisionSafe = assertHfRevision(revision);
  const name = assertModelFilename(filename);
  const revisionPath = revisionSafe.split('/').map(encodeURIComponent).join('/');
  return `https://huggingface.co/${repoSafe}/resolve/${revisionPath}/${encodeURIComponent(name)}`;
}

export function customModelUrl(base: string, filePath: string): string {
  const name = assertModelFilename(filePath);
  const parsed = parseCustomModelBase(base);
  const prefix = parsed.href.endsWith('/') ? parsed.href : `${parsed.href}/`;
  return new URL(name, prefix).href;
}

export function originPattern(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}/*`;
}

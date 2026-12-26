export function assertHfRepo(repo: string): string {
  const repoSafe = repo.trim().replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoSafe)) {
    throw new Error('Model repository must look like owner/name.');
  }
  return repoSafe;
}

export function assertHfRevision(revision: string): string {
  const value = revision.trim();
  if (!value || !/^[A-Za-z0-9._/-]+$/.test(value) || value.includes('..')) {
    throw new Error('Invalid model revision.');
  }
  return value;
}

export function assertModelFilename(filename: string): string {
  if (filename.includes('..')) throw new Error('Invalid model filename.');
  const name = filename.split(/[/\\]/).pop() || '';
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) {
    throw new Error('Invalid model filename.');
  }
  return name;
}

export function isSafeModelFilename(filename: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(filename) && !filename.includes('..');
}

export function parseCustomModelBase(base: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(base.includes('://') ? base : `https://${base}`);
  } catch {
    throw new Error('Custom model server URL is not valid.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Model server must use http: or https:.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Model server URL must not include credentials.');
  }
  return parsed;
}

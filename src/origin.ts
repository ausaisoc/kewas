function isAbsoluteUrl(path: string): boolean {
  return /^[a-zA-Z][a-zA-Z+\-.]*:/.test(path);
}

export function publicUrl(path: string): string {
  if (isAbsoluteUrl(path)) return path;
  const raw = (typeof __KEWAS_EXTENSION__ !== 'undefined' && __KEWAS_EXTENSION__ ? '/' : '/kewas/');
  const base = raw.endsWith('/') ? raw : `${raw}/`;
  const normalized = path.replace(/^\/+/, '');
  return `${base}${normalized}`;
}

/** Absolute same-origin URL. Resolve against the app root, including inside workers. */
export function absolutePublicUrl(path: string): string {
  if (isAbsoluteUrl(path)) return path;
  const rel = publicUrl(path);
  if (isAbsoluteUrl(rel)) return rel;
  const origin = typeof self !== 'undefined' && 'location' in self ? self.location.origin : '';
  return origin ? new URL(rel, origin).href : rel;
}

export async function fetchSameOrigin(path: string): Promise<Response> {
  const url = publicUrl(path);
  const base = (typeof __KEWAS_EXTENSION__ !== 'undefined' && __KEWAS_EXTENSION__ ? '/' : '/kewas/');
  if (!url.startsWith(base) && !url.startsWith(location.origin)) {
    throw new Error(`Blocked non-origin fetch: ${url}`);
  }
  return fetch(url, { credentials: 'same-origin', cache: 'force-cache' });
}

export function safeFileStem(name: string): string {
  const base = name.split(/[/\\]/).pop() || 'filenote';
  const stem = base
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return stem.slice(0, 80) || 'filenote';
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

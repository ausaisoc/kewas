function resolveUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

export function isSameOriginUrl(url: string, origin?: string, base?: string): boolean {
  if (url.startsWith('blob:') || url.startsWith('data:')) return true;
  const resolvedOrigin = origin ?? (typeof location !== 'undefined' ? location.origin : '');
  const resolvedBase = base ?? (typeof location !== 'undefined' ? location.href : resolvedOrigin);
  try {
    return new URL(url, resolvedBase || undefined).origin === resolvedOrigin;
  } catch {
    return false;
  }
}

export function installNetworkGuard(): void {
  if (typeof window === 'undefined' || (window as Window & { __kewasGuard?: boolean }).__kewasGuard) return;
  (window as Window & { __kewasGuard?: boolean }).__kewasGuard = true;
  const origin = location.origin;
  const originalFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = resolveUrl(input);
    if (!isSameOriginUrl(url, origin)) {
      return Promise.reject(new Error(`Blocked cross-origin request: ${url}`));
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;
  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, async?: boolean, username?: string | null, password?: string | null) {
    if (!isSameOriginUrl(String(url), origin)) {
      throw new Error(`Blocked cross-origin XHR: ${String(url)}`);
    }
    return originalOpen.call(this, method, url, async ?? true, username, password);
  } as typeof XMLHttpRequest.prototype.open;
}

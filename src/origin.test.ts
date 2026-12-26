import { stubGlobal, resetGlobals } from './test/globals';
import { describe, expect, it, vi } from 'bun:test';
import { fetchSameOrigin, safeFileStem } from './origin';

describe('origin helpers', () => {
  it('sanitizes download stems', () => {
    expect(safeFileStem('Client Meeting 12.mp3')).toBe('Client-Meeting-12');
    expect(safeFileStem('../../../etc/passwd')).toBe('passwd');
  });

  it('rejects constructing third-party URLs in fetchSameOrigin by only prefixing BASE_URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
    stubGlobal('fetch', fetchMock);
    await fetchSameOrigin('models/manifest.json');
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url.includes('huggingface')).toBe(false);
    expect(url.includes('github.com')).toBe(false);
    expect(url.endsWith('models/manifest.json')).toBe(true);
    expect(url.startsWith('/')).toBe(true);
    resetGlobals();
  });
});

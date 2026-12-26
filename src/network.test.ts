import { describe, expect, it } from 'bun:test';
import { isSameOriginUrl } from './network';

describe('network guard', () => {
  it('allows same-origin and blob URLs', () => {
    expect(isSameOriginUrl('/models/manifest.json', 'https://kewas.local', 'https://kewas.local/app/')).toBe(true);
    expect(isSameOriginUrl('https://kewas.local/ort/ort.wasm', 'https://kewas.local')).toBe(true);
    expect(isSameOriginUrl('blob:https://kewas.local/1', 'https://kewas.local')).toBe(true);
  });

  it('denies third-party hosts', () => {
    expect(isSameOriginUrl('https://huggingface.co/api', 'https://kewas.local')).toBe(false);
    expect(isSameOriginUrl('https://cdn.jsdelivr.net/npm/onnxruntime-web', 'https://kewas.local')).toBe(false);
    expect(isSameOriginUrl('https://api.github.com/repos/x', 'https://kewas.local')).toBe(false);
  });
});

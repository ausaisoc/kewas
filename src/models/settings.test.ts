import { describe, expect, it } from 'bun:test';
import { DEFAULT_MODEL_SETTINGS, normalizeSettings } from './settings';

describe('model source settings', () => {
  it('defaults to the pinned Hugging Face repo', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_MODEL_SETTINGS);
    expect(normalizeSettings({}).source).toBe('huggingface');
  });

  it('keeps a custom server URL', () => {
    const next = normalizeSettings({
      source: 'custom',
      customBaseUrl: 'http://127.0.0.1:9000/weights/',
    });
    expect(next.source).toBe('custom');
    expect(next.customBaseUrl).toBe('http://127.0.0.1:9000/weights/');
    expect(next.hfRepo).toBe(DEFAULT_MODEL_SETTINGS.hfRepo);
    expect(next.preferredMicId).toBe('');
  });

  it('keeps a preferred microphone id', () => {
    expect(normalizeSettings({ preferredMicId: 'mic-1' }).preferredMicId).toBe('mic-1');
  });
});

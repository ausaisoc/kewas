import { describe, expect, it } from 'bun:test';
import { assertHfRepo, assertHfRevision, parseCustomModelBase } from './validate';

describe('model coordinate validation', () => {
  it('accepts owner/name repos', () => {
    expect(assertHfRepo('ysdede/parakeet-tdt-0.6b-v2-onnx')).toBe('ysdede/parakeet-tdt-0.6b-v2-onnx');
  });

  it('rejects unsafe repos and revisions', () => {
    expect(() => assertHfRepo('https://evil.example/x')).toThrow(/owner\/name/);
    expect(() => assertHfRevision('../main')).toThrow(/revision/);
  });

  it('parses custom http bases and rejects credentials', () => {
    expect(parseCustomModelBase('http://127.0.0.1:8080/models').origin).toBe('http://127.0.0.1:8080');
    expect(() => parseCustomModelBase('file:///tmp')).toThrow(/http/);
    expect(() => parseCustomModelBase('https://user:pass@example.com/models')).toThrow(/credentials/);
  });
});

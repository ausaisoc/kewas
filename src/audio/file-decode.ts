/** 16 kHz mono. A compressed file is not this many bytes per second. */
const PCM_BYTES_PER_SEC = 16000;

export function sizeDurationHintSec(sizeBytes: number, maxSec: number): number {
  return Math.min(maxSec, Math.max(30, sizeBytes / PCM_BYTES_PER_SEC));
}

/**
 * Decide whether another decode window should be requested.
 * `hintSec` is ignored on purpose: byte size underestimates compressed audio.
 */
export function afterFileWindow(
  startSec: number,
  decodedSamples: number,
  windowSec: number,
  maxSec: number,
  sampleRate = 16000,
): { nextStartSec: number; action: 'continue' | 'done' | 'limit' } {
  if (decodedSamples <= 0) return { nextStartSec: startSec, action: 'done' };
  const nextStartSec = startSec + decodedSamples / sampleRate;
  const fullSamples = windowSec * sampleRate;
  if (decodedSamples < fullSamples - 0.25 * sampleRate) {
    return { nextStartSec, action: 'done' };
  }
  if (nextStartSec >= maxSec) return { nextStartSec, action: 'limit' };
  return { nextStartSec, action: 'continue' };
}

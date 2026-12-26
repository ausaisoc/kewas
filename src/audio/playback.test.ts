import {expect, it, vi} from 'bun:test';
import {readForButton} from './playback';

it('ignores a missing control and a note closed during playback setup', async () => {
  let present = true;
  const root = {contains: () => present} as unknown as HTMLElement;
  const button = {dataset:{listen:'one'}, disabled:false} as unknown as HTMLButtonElement;
  const mount = vi.fn();
  const read = vi.fn(async () => new Blob(['audio']));
  await readForButton(root, null, read, mount);
  expect(read).not.toHaveBeenCalled();
  const pending = readForButton(root, button, read, mount);
  present = false;
  await pending;
  expect(mount).not.toHaveBeenCalled();
  expect(button.disabled).toBe(false);
  present = true;
  await readForButton(root, button, read, mount);
  expect(mount).toHaveBeenCalledTimes(1);
});

/** Reading a saved recording may outlive its button when the note changes. */
export async function readForButton(
  root: HTMLElement, button: HTMLButtonElement | null, read: (id: string) => Promise<Blob>,
  mount: (button: HTMLButtonElement, audio: Blob) => void,
): Promise<void> {
  if (!button || !root.contains(button) || button.disabled) return;
  const id = button.dataset.listen;
  if (!id) return;
  button.disabled = true;
  try {
    const audio = await read(id);
    if (root.contains(button) && button.dataset.listen === id) mount(button, audio);
  } finally {
    button.disabled = false;
  }
}

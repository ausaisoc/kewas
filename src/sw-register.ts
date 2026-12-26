if (
  'serviceWorker' in navigator &&
  location.protocol !== 'chrome-extension:' &&
  !import.meta.env.DEV
) {
  window.addEventListener('load', () => {
    const scope = import.meta.env.BASE_URL || '/kewas/';
    navigator.serviceWorker.register(`${scope}sw.js`, { scope }).catch(() => undefined);
  });
}

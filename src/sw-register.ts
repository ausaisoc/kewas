if (
  'serviceWorker' in navigator &&
  location.protocol !== 'chrome-extension:' &&
  location.host !== '127.0.0.1:5174'
) {
  window.addEventListener('load', () => {
    const scope = '/kewas/';
    navigator.serviceWorker.register(`${scope}sw.js`, { scope }).catch(() => undefined);
  });
}

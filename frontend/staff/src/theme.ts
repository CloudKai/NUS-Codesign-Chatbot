/**
 * Apply the saved or preferred theme before React renders.
 *
 * The pilot's mount sends `script-src 'self'`, so the entry page cannot carry
 * an inline theme bootstrap: this module is the earliest hook the page has.
 * `real.tsx` imports it first, so it runs before the app tree is evaluated.
 */
const saved = (() => {
  try {
    return window.localStorage.getItem('cdesk-staff-theme');
  } catch {
    return null;
  }
})();

document.documentElement.dataset.theme =
  saved === 'dark' || saved === 'light'
    ? saved
    : window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';

export {};

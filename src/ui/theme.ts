/** Colour theme: 'light' | 'dark' forces one; null follows the system. Kept apart from the Settings page so startup does not load it. */
export const THEME_KEY = 'zincwork.theme';

export function applyTheme(t: string | null) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

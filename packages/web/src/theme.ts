/** Light or dark from the system setting, written as the `--nim-*` variables the editor bundle reads. */
import { getBaseThemeColors } from '@alran/runtime-source/editor/themes/palette';

function apply(isDark: boolean): void {
  const root = document.documentElement;
  root.classList.remove('dark-theme', 'light-theme');
  root.classList.add(isDark ? 'dark-theme' : 'light-theme');
  root.setAttribute('data-theme', isDark ? 'dark' : 'light');
  for (const [key, value] of Object.entries(getBaseThemeColors(isDark))) {
    if (value && !key.startsWith('terminal-')) root.style.setProperty(`--nim-${key}`, value);
  }
  root.style.colorScheme = isDark ? 'dark' : 'light';
}

export function initializeTheme(): void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  apply(query.matches);
  query.addEventListener('change', (event) => apply(event.matches));
}

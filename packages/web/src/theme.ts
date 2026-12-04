/** Light or dark, written as the `--nim-*` variables the editor bundle reads. Follows the system unless the member chose one. */
import { getBaseThemeColors } from '@alran/runtime-source/editor/themes/palette';

export type ThemeChoice = 'system' | 'light' | 'dark';

let choice: ThemeChoice = 'system';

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

function systemIsDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function initializeTheme(): void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  apply(query.matches);
  query.addEventListener('change', (event) => {
    if (choice === 'system') apply(event.matches);
  });
}

/** The member's saved preference (Settings); `system` follows the operating system again. */
export function setThemeChoice(next: ThemeChoice): void {
  choice = next;
  apply(next === 'system' ? systemIsDark() : next === 'dark');
}

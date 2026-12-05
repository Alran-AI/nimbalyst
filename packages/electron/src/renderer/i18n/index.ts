/**
 * UI strings. `t(key, vars)` returns the string for the browser's language (German for `de*`,
 * English otherwise), with `{name}` placeholders filled from `vars`. New UI text goes through here.
 */
import { en, type MessageKey } from './en';
import { de } from './de';

export type { MessageKey };
export type Locale = 'en' | 'de';

const CATALOGS: Record<Locale, Record<MessageKey, string>> = { en, de };

export function resolveLocale(language: string | null | undefined): Locale {
  return typeof language === 'string' && /^de\b/i.test(language) ? 'de' : 'en';
}

let current: Locale = resolveLocale(typeof navigator === 'undefined' ? null : navigator.language);

export function getLocale(): Locale {
  return current;
}

/** For tests and a future language setting. */
export function setLocale(locale: Locale): void {
  current = locale;
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const template = CATALOGS[current][key] ?? en[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

export const __catalogsForTests = CATALOGS;

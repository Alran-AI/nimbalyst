// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { __catalogsForTests, resolveLocale, setLocale, t } from '../index';

afterEach(() => setLocale('en'));

describe('i18n', () => {
  it('picks German for any de locale and English otherwise', () => {
    expect(resolveLocale('de-DE')).toBe('de');
    expect(resolveLocale('de')).toBe('de');
    expect(resolveLocale('en-US')).toBe('en');
    expect(resolveLocale('fr')).toBe('en');
    expect(resolveLocale(undefined)).toBe('en');
  });

  it('fills placeholders in the active language', () => {
    setLocale('de');
    expect(t('account.signOutFailed', { status: 502 })).toBe('Abmelden fehlgeschlagen (HTTP 502)');
    setLocale('en');
    expect(t('account.signOutFailed', { status: 502 })).toBe('Sign-out failed (HTTP 502)');
  });

  it('has every key in every catalog, with the same placeholders', () => {
    const { en, de } = __catalogsForTests;
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const key of Object.keys(en) as Array<keyof typeof en>) expect(vars(de[key])).toEqual(vars(en[key]));
  });
});

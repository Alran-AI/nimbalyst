import type { MessageKey } from './en';

/** German UI strings. No gendered forms: address the member directly or name the role neutrally. */
export const de: Record<MessageKey, string> = {
  'account.title': 'Konto',
  'account.description': 'Alran nutzt dein Konto der Ottili Platform. Projekte, Dateien, Chats und Einstellungen gehören zu diesem Konto und seiner Firma.',
  'account.loading': 'Konto wird geladen...',
  'account.signedOut': 'Diese Alran-Instanz ist mit keinem Konto der Ottili Platform verbunden.',
  'account.name': 'Name',
  'account.nameNotSet': 'Noch nicht gesetzt. Dein Name steht an Tracker-Einträgen und in geteilter Arbeit.',
  'account.namePlaceholder': 'Dein Name',
  'account.nameSave': 'Speichern',
  'account.nameSaving': 'Wird gespeichert...',
  'account.nameSaved': 'In deinem Ottili-Profil gespeichert.',
  'account.memberId': 'Mitglieds-ID',
  'account.company': 'Firma',
  'account.profileError': 'Dein Ottili-Profil konnte nicht gelesen werden: {error}',
  'account.signOut': 'Von der Ottili Platform abmelden',
  'account.signingOut': 'Wird abgemeldet...',
  'account.signOutFailed': 'Abmelden fehlgeschlagen (HTTP {status})',
};

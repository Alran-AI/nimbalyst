/** English UI strings. Every key here must exist in every other catalog (see i18n.test.ts). */
export const en = {
  'account.title': 'Account',
  'account.description': 'Alran uses your Ottili Platform account. Projects, files, chats and settings belong to this account and its company.',
  'account.loading': 'Loading account...',
  'account.signedOut': 'This Alran instance is not connected to an Ottili Platform account.',
  'account.name': 'Name',
  'account.nameNotSet': 'Not set yet. Your name appears on tracker items and in shared work.',
  'account.namePlaceholder': 'Your name',
  'account.nameSave': 'Save',
  'account.nameSaving': 'Saving...',
  'account.nameSaved': 'Saved in your Ottili profile.',
  'account.memberId': 'Member ID',
  'account.company': 'Company',
  'account.profileError': 'Your Ottili profile could not be read: {error}',
  'account.signOut': 'Sign out of Ottili Platform',
  'account.signingOut': 'Signing out...',
  'account.signOutFailed': 'Sign-out failed (HTTP {status})',
  'tracker.sync.label': 'Sync',
  'tracker.sync.synced': 'synced',
  'tracker.sync.pending': 'pending',
  'tracker.sync.local': 'local',
  'tracker.sync.localHint': 'Not shared: this project has no shared tracker yet. The item stays on this project.',
} as const;

export type MessageKey = keyof typeof en;

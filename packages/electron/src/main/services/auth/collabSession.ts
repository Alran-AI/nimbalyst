/**
 * Collaboration session of the Nimbalyst cloud (personal sync, teams, shared documents,
 * tracker sync, share links, device pairing).
 *
 * Alran runs on the Ottili Platform. The member is signed in to the Platform (see
 * `PlatformAccount.ts`), and there is no Nimbalyst collaboration server behind Alran: the
 * Platform is the system of record and Alran takes no code from the Nimbalyst collaboration
 * server. So there is never a collaboration session here. Every function reports that
 * absence (`false`, `null`, an empty list or a `no-session` outcome); none of them pretends a
 * sign-in, a token or a refresh succeeded. Callers already handle "not signed in to
 * collaboration" and skip their sync work, and the renderer hides the collaboration UI through
 * the `nimbalystCollab` capability flag (src/web/capabilities.ts).
 *
 * This replaces the Stytch client (StytchAuthService), which the Platform login superseded.
 */
import type { PersonalJwt, PersonalMemberId } from '@alran/runtime';
import type { PersonalRefreshFailureReason } from './personalJwtFailure';

/** A signed-in collaboration account. There are none; kept as the callers' type. */
export interface AccountInfo {
  personalOrgId: string;
  personalUserId: string | null;
  email: string | null;
  userName?: string;
  isSyncAccount: boolean;
  sessionStatus: 'active' | 'expired';
}

export type PersonalRefreshOutcome =
  | { ok: true }
  | { ok: false; reason: PersonalRefreshFailureReason; detail?: string };

export type AccountRefreshOutcome<TJwt extends string = string> =
  | { ok: true; jwt: TJwt }
  | { ok: false; reason: PersonalRefreshFailureReason; detail?: string };

/** Shape of a collaboration user as callers read it. Never present on the Platform. */
export interface CollabUser {
  user_id: string;
  emails: Array<{ email: string }>;
  name?: { first_name?: string; last_name?: string };
}

export interface CollabAuthState {
  isAuthenticated: boolean;
  user: CollabUser | null;
  orgId: null;
  personalOrgId: null;
  personalUserId: null;
}

const NO_SESSION = Object.freeze({ ok: false, reason: 'no-session' as const });

/** Whether a collaboration session exists. Always false on the Platform. */
export function isAuthenticated(): boolean {
  return false;
}

export function getAuthState(): CollabAuthState {
  return { isAuthenticated: false, user: null, orgId: null, personalOrgId: null, personalUserId: null };
}

/** The collaboration identity never changes, so the listener is never called. */
export function onAuthStateChange(_listener: (state: CollabAuthState) => void): () => void {
  return () => {};
}

export function getStytchUserId(): string | null {
  return null;
}

export function getUserEmail(): string | null {
  return null;
}

export function getPersonalOrgId(): string | null {
  return null;
}

export function getPersonalUserId(): PersonalMemberId | null {
  return null;
}

export async function resolvePersonalUserId(_serverUrl: string): Promise<PersonalMemberId | null> {
  return null;
}

export function getAccounts(): AccountInfo[] {
  return [];
}

export function getSyncAccount(): AccountInfo | null {
  return null;
}

export function getSessionToken(): string | null {
  return null;
}

export function getSessionTokenForAccount(_personalOrgId: string): string | null {
  return null;
}

export function getPersonalSessionJwt(): PersonalJwt | null {
  return null;
}

export function getPersonalSessionJwtForAccount(_personalOrgId: string): PersonalJwt | null {
  return null;
}

export async function refreshPersonalSessionDetailed(_serverUrl: string): Promise<PersonalRefreshOutcome> {
  return NO_SESSION;
}

export async function refreshPersonalSession(_serverUrl: string): Promise<boolean> {
  return false;
}

export async function refreshPersonalSessionForAccount(_personalOrgId: string): Promise<PersonalJwt | null> {
  return null;
}

/**
 * Callers store a token the collaboration server issued. Without a collaboration session no
 * such token exists, so a call here is a programming error and fails loudly.
 */
export function updateSessionToken(_token: string): never {
  throw new Error('No collaboration session on the Ottili Platform: there is no session token to update.');
}

export function updateSessionTokenForAccount(_personalOrgId: string, _token: string): never {
  throw new Error('No collaboration session on the Ottili Platform: there is no session token to update.');
}

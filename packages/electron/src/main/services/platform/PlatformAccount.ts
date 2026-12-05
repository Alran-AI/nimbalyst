/**
 * The member signed in to this Alran instance: the Ottili Platform member the web host
 * authenticated before it started the instance (one instance per member). Replaces the Stytch
 * account of the desktop app.
 */
import { platformJson, isPlatformConnected } from './platformClient';

export interface PlatformMember {
  subjectId: string;
  companyId: string;
  displayName: string | null;
}

export interface PlatformAccountState {
  signedIn: boolean;
  member: PlatformMember | null;
  /** Profile from the Platform (`GET /v2/profile`); null when it could not be read. */
  profile: { displayName: string | null; locale: string | null; timeZone: string | null } | null;
  /** Why the profile is missing, when it is. */
  profileError: string | null;
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;

/** The member from the web host (`ALRAN_HOST_IDENTITY`), or null outside the browser build. */
export function getPlatformMember(env: NodeJS.ProcessEnv = process.env): PlatformMember | null {
  const raw = env.ALRAN_HOST_IDENTITY;
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('ALRAN_HOST_IDENTITY is not valid JSON');
  }
  const { subjectId, companyId, displayName } = (parsed ?? {}) as Record<string, unknown>;
  if (typeof subjectId !== 'string' || !ID.test(subjectId) || typeof companyId !== 'string' || !ID.test(companyId)) {
    throw new Error('ALRAN_HOST_IDENTITY is malformed');
  }
  return { subjectId, companyId, displayName: typeof displayName === 'string' ? displayName : null };
}

interface ProfileWire {
  subject_id: string;
  display_name: string | null;
  locale: string | null;
  time_zone: string | null;
}

/**
 * The member's identity as other services read it synchronously (tracker authorship, settings):
 * the member from the web host plus the display name from the last profile this instance read or
 * wrote. The Platform has no email for a member, so there is none here.
 */
export interface PlatformIdentity {
  subjectId: string;
  companyId: string;
  displayName: string | null;
}

let lastDisplayName: { subjectId: string; value: string | null } | null = null;

export function getPlatformIdentity(env: NodeJS.ProcessEnv = process.env): PlatformIdentity | null {
  let member: PlatformMember | null;
  try {
    member = getPlatformMember(env);
  } catch {
    return null;
  }
  if (!member) return null;
  const known = lastDisplayName?.subjectId === member.subjectId ? lastDisplayName.value : null;
  return { subjectId: member.subjectId, companyId: member.companyId, displayName: known ?? member.displayName };
}

/** Reset between tests. */
export function __resetPlatformIdentityForTests(): void {
  lastDisplayName = null;
}

function toState(member: PlatformMember, profile: ProfileWire): PlatformAccountState {
  if (profile.subject_id && profile.subject_id !== member.subjectId) {
    // The gate only ever uses this member's session; a different subject is a broken door.
    throw new Error('The Platform answered for a different member');
  }
  const displayName = profile.display_name?.trim() ? profile.display_name.trim() : null;
  lastDisplayName = { subjectId: member.subjectId, value: displayName };
  return {
    signedIn: true,
    member,
    profile: { displayName, locale: profile.locale ?? null, timeZone: profile.time_zone ?? null },
    profileError: null,
  };
}

export const DISPLAY_NAME_MAX = 120;

/**
 * Set the member's display name in their Ottili profile (`PATCH /v2/profile`). The Platform owns
 * the profile; Alran only writes the one field the member typed.
 */
export async function setPlatformDisplayName(name: string): Promise<PlatformAccountState> {
  const member = getPlatformMember();
  if (!member) throw new Error('This Alran instance is not signed in to the Ottili Platform');
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) throw new Error('The name is empty');
  if (trimmed.length > DISPLAY_NAME_MAX) throw new Error(`The name is longer than ${DISPLAY_NAME_MAX} characters`);
  const wire = await platformJson<{ profile?: ProfileWire } & Partial<ProfileWire>>('PATCH', '/v2/profile', { display_name: trimmed });
  return toState(member, (wire.profile ?? wire) as ProfileWire);
}

export async function getPlatformAccountState(): Promise<PlatformAccountState> {
  const member = getPlatformMember();
  if (!member) return { signedIn: false, member: null, profile: null, profileError: null };
  if (!isPlatformConnected()) {
    return { signedIn: true, member, profile: null, profileError: 'The Ottili Platform is not connected to this instance' };
  }
  try {
    const wire = await platformJson<{ profile?: ProfileWire } & Partial<ProfileWire>>('GET', '/v2/profile');
    return toState(member, (wire.profile ?? wire) as ProfileWire);
  } catch (error) {
    return { signedIn: true, member, profile: null, profileError: error instanceof Error ? error.message : String(error) };
  }
}

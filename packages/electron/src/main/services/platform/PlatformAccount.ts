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

export async function getPlatformAccountState(): Promise<PlatformAccountState> {
  const member = getPlatformMember();
  if (!member) return { signedIn: false, member: null, profile: null, profileError: null };
  if (!isPlatformConnected()) {
    return { signedIn: true, member, profile: null, profileError: 'The Ottili Platform is not connected to this instance' };
  }
  try {
    const wire = await platformJson<{ profile?: ProfileWire } & Partial<ProfileWire>>('GET', '/v2/profile');
    const profile = (wire.profile ?? wire) as ProfileWire;
    if (profile.subject_id && profile.subject_id !== member.subjectId) {
      // The gate only ever uses this member's session; a different subject is a broken door.
      throw new Error('The Platform answered for a different member');
    }
    return {
      signedIn: true,
      member,
      profile: { displayName: profile.display_name ?? null, locale: profile.locale ?? null, timeZone: profile.time_zone ?? null },
      profileError: null,
    };
  } catch (error) {
    return { signedIn: true, member, profile: null, profileError: error instanceof Error ? error.message : String(error) };
  }
}

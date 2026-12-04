/**
 * Sign-in from the browser's side. The Platform session lives in the Alran web host
 * (server/server.mjs); the page only learns whether it is signed in and who it is.
 * Login = Platform OIDC (`/auth/login` -> `GET /v2/auth/oidc/login` -> Keycloak -> handoff).
 * There is no Stytch, no device flow and no team JWT: a Nimbalyst "team" is a Platform company,
 * selected per request with `x-ottili-company`.
 */
import type { PlatformHttp } from './http';

export interface AuthState {
  signedIn: boolean;
  subjectId?: string;
  companyId?: string | null;
  expiresAt?: string | null;
  devPasswordLogin?: boolean;
}

export interface Company {
  company_id: string;
  slug: string | null;
  display_name: string | null;
  status: string | null;
  roles: string[];
}

/** Roles that may read but not write (the collab service's read-only set). */
export const READ_ONLY_ROLES = new Set(['viewer', 'guest', 'auditor']);

export function isReadOnlyMember(company: Pick<Company, 'roles'> | null | undefined): boolean {
  if (!company) return true;
  return company.roles.length > 0 && company.roles.every((role) => READ_ONLY_ROLES.has(role));
}

export function companyLabel(company: Company): string {
  return company.display_name || company.slug || company.company_id;
}

export class AuthClient {
  constructor(private readonly http: PlatformHttp) {}

  me(): Promise<AuthState> {
    return this.http.get<AuthState>('/auth/me', { anonymous: true });
  }

  loginUrl(prompt?: 'login' | 'select_account'): string {
    return `${this.http.baseUrl}/auth/login${prompt ? `?prompt=${prompt}` : ''}`;
  }

  async logout(): Promise<void> {
    await this.http.post('/auth/logout', {}, { anonymous: true });
  }

  /** Local test worlds only (the host refuses unless ALRAN_DEV_PASSWORD_LOGIN=1 and loopback). */
  async devLogin(username: string, password: string): Promise<void> {
    await this.http.post('/auth/dev-login', { username, password }, { anonymous: true });
  }

  async companies(): Promise<Company[]> {
    const page = await this.http.get<{ companies: Company[] }>('/v2/companies', { noCompany: true });
    return page.companies.filter((c) => c.status === null || c.status === 'active');
  }
}

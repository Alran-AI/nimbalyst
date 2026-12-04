/** One set of Platform clients for the page, all built from the single configured base URL. */
import { getConfig } from './config';
import { PlatformHttp } from './platform/http';
import { AuthClient } from './platform/auth';
import { AgentSessionsClient } from './platform/agentSessions';
import { AgentMemoryClient } from './platform/memory';
import { FilesClient } from './platform/files';
import { CollabRoomsClient } from './platform/collab';
import { AlranWorkspaceClient } from './platform/alranWorkspace';

/** The active company, chosen in the UI and sent as `x-ottili-company` on every request. */
let activeCompanyId: string | null = null;
let onSignedOut: (() => void) | null = null;

export function setActiveCompany(companyId: string | null): void {
  activeCompanyId = companyId;
}

export function setSignedOutHandler(handler: () => void): void {
  onSignedOut = handler;
}

const config = getConfig();

export const http = new PlatformHttp({
  baseUrl: config.platformUrl,
  // The session id stays in the Alran web host; the page only names the company.
  credentials: () => ({ sessionId: null, companyId: activeCompanyId }),
  onUnauthorized: async () => {
    onSignedOut?.();
    return false;
  },
});

export const services = {
  config,
  auth: new AuthClient(http),
  agent: new AgentSessionsClient(http),
  memory: new AgentMemoryClient(http),
  files: new FilesClient(http),
  rooms: new CollabRoomsClient(http),
  workspace: new AlranWorkspaceClient(http),
};

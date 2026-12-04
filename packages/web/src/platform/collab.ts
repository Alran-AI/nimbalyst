/**
 * Live collaboration on the Platform's collabv3-compatible relay:
 *   wss://<platform>/v2/alran-collab/sync/{roomId}?token=<platform session id>
 *
 * Room ids keep the collabv3 shape with Platform ids: `{org}` = company_id, `{member}` = user id.
 * The Platform serves document, personal session and personal index rooms; every other room kind
 * is refused with 422 and is gated in `features.ts`.
 *
 * In the browser the socket goes to the Alran web host, which adds the session as `token`
 * (server/server.mjs `onUpgrade`); the page never holds the session id, so the token it sends is a
 * placeholder the host replaces.
 */
import type { PlatformHttp } from './http';

/** What the page sends as `token`; the Alran web host strips it and adds the real session. */
export const HOST_SESSION_TOKEN = 'alran-web-host-session';

export type CollabRoomKind = 'doc' | 'index' | 'session' | 'team' | 'tracker' | 'conversation' | 'inbox' | 'feedbackRequest' | 'project';

/** Room kinds the Platform hub accepts today (NIMBALYST-SERVER-API.md §3). */
export const SUPPORTED_ROOM_KINDS: ReadonlySet<CollabRoomKind> = new Set(['doc', 'index', 'session']);

const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/;

function segment(name: string, value: string): string {
  if (!value || !SAFE_SEGMENT.test(value)) throw new Error(`Invalid ${name} for a collab room id: ${JSON.stringify(value)}`);
  return value;
}

export const roomIds = {
  document: (companyId: string, documentId: string) => `org:${segment('company id', companyId)}:doc:${segment('document id', documentId)}`,
  personalIndex: (companyId: string, userId: string) => `org:${segment('company id', companyId)}:user:${segment('user id', userId)}:index`,
  personalSession: (companyId: string, userId: string, sessionId: string) =>
    `org:${segment('company id', companyId)}:user:${segment('user id', userId)}:session:${segment('session id', sessionId)}`,
};

/** `org:{o}:doc:{d}` -> `{d}`; null for any other room. */
export function documentIdFromRoom(subjectKey: string, companyId: string): string | null {
  const prefix = `org:${companyId}:doc:`;
  return subjectKey.startsWith(prefix) ? subjectKey.slice(prefix.length) : null;
}

export function roomKind(roomId: string): CollabRoomKind | null {
  const parts = roomId.split(':');
  if (parts[0] !== 'org' || parts.length < 3) return null;
  if (parts[2] === 'doc') return 'doc';
  if (parts[2] === 'team') return 'team';
  if (parts[2] === 'tracker') return 'tracker';
  if (parts[2] === 'conversation') return 'conversation';
  if (parts[2] === 'feedbackRequest') return 'feedbackRequest';
  if (parts[2] === 'user') {
    if (parts[4] === 'index') return 'index';
    if (parts[4] === 'session') return 'session';
    if (parts[4] === 'inbox') return 'inbox';
    if (parts[4] === 'project') return 'project';
  }
  return null;
}

/** The `serverUrl` the runtime sync providers expect: they append `/sync/{roomId}`. */
export function collabServerUrl(platformWsUrl: string): string {
  return `${platformWsUrl.replace(/\/+$/, '')}/v2/alran-collab`;
}

export function collabSocketUrl(platformWsUrl: string, roomId: string, token: string): string {
  const kind = roomKind(roomId);
  if (!kind || !SUPPORTED_ROOM_KINDS.has(kind)) {
    throw new Error(`Room kind ${kind ?? 'unknown'} is not served by the Platform yet (see features.ts)`);
  }
  return `${collabServerUrl(platformWsUrl)}/sync/${roomId}?token=${encodeURIComponent(token)}`;
}

/** A URL-safe document id: a readable slug plus randomness, e.g. `meeting-notes-3f9c2a1b`. */
export function newDocumentId(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const suffix = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${slug || 'untitled'}-${suffix}`;
}

/** Display title from a document id made by `newDocumentId` (the team index with real titles is #100). */
export function titleFromDocumentId(documentId: string): string {
  const withoutSuffix = documentId.replace(/-[0-9a-f]{8}$/, '');
  const words = withoutSuffix.split('-').filter(Boolean).join(' ');
  return words ? words[0].toUpperCase() + words.slice(1) : documentId;
}

export interface CollabRoom {
  room_id: string;
  company_id: string;
  scope: 'document' | 'session' | 'personal' | 'team_inbox';
  subject_key: string;
  status: string;
  revision: number;
  created_at: string;
  updated_at: string;
  created_by: string;
  deleted_at: string | null;
}

export interface DocumentEntry {
  documentId: string;
  roomId: string;
  title: string;
  updatedAt: string;
  createdBy: string;
}

/**
 * Document listing through the collab storage REST (`/v2/alran-collab/rooms?scope=document`).
 * The Nimbalyst team room (doc/folder index with titles) is OPEN on the Platform (#100), so the list
 * is the company's document rooms and the title comes from the id.
 */
export class CollabRoomsClient {
  constructor(private readonly http: PlatformHttp) {}

  async listDocuments(companyId: string): Promise<DocumentEntry[]> {
    const out: DocumentEntry[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const answer: { items: CollabRoom[]; next_cursor: string | null } = await this.http.get('/v2/alran-collab/rooms', {
        query: { scope: 'document', cursor: cursor ?? undefined },
      });
      for (const room of answer.items) {
        if (room.deleted_at) continue;
        const documentId = documentIdFromRoom(room.subject_key, companyId);
        if (!documentId) continue;
        out.push({ documentId, roomId: room.room_id, title: titleFromDocumentId(documentId), updatedAt: room.updated_at, createdBy: room.created_by });
      }
      cursor = answer.next_cursor;
      if (!cursor) break;
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** Idempotent on (scope, subject_key); the sync hub addresses the same row by the room id. */
  async createDocument(companyId: string, title: string): Promise<DocumentEntry> {
    const documentId = newDocumentId(title);
    const room = await this.http.post<CollabRoom>(
      '/v2/alran-collab/rooms',
      { scope: 'document', subject_key: roomIds.document(companyId, documentId) },
      { idempotencyKey: true },
    );
    return { documentId, roomId: room.room_id, title: titleFromDocumentId(documentId), updatedAt: room.updated_at, createdBy: room.created_by };
  }

  async deleteDocument(roomId: string): Promise<void> {
    await this.http.delete(`/v2/alran-collab/rooms/${encodeURIComponent(roomId)}`, { idempotencyKey: true });
  }
}

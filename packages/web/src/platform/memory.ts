/**
 * Agent memory on the Platform (`/v2/agent-memory/*`). Replaces the local alran-memory engine's
 * FactsStore; the note markdown/path format is the engine's, so a one-time import of the old
 * fact files goes through `importFiles`.
 *   remember -> POST /notes, recall -> POST /recall, topFacts -> POST /recall without query,
 *   deleteFact -> DELETE /notes/{id}, voice-memory directory -> POST /import (once).
 */
import type { PlatformHttp } from './http';

export type MemoryScope = 'user' | 'company';

export interface MemoryNote {
  note_id: string;
  text: string;
  scope: MemoryScope;
  namespace: string;
  category?: string | null;
  label?: string | null;
  priority?: number | string | null;
  path?: string;
  markdown?: string;
  created_at?: string;
  score?: number;
}

export interface RememberInput {
  text: string;
  scope?: MemoryScope;
  namespace?: string;
  category?: string;
  label?: string;
  priority?: string | number;
  source?: string;
  sessionId?: string;
}

export class AgentMemoryClient {
  constructor(private readonly http: PlatformHttp) {}

  list(query: { namespace?: string; scope?: MemoryScope; category?: string; cursor?: string; limit?: number } = {}) {
    return this.http.get<{ items: MemoryNote[]; next_cursor: string | null }>('/v2/agent-memory/notes', { query });
  }

  remember(input: RememberInput): Promise<MemoryNote> {
    const body: Record<string, unknown> = { text: input.text };
    for (const key of ['scope', 'namespace', 'category', 'label', 'priority', 'source'] as const) {
      if (input[key] !== undefined) body[key] = input[key];
    }
    if (input.sessionId) body.session_id = input.sessionId;
    return this.http.post<MemoryNote>('/v2/agent-memory/notes', body, { idempotencyKey: true });
  }

  get(noteId: string) {
    return this.http.get<MemoryNote>(`/v2/agent-memory/notes/${encodeURIComponent(noteId)}`);
  }

  forget(noteId: string) {
    return this.http.delete<{ note_id: string; forgotten: boolean }>(`/v2/agent-memory/notes/${encodeURIComponent(noteId)}`);
  }

  async recall(query: { query?: string; namespace?: string; category?: string; scope?: MemoryScope; limit?: number } = {}): Promise<MemoryNote[]> {
    return (await this.http.post<{ items: MemoryNote[] }>('/v2/agent-memory/recall', query)).items;
  }

  topFacts(limit = 20, namespace?: string): Promise<MemoryNote[]> {
    return this.recall({ limit, namespace });
  }

  context(query: { query?: string; namespace?: string; limit?: number } = {}) {
    return this.http.post<{ markdown: string; note_ids: string[] }>('/v2/agent-memory/context', query);
  }

  export(query: { namespace?: string; scope?: MemoryScope } = {}) {
    return this.http.get<{ files: Array<{ path: string; scope: MemoryScope; namespace: string; markdown: string }> }>('/v2/agent-memory/export', { query });
  }

  importFiles(files: Array<{ markdown: string }>, opts: { scope?: MemoryScope; namespace?: string } = {}) {
    return this.http.post<{ items: Array<{ note_id: string; path: string; outcome: string }> }>(
      '/v2/agent-memory/import',
      { files, ...opts },
      { idempotencyKey: true },
    );
  }
}

/**
 * The durable record of a ToolPermission answer (`permission_response` rows in
 * `ai_agent_messages`). The provider's permission poll reads these, so an
 * answer given on another device or after a reload still reaches the waiting
 * turn.
 */

export type ToolPermissionUnansweredReason =
  /** The requesting agent went away, so the approval surface answers nobody. */
  | 'client-abort'
  /** MAX_WAIT elapsed with no response from any surface. */
  | 'timeout'
  /** The wait itself rejected, so the prompt never reached a person. */
  | 'wait-failed';

export interface ToolPermissionAnswer {
  decision: 'allow' | 'deny';
  scope: 'once' | 'session' | 'always' | 'always-all';
  cancelled?: boolean;
  /**
   * Set only when the request settled with no human involved. Absent means the
   * answer came from a person. Never accepted from a renderer payload — see
   * `normalizeToolPermissionAnswer`.
   */
  unansweredReason?: ToolPermissionUnansweredReason;
}

export interface ToolPermissionResponseRecord {
  type: 'permission_response';
  requestId: string;
  decision: 'allow' | 'deny';
  scope: ToolPermissionAnswer['scope'];
  cancelled: boolean;
  respondedAt: number;
  respondedBy: 'desktop' | 'mobile';
}

export function normalizeToolPermissionAnswer(payload: any): ToolPermissionAnswer {
  const r = (payload && payload.response) || payload || {};
  const decision = r.decision === 'allow' ? 'allow' : 'deny';
  const scope =
    r.scope === 'session' || r.scope === 'always' || r.scope === 'always-all'
      ? r.scope
      : 'once';
  return { decision, scope, cancelled: r.cancelled === true };
}

export function buildToolPermissionResponseRecord(args: {
  requestId: string;
  answer: ToolPermissionAnswer;
  respondedBy: 'desktop' | 'mobile';
  respondedAt?: number;
}): ToolPermissionResponseRecord {
  const answer = normalizeToolPermissionAnswer(args.answer);
  return {
    type: 'permission_response',
    requestId: args.requestId,
    decision: answer.decision,
    scope: answer.scope,
    cancelled: answer.cancelled === true,
    respondedAt: args.respondedAt ?? Date.now(),
    respondedBy: args.respondedBy,
  };
}

export function parseToolPermissionResponseRecord(
  rawContent: unknown,
  requestId: string,
): ToolPermissionAnswer | null {
  try {
    const content =
      typeof rawContent === 'string'
        ? JSON.parse(rawContent)
        : rawContent;
    if (!content || typeof content !== 'object') {
      return null;
    }
    const record = content as Record<string, unknown>;
    if (record.type !== 'permission_response' || record.requestId !== requestId) {
      return null;
    }
    return normalizeToolPermissionAnswer(record);
  } catch {
    return null;
  }
}

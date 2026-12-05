import { bucketItemCount, toStableAnalyticsCategory } from '../../shared/analytics/teamAnalytics';
import { trackTeamAnalyticsEvent } from './teamAnalytics';

/**
 * Shared emitters for shared-folder and shared-document index mutations.
 *
 * The sidebar (human) and the MCP IPC bridge (agent) mutate the same index
 * through different code paths. Constructing the event payload in each of them
 * is how the agent path ended up reporting a hardcoded document count for
 * folder deletions -- these helpers keep the semantics identical so only
 * `actorType` and `source` differ between callers.
 */

export type CollabIndexActor = 'user' | 'agent';

export function trackFolderCreated(params: {
  actorType: CollabIndexActor;
  source: 'sidebar' | 'agent_tool';
  nested: boolean;
}): void {
}

export function trackFolderRenamed(params: {
  actorType: CollabIndexActor;
  source: 'sidebar' | 'agent_tool' | 'legacy_folder';
}): void {
}

export function trackFolderMoved(params: {
  actorType: CollabIndexActor;
  source: 'sidebar' | 'agent_tool';
  toRoot: boolean;
}): void {
}

export function trackFolderDeleted(params: {
  actorType: CollabIndexActor;
  source: 'sidebar' | 'agent_tool';
  /** Documents removed with the folder subtree, excluding the folder itself. */
  documentCount: number;
  /** Subfolders removed, excluding the folder itself. */
  subfolderCount: number;
}): void {
}

export function trackFolderLinkCopied(params: {
  actorType: CollabIndexActor;
  entryPoint: 'sidebar' | 'context_menu' | 'agent_tool';
}): void {
}

export function trackDocumentAction(params: {
  action:
    | 'renamed'
    | 'moved'
    | 'trashed'
    | 'restored'
    | 'favorite_enabled'
    | 'favorite_disabled'
    | 'marked_read'
    | 'link_copied';
  actorType: CollabIndexActor;
  documentType: string | null | undefined;
  entryPoint: 'sidebar' | 'home' | 'editor' | 'context_menu' | 'agent_tool';
}): void {
}

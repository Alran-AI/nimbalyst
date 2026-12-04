/**
 * What the Platform backend serves today. A feature whose backend is OPEN is hidden or shown as
 * "not available" with the issue that tracks it; there is no fallback to another server.
 * Issues: https://github.com/Ottili-ONE/ottili-platform/issues?q=label%3Aalran
 */
export interface FeatureGate {
  available: boolean;
  /** Ottili-ONE/ottili-platform issue that tracks the missing backend piece. */
  issue?: number;
  label: string;
}

const PLATFORM_ISSUES = 'https://github.com/Ottili-ONE/ottili-platform/issues/';

export const FEATURES = {
  agentSessions: { available: true, label: 'Agent sessions' },
  documents: { available: true, label: 'Documents (live collaboration)' },
  memory: { available: true, label: 'Memory' },
  files: { available: true, label: 'Files' },
  agentRuntime: { available: true, label: 'Agent harness (Alran Code in a sandbox)' },
  transcripts: { available: true, label: 'Chat history (full transcripts)' },
  settings: { available: true, label: 'Settings' },
  library: { available: true, label: 'Plugin and Skill Library' },
  // Collab room kinds the Platform hub refuses with 422 today.
  teamRoom: { available: false, issue: 100, label: 'Team document index' },
  trackers: { available: false, issue: 101, label: 'Trackers' },
  conversations: { available: false, issue: 102, label: 'Team conversations' },
  inbox: { available: false, issue: 103, label: 'Team inbox' },
  feedbackRequests: { available: false, issue: 104, label: 'Feedback requests' },
  projectSync: { available: false, issue: 105, label: 'Project file sync' },
  documentHistory: { available: false, issue: 107, label: 'Document revision history' },
  // The Plugin/Skill Library is live (/v2/alran/library); editor extensions of the desktop app are not.
  marketplace: { available: false, issue: 119, label: 'Editor extension marketplace' },
  voiceAndTranscription: { available: false, issue: 118, label: 'Voice, transcription and other client-side AI' },
  accountDeletion: { available: false, issue: 113, label: 'Account deletion' },
} as const satisfies Record<string, FeatureGate>;

export type FeatureName = keyof typeof FEATURES;

export function issueUrl(issue: number): string {
  return `${PLATFORM_ISSUES}${issue}`;
}

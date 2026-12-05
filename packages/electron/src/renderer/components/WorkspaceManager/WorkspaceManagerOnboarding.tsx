import React, { useCallback, useEffect, useState } from 'react';
import {
  UnifiedOnboarding,
  type OnboardingData,
  type OnboardingIntent,
} from '../UnifiedOnboarding/UnifiedOnboarding';
import { persistOnboardingCompletion } from '../../utils/onboardingCompletion';
import { WorkspaceManager } from './WorkspaceManager';
import { ErrorToastContainer } from '../ErrorToast/ErrorToast';

export interface WorkspaceManagerOnboardingProps {
  showOnboarding: boolean;
  safeMode?: boolean;
}

export const WorkspaceManagerOnboarding: React.FC<WorkspaceManagerOnboardingProps> = ({
  showOnboarding,
  safeMode = false,
}) => {
  const [isOnboardingOpen, setIsOnboardingOpen] = useState(false);

  // The `onboarding=1` URL flag is fixed when the window is created, so a browser reload of the web
  // host (or a window reload) carries it again after onboarding finished. The stored completion
  // decides; the flag only says onboarding may be due. If the store cannot be read, show it, so a
  // first-run user is never stuck without it.
  useEffect(() => {
    if (!showOnboarding) return;
    let alive = true;
    Promise.resolve(window.electronAPI.invoke('onboarding:get'))
      .then((state: { unifiedOnboardingCompleted?: boolean } | null) => {
        if (alive && state?.unifiedOnboardingCompleted !== true) setIsOnboardingOpen(true);
      })
      .catch((error: unknown) => {
        console.error('[WorkspaceManagerOnboarding] onboarding:get failed; showing onboarding:', error);
        if (alive) setIsOnboardingOpen(true);
      });
    return () => { alive = false; };
  }, [showOnboarding]);

  const handleComplete = useCallback(async (
    data: OnboardingData,
    intent: OnboardingIntent,
  ) => {
    await persistOnboardingCompletion(data);
    setIsOnboardingOpen(false);

    if (intent === 'tutorial') {
      // The overlay is already gone, so a rejection here would strand the user
      // on the project screen with no explanation (and an unhandled rejection).
      // Land them there deliberately instead — the welcome card's own CTA
      // retries and surfaces the error properly.
      try {
        const result = await window.electronAPI.tutorial.start('onboarding');
        if (!result.success) {
          console.error('Failed to start tutorial from onboarding:', result.error);
        }
      } catch (error) {
        console.error('Failed to start tutorial from onboarding:', error);
      }
    }
  }, []);

  return (
    <>
      {safeMode && (
        <div className="fixed top-0 left-0 right-0 z-50 flex items-center justify-center gap-2 border-b border-[var(--nim-warning)] bg-[var(--nim-bg-secondary)] px-4 py-2 text-sm text-[var(--nim-text)]">
          <strong>Safe mode:</strong>
          <span>Saved windows were not restored. Open a project to resume normal session saving, or relaunch without <code>--safe-mode</code>.</span>
        </div>
      )}
      <WorkspaceManager />
      {/* Deep links main could not route are shown here when no project is
          open (`initDeepLinkNoticeListeners`, started in index.tsx). */}
      <ErrorToastContainer />
      {isOnboardingOpen && (
        <UnifiedOnboarding
          isOpen
          onComplete={handleComplete}
          onSkip={() => {}}
          forcedMode="new"
        />
      )}
    </>
  );
};

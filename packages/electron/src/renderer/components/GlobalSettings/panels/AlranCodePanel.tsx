import React, { useEffect, useRef } from 'react';
import type { ProviderConfig, Model } from '../../Settings/SettingsView';
import { AvailableModelsSection } from './AvailableModelsSection';

/**
 * Settings for Alran Code, the only agent harness in Alran.
 *
 * Alran Code runs inside the member's own Alran instance, on the project's
 * working copy, and signs in as that member. There is nothing to install or
 * enable here: the panel shows whether the instance can reach Alran Code, and
 * which of its models reach the session picker.
 */

export interface AlranCodePanelProps {
  config: ProviderConfig;
  availableModels: Model[];
  loading: boolean;
  onTestConnection: () => Promise<void>;
  onModelVisibilityToggle: (modelId: string, visible: boolean) => void;
  onSetVisibilityForModels: (modelIds: string[], visible: boolean) => void;
}

export function AlranCodePanel({
  config,
  availableModels,
  loading,
  onTestConnection,
  onModelVisibilityToggle,
  onSetVisibilityForModels,
}: AlranCodePanelProps) {
  // Check once when the panel opens, so the status reflects this instance now
  // rather than whatever the last check in another session found.
  const checkedRef = useRef(false);
  useEffect(() => {
    if (checkedRef.current) return;
    checkedRef.current = true;
    void onTestConnection();
  }, [onTestConnection]);

  const status = config.testStatus ?? 'idle';

  return (
    <div className="provider-panel alran-code-provider-panel flex flex-col">
      <div className="provider-panel-header mb-6 pb-4 border-b border-[var(--nim-border)]">
        <h3 className="provider-panel-title text-xl font-semibold leading-tight mb-2 text-[var(--nim-text)]">
          Alran Code
        </h3>
        <p className="provider-panel-description text-sm leading-relaxed text-[var(--nim-text-muted)]">
          Alran&apos;s coding agent. It runs in your own Alran instance, on your project&apos;s
          working copy, and acts as you.
        </p>
      </div>

      <div className="provider-panel-section alran-code-connection py-4 mb-4 border-b border-[var(--nim-border)]">
        <h4 className="provider-panel-section-title text-base font-semibold mb-3 text-[var(--nim-text)]">Connection</h4>

        {status === 'testing' && (
          <p className="text-[13px] text-[var(--nim-text-muted)]">Checking Alran Code...</p>
        )}

        {status === 'success' && (
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[var(--nim-success)] shrink-0" />
            <span className="text-[13px] text-[var(--nim-text)] select-text">
              Connected{availableModels.length > 0 ? `, ${availableModels.length} models available` : ''}
            </span>
          </div>
        )}

        {status === 'error' && (
          <div className="flex items-start gap-2">
            <span className="w-2 h-2 mt-1.5 rounded-full bg-[var(--nim-error)] shrink-0" />
            <span className="text-[13px] text-[var(--nim-text)] select-text">
              Alran Code is not reachable{config.testMessage ? `: ${config.testMessage}` : '.'}
            </span>
          </div>
        )}

        {status !== 'testing' && (
          <button
            className="alran-code-check-button mt-3 inline-flex items-center justify-center py-2 px-4 rounded-md text-sm font-medium cursor-pointer transition-all bg-[var(--nim-surface)] text-[var(--nim-text)] border border-[var(--nim-border)] hover:bg-[var(--nim-surface-hover)]"
            onClick={() => void onTestConnection()}
          >
            Check again
          </button>
        )}
      </div>

      <div className="provider-panel-section alran-code-permissions py-4 mb-4 border-b border-[var(--nim-border)]">
        <h4 className="provider-panel-section-title text-base font-semibold mb-3 text-[var(--nim-text)]">Permissions and file tracking</h4>
        <p className="text-[13px] text-[var(--nim-text-muted)] leading-relaxed">
          Alran Code asks before it runs a tool unless the project&apos;s Agent Permissions allow it.
        </p>
        <p className="text-[13px] text-[var(--nim-text-muted)] mt-3 leading-relaxed">
          It reports the files it writes and edits. Deletes and renames go through shell commands,
          so Alran watches the working copy to catch them, and a diff can occasionally be
          attributed to the wrong turn.
        </p>
      </div>

      <AvailableModelsSection
        models={availableModels}
        hiddenModels={config.hiddenModels || []}
        loading={loading}
        onVisibilityToggle={onModelVisibilityToggle}
        onSetVisibilityForModels={onSetVisibilityForModels}
      />
    </div>
  );
}

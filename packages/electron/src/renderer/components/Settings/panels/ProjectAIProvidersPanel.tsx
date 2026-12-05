import React, { useState, useEffect } from 'react';

interface TrackerAutomationOverride {
  enabled?: boolean;
  autoCloseOnCommit?: boolean;
}

interface ProjectAIProvidersPanelProps {
  workspacePath: string;
  workspaceName: string;
}

/**
 * Project agent settings. Alran Code is the only agent and its models are set
 * once in Settings > Alran Code, so the per-project part is tracker automation.
 */
export function ProjectAIProvidersPanel({ workspacePath, workspaceName }: ProjectAIProvidersPanelProps) {
  const [trackerAutomationOverride, setTrackerAutomationOverride] = useState<TrackerAutomationOverride | null>(null);
  const [hasChanges, setHasChanges] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadSettings();
  }, [workspacePath]);

  const loadSettings = async () => {
    setLoading(true);
    try {
      const trackerResult = await window.electronAPI.invoke('ai:getProjectTrackerAutomation', workspacePath);
      if (trackerResult.success) {
        setTrackerAutomationOverride(trackerResult.override);
      }
    } catch (error) {
      console.error('Failed to load tracker automation override:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await window.electronAPI.invoke('ai:saveProjectTrackerAutomation', workspacePath, trackerAutomationOverride);
      setHasChanges(false);
      await loadSettings();
    } catch (error) {
      console.error('Failed to save project agent settings:', error);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="project-ai-providers-panel flex flex-col h-full p-6 gap-6">
        <div className="panel-loading flex items-center justify-center h-[200px] text-[var(--nim-text-muted)]">Loading settings...</div>
      </div>
    );
  }

  return (
    <div className="project-ai-providers-panel flex flex-col h-full p-6 gap-6">
      <div className="panel-header">
        <h2 className="m-0 mb-2 text-lg font-semibold text-[var(--nim-text)]">Agent</h2>
        <p className="panel-description m-0 text-[13px] text-[var(--nim-text-muted)] leading-normal">
          Agent settings for <strong className="text-[var(--nim-text)] font-medium">{workspaceName}</strong>.
          Alran Code&apos;s models are chosen in Settings &gt; Alran Code and apply to every project.
        </p>
      </div>

      {/* Tracker Automation Override */}
      <div className="tracker-automation-override">
        <h3 className="text-sm font-semibold text-[var(--nim-text)] mb-3">Tracker Automation</h3>
        <div className="flex items-center gap-3 mb-2">
          <select
            className="text-sm rounded border border-[var(--nim-border)] bg-[var(--nim-bg-secondary)] text-[var(--nim-text)] px-3 py-1.5"
            value={trackerAutomationOverride === null ? 'inherit' : trackerAutomationOverride?.enabled ? 'enable' : 'disable'}
            onChange={(e) => {
              const val = e.target.value;
              if (val === 'inherit') {
                setTrackerAutomationOverride(null);
              } else {
                setTrackerAutomationOverride({ enabled: val === 'enable' });
              }
              setHasChanges(true);
            }}
          >
            <option value="inherit">Inherit from global settings</option>
            <option value="enable">Enable for this project</option>
            <option value="disable">Disable for this project</option>
          </select>
        </div>
        <p className="text-xs text-[var(--nim-text-faint)] m-0">
          Override the global tracker automation setting for this workspace.
        </p>
      </div>

      <div className="panel-footer flex justify-end pt-4 border-t border-[var(--nim-border)]">
        <button
          className="save-button nim-btn-primary px-6 py-2.5 text-[13px]"
          onClick={handleSave}
          disabled={!hasChanges || saving}
        >
          {saving ? 'Saving...' : hasChanges ? 'Save Changes' : 'Saved'}
        </button>
      </div>
    </div>
  );
}

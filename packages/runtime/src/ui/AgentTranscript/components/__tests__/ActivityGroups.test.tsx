/**
 * Component tests for the compact activity stream (Claude-Code-style normal
 * mode), expandable tool details, live status, thinking suppression, verbose
 * mode, and the per-turn diff overview.
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptViewMessage } from '../../../../ai/server/transcript/TranscriptProjector';
import { RichTranscriptView } from '../RichTranscriptView';
import { TurnChangesPanel } from '../TurnChangesPanel';

vi.mock('virtua', async () => {
  const ReactModule = await import('react');
  return {
    VList: ReactModule.forwardRef(({ children }: { children: React.ReactNode }, ref) => {
      ReactModule.useImperativeHandle(ref, () => ({
        cache: undefined,
        scrollOffset: 0,
        scrollSize: 300,
        viewportSize: 100,
        findItemIndex: () => 0,
        scrollToIndex: vi.fn(),
      }));
      return <div data-testid="mock-vlist">{ReactModule.Children.toArray(children)}</div>;
    }),
  };
});

let seq = 0;

function bashMessage(command: string, overrides: Partial<{ status: 'running' | 'completed' | 'error'; isError?: boolean; result?: string; durationMs?: number }> = {}): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq,
    sequence: seq,
    createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'tool_call',
    subagentId: null,
    toolCall: {
      toolName: 'Bash',
      toolDisplayName: 'Bash',
      status: overrides.status ?? 'completed',
      description: null,
      arguments: { command },
      targetFilePath: null,
      mcpServer: null,
      mcpTool: null,
      providerToolCallId: `tc-${seq}`,
      progress: [],
      result: overrides.result ?? '$ ' + command + '\nok',
      isError: overrides.isError,
      durationMs: overrides.durationMs ?? 1200,
    },
  };
}

function readMessage(path: string): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq,
    sequence: seq,
    createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'tool_call',
    subagentId: null,
    toolCall: {
      toolName: 'Read',
      toolDisplayName: 'Read',
      status: 'completed',
      description: null,
      arguments: { file_path: path },
      targetFilePath: path,
      mcpServer: null,
      mcpTool: null,
      providerToolCallId: `tc-${seq}`,
      progress: [],
      result: 'file content',
    },
  };
}

function editMessage(path: string, oldString: string, newString: string): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq,
    sequence: seq,
    createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'tool_call',
    subagentId: null,
    toolCall: {
      toolName: 'Edit',
      toolDisplayName: 'Edit',
      status: 'completed',
      description: null,
      arguments: { file_path: path, old_string: oldString, new_string: newString },
      targetFilePath: path,
      mcpServer: null,
      mcpTool: null,
      providerToolCallId: `tc-${seq}`,
      progress: [],
      result: 'updated',
    },
  };
}

function assistantMessage(text: string, extra: Partial<TranscriptViewMessage> = {}): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq,
    sequence: seq,
    createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'assistant_message',
    text,
    subagentId: null,
    ...extra,
  };
}

function renderTranscript(messages: TranscriptViewMessage[], settings?: Parameters<typeof RichTranscriptView>[0]['settings']) {
  return render(
    <RichTranscriptView
      sessionId="activity-1"
      sessionStatus="idle"
      messages={messages}
      provider="alran-code"
      settings={settings}
      workspacePath="/repo"
      persistScrollState={false}
    />,
  );
}

beforeEach(() => {
  vi.stubGlobal('CSS', { highlights: { delete: vi.fn(), set: vi.fn() } });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.useFakeTimers();
  seq = 0;
});

describe('RichTranscriptView activity groups (normal mode)', () => {
  it('groups three shell commands into one compact row while keeping the agent message visible', () => {
    const { container } = renderTranscript([
      bashMessage('pytest -q'),
      bashMessage('pytest tests/test_train.py'),
      bashMessage('python train.py --epochs 2'),
      assistantMessage('Phase 1 läuft wieder. Ich prüfe gerade das OOM-Risiko.'),
    ]);

    expect(screen.getByText('Ran 3 shell commands')).toBeDefined();
    expect(screen.getByText(/Phase 1 läuft wieder/)).toBeDefined();
    // Collapsed: no per-tool detail widgets rendered.
    expect(container.querySelectorAll('.bash-widget')).toHaveLength(0);
  });

  it('groups file reads and edits with real diff statistics', () => {
    renderTranscript([
      readMessage('/repo/a.py'),
      readMessage('/repo/b.py'),
      editMessage('/repo/train.py', 'a\nb', 'a\nb\nc'),
      editMessage('/repo/config.py', 'x', 'x\ny'),
      assistantMessage('Fertig.'),
    ]);

    expect(screen.getByText('Read 2 files')).toBeDefined();
    // +3 −2 and +2 −1 → +5 −3
    expect(screen.getByText('Edited 2 files')).toBeDefined();
    expect(screen.getByText('+5')).toBeDefined();
    expect(screen.getByText('−3')).toBeDefined();
  });

  it('expanding a group reveals all original tool events', () => {
    const { container } = renderTranscript([
      bashMessage('pytest -q'),
      bashMessage('pytest tests/test_train.py'),
      bashMessage('python train.py --epochs 2'),
      assistantMessage('Erledigt.'),
    ]);

    const groupRow = screen.getByTitle('Show details');
    expect(groupRow.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(groupRow);

    expect(groupRow.getAttribute('aria-expanded')).toBe('true');
    // Each original Bash event renders its full detail widget.
    const cards = container.querySelectorAll('.bash-widget');
    expect(cards).toHaveLength(3);
    // The original commands are available in the details.
    expect(container.textContent).toContain('pytest -q');
    expect(container.textContent).toContain('pytest tests/test_train.py');
  });

  it('collapsing again hides the details and never mutates the messages', () => {
    const messages = [
      bashMessage('pytest -q'),
      bashMessage('pytest tests/test_train.py'),
      assistantMessage('Erledigt.'),
    ];
    const before = JSON.stringify(messages);
    const { container } = renderTranscript(messages);

    const groupRow = screen.getByTitle('Show details');
    fireEvent.click(groupRow);
    expect(container.querySelectorAll('.bash-widget')).toHaveLength(2);
    fireEvent.click(groupRow);
    expect(container.querySelectorAll('.bash-widget')).toHaveLength(0);
    // Collapsing is presentation-only: the underlying events are untouched.
    expect(JSON.stringify(messages)).toBe(before);
  });

  it('updates the group live while a command runs and after it finishes', () => {
    const running = [
      bashMessage('sleep 30', { status: 'running' }),
      assistantMessage('Läuft.'),
    ];
    const { container, rerender } = render(
      <RichTranscriptView
        sessionId="activity-live"
        sessionStatus="active"
        messages={running}
        provider="alran-code"
        workspacePath="/repo"
        persistScrollState={false}
      />,
    );

    expect(screen.getByText('Running shell command')).toBeDefined();

    const done = running.map(m =>
      m.type === 'tool_call'
        ? { ...m, toolCall: { ...m.toolCall!, status: 'completed' as const, result: 'finished' } }
        : m,
    );
    rerender(
      <RichTranscriptView
        sessionId="activity-live"
        sessionStatus="idle"
        messages={done}
        provider="alran-code"
        workspacePath="/repo"
        persistScrollState={false}
      />,
    );

    expect(screen.getByText('Ran 1 shell command')).toBeDefined();
    expect(container.querySelector('.bash-widget')).toBeNull();
  });

  it('marks failed commands visibly on the group row', () => {
    const { container } = renderTranscript([
      bashMessage('ok-command', { result: 'done' }),
      bashMessage('boom-command', { isError: true, result: 'exit 1' }),
      assistantMessage('Etwas ist schiefgelaufen.'),
    ]);

    expect(screen.getByText('Ran 2 shell commands · 1 failed')).toBeDefined();
    // Collapsed: error is on the group row, details hidden.
    expect(container.querySelector('.bash-widget')).toBeNull();
  });

  it('never renders internal thinking text by default, but shows explicit progress updates', () => {
    const { container } = renderTranscript([
      assistantMessage('Arbeit…', { thinking: 'internal chain of thought about OOM risk' }),
      assistantMessage('Phase 1 läuft wieder.', { thinking: 'Progress update from the agent', progressUpdate: true }),
    ]);

    expect(container.textContent).not.toContain('internal chain of thought');
    expect(screen.queryByText('Thinking')).toBeNull();
    expect(screen.getByText('Phase 1 läuft wieder.')).toBeDefined();
    // Explicit progress updates stay visible.
    expect(container.textContent).toContain('Progress update from the agent');
  });

  it('renders every technical event individually in verbose mode', () => {
    const { container } = renderTranscript(
      [
        bashMessage('pytest -q'),
        bashMessage('pytest tests/'),
        readMessage('/repo/a.py'),
        assistantMessage('Erledigt.'),
      ],
      {
        showToolCalls: true,
        compactMode: false,
        collapseTools: false,
        showThinking: false,
        showSessionInit: false,
        verboseToolActivity: true,
      },
    );

    expect(screen.queryByText('Ran 2 shell commands')).toBeNull();
    // Verbose mode: every technical event renders its own card/widget.
    expect(container.querySelectorAll('.bash-widget, .rich-transcript-tool-card')).toHaveLength(3);
  });

  it('renders interactive permission widgets individually, outside of groups', () => {
    const permission: TranscriptViewMessage = {
      id: 99,
      sequence: 99,
      createdAt: new Date(1_784_000_000_900),
      type: 'tool_call',
      subagentId: null,
      toolCall: {
        toolName: 'ToolPermission',
        toolDisplayName: 'ToolPermission',
        status: 'running',
        description: null,
        arguments: { tool_name: 'Bash' },
        targetFilePath: null,
        mcpServer: null,
        mcpTool: null,
        providerToolCallId: 'perm-1',
        progress: [],
      },
    };
    const { container } = renderTranscript([
      bashMessage('pytest -q'),
      permission,
      bashMessage('pytest tests/'),
      assistantMessage('Bitte um Berechtigung.'),
    ]);

    // The two Bash calls are split by the permission prompt: each stays its
    // own single-command group, and the prompt renders as its own entry.
    expect(screen.getAllByText('Ran 1 shell command')).toHaveLength(2);
    // The interactive prompt is fully visible (not buried in a quiet group).
    expect(container.textContent).toContain('Allow this tool?');
  });
});

describe('TurnChangesPanel', () => {
  it('lists the files the turn changed with real stats and shows the diff on demand', () => {
    const { container } = render(
      <div className="relative h-96">
        <TurnChangesPanel
          changes={[
            {
              filePath: '/repo/train.py',
              operation: 'edit',
              added: 18,
              removed: 4,
              diffSource: { file_path: '/repo/train.py', old_string: 'old-line', new_string: 'new-line-a\nnew-line-b' },
              messageIndex: 5,
              toolName: 'Edit',
            },
          ]}
        />
      </div>,
    );

    // Floating button with the file count.
    expect(screen.getByRole('button', { name: /Show turn changes overview/i })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Show turn changes overview/i }));

    expect(screen.getByText('This turn')).toBeDefined();
    const panel = container.querySelector('[aria-label="Turn changes overview"]') as HTMLElement;
    expect(panel.textContent).toContain('1 file');
    expect(panel.textContent).toContain('+18');
    expect(panel.textContent).toContain('−4');
    expect(screen.getByText('train.py')).toBeDefined();

    // Expand the file row → diff from the real recorded strings.
    fireEvent.click(screen.getByTitle('Show diff'));
    expect(container.textContent).toContain('old-line');
    expect(container.textContent).toContain('new-line-a');
    expect(container.textContent).toContain('new-line-b');
  });

  it('shows an empty state when the turn changed no files yet', () => {
    render(
      <div className="relative h-96">
        <TurnChangesPanel changes={[]} isProcessing />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Show turn changes overview/i }));
    expect(screen.getByText('Changes so far')).toBeDefined();
    expect(screen.getByText('No file changes in this turn yet.')).toBeDefined();
  });
});

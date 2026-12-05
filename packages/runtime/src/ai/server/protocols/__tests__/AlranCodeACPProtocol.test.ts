// @vitest-environment node

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AlranCodeACPProtocol,
  alranCodePermissionModeFor,
  bareAlranCodeModelId,
  buildAlranCodePromptBlocks,
  enrichToolCallUpdate,
  type AlranCodePermissionDecision,
  type AlranCodePermissionRequest,
} from '../AlranCodeACPProtocol';
import {
  mapAlranCodeAcpSessionUpdate,
  readAlranCodeACPUpdateEnvelope,
} from '../headless/AlranCodeRecordMapper';
import { AlranCodeRawParser } from '../../transcript/parsers/AlranCodeRawParser';
import type { ProtocolEvent, ToolResult } from '../ProtocolInterface';
import type { CanonicalEventDescriptor, ParseContext } from '../../transcript/parsers/IRawMessageParser';
import type { RawMessage } from '../../transcript/TranscriptTransformer';

const CAPTURE = path.join(__dirname, '../../transcript/__tests__/fixtures/alranCodeAcp.captured.ndjson');

function mockAgentPath(): string {
  return fileURLToPath(new URL('./fixtures/mockAlranCodeAcpAgent.mjs', import.meta.url));
}

function capturedFrames(): Array<Record<string, unknown>> {
  return fs.readFileSync(CAPTURE, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function auditRows(auditPath: string): Array<{ method: string; params: any }> {
  return fs.readFileSync(auditPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const protocols: AlranCodeACPProtocol[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const protocol of protocols.splice(0)) protocol.destroy();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function startProtocol(onPermissionRequest?: (request: AlranCodePermissionRequest) => Promise<AlranCodePermissionDecision>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alran-acp-'));
  tempDirs.push(dir);
  const auditPath = path.join(dir, 'audit.ndjson');
  const protocol = new AlranCodeACPProtocol({
    command: process.execPath,
    args: [mockAgentPath()],
    env: {
      ALRAN_ACP_TEST_AUDIT_PATH: auditPath,
      ALRAN_ACP_TEST_PASSTHROUGH: 'kept',
      ANTHROPIC_API_KEY: 'sk-ant-should-not-reach-the-agent',
    },
    onPermissionRequest,
  });
  protocols.push(protocol);
  return { protocol, workspace: dir, auditPath };
}

async function collect(stream: AsyncIterable<ProtocolEvent>): Promise<ProtocolEvent[]> {
  const events: ProtocolEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe('AlranCodeACPProtocol against an ACP agent', () => {
  it('puts an offered model and the host permission mode on the session and reports the model that runs', async () => {
    const { protocol, workspace, auditPath } = startProtocol();
    const session = await protocol.createSession({
      workspacePath: workspace,
      model: 'alran-code:m:alran:Alran-Werk:v:thinking',
      permissionMode: 'bypass-all',
    });

    expect(session.appliedModel).toBe('alran-code:m:alran:Alran-Werk:v:thinking');
    const sets = auditRows(auditPath).filter((row) => row.method === 'session/set_config_option');
    expect(sets.map((row) => [row.params.configId, row.params.value])).toEqual([
      ['model', 'm:alran:Alran-Werk:v:thinking'],
      ['permissionMode', 'bypassPermissions'],
    ]);
  });

  it('keeps the member\'s configured model when the requested one is not offered', async () => {
    const { protocol, workspace, auditPath } = startProtocol();
    const session = await protocol.createSession({ workspacePath: workspace, model: 'alran-code:default' });

    expect(session.appliedModel).toBe('alran-code:m:alran:Alran-Werk:v:');
    expect(auditRows(auditPath).some((row) => row.params?.configId === 'model')).toBe(false);
  });

  it('refuses to replace a persisted session it cannot load', async () => {
    const { protocol, workspace } = startProtocol();
    await expect(protocol.resumeSession('mvs_gone', { workspacePath: workspace }))
      .rejects.toThrow(/Failed to load Alran Code session "mvs_gone"/);
  });

  it('announces each tool call once with host tool names and arguments, and reports results and context usage', async () => {
    const { protocol, workspace } = startProtocol();
    const session = await protocol.createSession({ workspacePath: workspace });
    const events = await collect(protocol.sendMessage(session, { content: 'edit please', sessionId: 'host-1' }));

    const calls = events.filter((event) => event.type === 'tool_call').map((event) => event.toolCall);
    expect(calls).toEqual([
      {
        id: 'call-write',
        name: 'Write',
        arguments: { file_path: path.resolve(fs.realpathSync(workspace), 'notes.txt'), content: 'hello\n' },
      },
      {
        id: 'call-edit',
        name: 'Edit',
        arguments: { file_path: '/workspace/notes.txt', old_string: 'hello\n', new_string: 'hello world\n' },
      },
    ]);

    const editResult = events.find((event) => event.type === 'tool_result' && event.toolResult?.id === 'call-edit');
    expect(editResult?.toolResult?.name).toBe('Edit');
    expect((editResult?.toolResult?.result as ToolResult).changes).toEqual([{
      path: '/workspace/notes.txt',
      kind: 'update',
      beforeContent: 'hello\n',
      afterContent: 'hello world\n',
    }]);

    expect(events.find((event) => event.type === 'usage')).toMatchObject({ contextFillTokens: 18312, contextWindow: 200000 });
    expect(events.filter((event) => event.type === 'text').map((event) => event.content).join('')).toBe('Done.');
    expect(events.at(-1)?.type).toBe('complete');

    // The persisted update frames carry the tool name the agent sent only once.
    const persistedUpdates = events
      .filter((event) => event.type === 'raw_event')
      .map((event) => readAlranCodeACPUpdateEnvelope(event.metadata?.rawEvent as Record<string, unknown>))
      .filter((update) => update?.sessionUpdate === 'tool_call_update');
    expect(persistedUpdates.every((update) => typeof update?.name === 'string')).toBe(true);
  });

  it('routes a permission request to the host and answers with the matching option', async () => {
    const requests: AlranCodePermissionRequest[] = [];
    const { protocol, workspace, auditPath } = startProtocol(async (request) => {
      requests.push(request);
      return { decision: 'allow', scope: 'once' };
    });
    const session = await protocol.createSession({ workspacePath: workspace });
    const events = await collect(protocol.sendMessage(session, { content: 'RUN_BASH', sessionId: 'host-2' }));

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      alranSessionId: 'host-2',
      toolName: 'Bash',
      providerToolName: 'bash',
      toolInput: { command: 'curl https://example.com' },
    });
    const answer = auditRows(auditPath).find((row) => row.method === 'session/request_permission:response');
    expect(answer?.params).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    const result = events.find((event) => event.type === 'tool_result')?.toolResult?.result as ToolResult;
    expect(result).toMatchObject({ success: true, output: '200\n', exit_code: 0 });
  });

  it('rejects the tool when the host denies it', async () => {
    const { protocol, workspace, auditPath } = startProtocol(async () => ({ decision: 'deny', scope: 'once' }));
    const session = await protocol.createSession({ workspacePath: workspace });
    const events = await collect(protocol.sendMessage(session, { content: 'RUN_BASH', sessionId: 'host-3' }));

    const answer = auditRows(auditPath).find((row) => row.method === 'session/request_permission:response');
    expect(answer?.params).toEqual({ outcome: { outcome: 'selected', optionId: 'reject' } });
    expect((events.find((event) => event.type === 'tool_result')?.toolResult?.result as ToolResult).success).toBe(false);
  });

  it('switches the session to plan mode for a planning turn and back for an agent turn', async () => {
    const { protocol, workspace, auditPath } = startProtocol();
    const session = await protocol.createSession({ workspacePath: workspace });
    await collect(protocol.sendMessage(session, { content: 'plan', sessionId: 'host-4', mode: 'planning' }));
    await collect(protocol.sendMessage(session, { content: 'go', sessionId: 'host-4', mode: 'agent' }));

    expect(auditRows(auditPath).filter((row) => row.method === 'session/set_mode').map((row) => row.params.modeId))
      .toEqual(['plan', 'default']);
  });

  it('sends host instructions as a leading text block and scrubs provider API keys from the agent environment', async () => {
    const { protocol, workspace, auditPath } = startProtocol();
    const session = await protocol.createSession({ workspacePath: workspace, systemPrompt: 'Be brief.' });
    await collect(protocol.sendMessage(session, { content: 'hi', sessionId: 'host-5' }));

    const prompt = auditRows(auditPath).find((row) => row.method === 'session/prompt');
    expect(prompt?.params.prompt).toEqual(buildAlranCodePromptBlocks('hi', 'Be brief.'));
    expect(prompt?.params.prompt[0].type).toBe('text');
    const env = auditRows(auditPath).find((row) => row.method === 'process:env');
    expect(env?.params).toMatchObject({ ANTHROPIC_API_KEY: null, ALRAN_ACP_TEST_PASSTHROUGH: 'kept' });
  });
});

describe('Alran Code helpers', () => {
  it('maps host trust modes onto Alran Code permission modes', () => {
    expect(alranCodePermissionModeFor('bypass-all')).toBe('bypassPermissions');
    expect(alranCodePermissionModeFor('allow-all')).toBe('default');
    expect(alranCodePermissionModeFor('ask')).toBe('default');
    expect(alranCodePermissionModeFor(undefined)).toBe('default');
  });

  it('strips only the host namespace from model ids, keeping Alran Code\'s own colons', () => {
    expect(bareAlranCodeModelId('alran-code:m:alran:Alran-Werk:v:')).toBe('m:alran:Alran-Werk:v:');
    expect(bareAlranCodeModelId('m:alran:Alran-Werk:v:')).toBe('m:alran:Alran-Werk:v:');
  });

  it('keeps the image of an MCP tool result where the screenshot widget reads it', () => {
    const mcpImage = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } };
    const fromRawOutput = mapAlranCodeAcpSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'shot-1',
      name: 'mcp__alran__capture_editor_screenshot',
      status: 'completed',
      rawOutput: { content: [{ type: 'text', text: 'Captured.' }, mcpImage] },
    }, '/workspace');
    expect(fromRawOutput).toContainEqual(expect.objectContaining({
      type: 'tool_result',
      toolResult: expect.objectContaining({ result: expect.objectContaining({ output: 'Captured.', content: [mcpImage] }) }),
    }));

    // ACP wraps image content as {type: 'content', content: {type: 'image', data, mimeType}}.
    const fromAcpContent = mapAlranCodeAcpSessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'shot-2',
      name: 'mcp__alran__capture_editor_screenshot',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' } }],
    }, '/workspace');
    expect(fromAcpContent).toContainEqual(expect.objectContaining({
      toolResult: expect.objectContaining({ result: expect.objectContaining({ content: [mcpImage] }) }),
    }));
  });
});

describe('captured Alran Code traffic', () => {
  /** The frames as the protocol persists them: tool names copied onto updates. */
  function persistedFrames(): Array<Record<string, unknown>> {
    const names = new Map<string, { name?: string; kind?: string }>();
    return capturedFrames().map((frame) => {
      const params = frame.params as Record<string, unknown>;
      return { ...frame, params: { ...params, update: enrichToolCallUpdate(params.update as Record<string, unknown>, names) } };
    });
  }

  it('maps the captured write, edit and bash calls onto host tools', () => {
    const events = persistedFrames().flatMap((frame) =>
      mapAlranCodeAcpSessionUpdate(readAlranCodeACPUpdateEnvelope(frame)!, '/workspace'));
    const firstCalls = new Map<string, ProtocolEvent['toolCall']>();
    for (const event of events) {
      if (event.type === 'tool_call' && event.toolCall?.id && !firstCalls.has(event.toolCall.id)) {
        firstCalls.set(event.toolCall.id, event.toolCall);
      }
    }
    expect([...firstCalls.values()].map((call) => [call?.name, call?.arguments])).toEqual([
      ['Write', { file_path: '/workspace/notes.txt', content: 'hello\n' }],
      ['Edit', { file_path: '/workspace/notes.txt', old_string: 'hello\n', new_string: 'hello world\n' }],
      ['Bash', { command: 'wc -l notes.txt' }],
    ]);
    const bash = events.find((event) => event.type === 'tool_result' && event.toolResult?.name === 'Bash');
    expect(bash?.toolResult?.result).toMatchObject({ success: true, output: '1 notes.txt\n', exit_code: 0 });
  });

  it('replays the captured turn into one started and one completed event per tool call', async () => {
    const parser = new AlranCodeRawParser();
    const started = new Set<string>();
    const context = {
      hasToolCall: (id: string) => started.has(id),
      findByProviderToolCallId: async () => null,
    } as unknown as ParseContext;

    const descriptors: CanonicalEventDescriptor[] = [];
    for (const [index, frame] of persistedFrames().entries()) {
      const msg = {
        id: index,
        sessionId: 's',
        source: 'alran-code',
        direction: 'output',
        content: JSON.stringify(frame),
        createdAt: new Date(0),
      } as unknown as RawMessage;
      for (const descriptor of await parser.parseMessage(msg, context)) {
        if (descriptor.type === 'tool_call_started' && descriptor.providerToolCallId) {
          started.add(descriptor.providerToolCallId);
        }
        descriptors.push(descriptor);
      }
    }

    const startedNames = descriptors
      .filter((descriptor) => descriptor.type === 'tool_call_started')
      .map((descriptor) => (descriptor as { toolName: string }).toolName);
    expect(startedNames).toEqual(['Write', 'Edit', 'Bash']);
    const completed = descriptors.filter((descriptor) => descriptor.type === 'tool_call_completed');
    expect(completed).toHaveLength(3);
    expect(completed.every((descriptor) => (descriptor as { isError: boolean }).isError === false)).toBe(true);
    // Text deltas are not projected; the turn-final item.completed carries the text.
    expect(descriptors.some((descriptor) => descriptor.type === 'assistant_message')).toBe(false);
  });
});

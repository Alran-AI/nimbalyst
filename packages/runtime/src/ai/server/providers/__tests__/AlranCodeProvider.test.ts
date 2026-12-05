// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentProtocol, ProtocolEvent, ProtocolSession } from '../../protocols/ProtocolInterface';
import type { AlranCodeACPProtocol, AlranCodePermissionRequest } from '../../protocols/AlranCodeACPProtocol';
import { mapAlranCodeAcpSessionUpdate, readAlranCodeACPUpdateEnvelope } from '../../protocols/headless/AlranCodeRecordMapper';
import { BaseAgentProvider } from '../BaseAgentProvider';
import { AlranCodeProvider, alranCodeModelsFromEntries } from '../AlranCodeProvider';
import type { StreamChunk } from '../../types';

const CAPTURE = path.join(__dirname, '..', '..', 'transcript', '__tests__', 'fixtures', 'alranCodeAcp.captured.ndjson');

function protocolWith(options: {
  deliveredMcpServerCount?: number;
  appliedModel?: string;
  createError?: Error;
} = {}): AlranCodeACPProtocol {
  const session = (): ProtocolSession => ({
    id: 'mvs_test',
    platform: 'test',
    ...(options.deliveredMcpServerCount === undefined ? {} : { deliveredMcpServerCount: options.deliveredMcpServerCount }),
    ...(options.appliedModel === undefined ? {} : { appliedModel: options.appliedModel }),
  });
  const create = vi.fn(async () => {
    if (options.createError) throw options.createError;
    return session();
  });
  const protocol: AgentProtocol = {
    platform: 'test',
    createSession: create,
    resumeSession: create,
    forkSession: create,
    async *sendMessage() {
      yield { type: 'complete' as const };
    },
    abortSession: vi.fn(),
    cleanupSession: vi.fn(),
  };
  return {
    ...protocol,
    setExecutablePath: vi.fn(),
    setProcessEnv: vi.fn(),
  } as unknown as AlranCodeACPProtocol;
}

async function runTurn(protocol: AlranCodeACPProtocol): Promise<{ provider: AlranCodeProvider; chunks: StreamChunk[] }> {
  BaseAgentProvider.setTrustChecker(() => ({ trusted: true, mode: 'allow-all' }));
  AlranCodeProvider.setMCPConfigLoader(async () => ({
    stdio: { command: 'node', args: ['server.js'] },
    remote: { type: 'http', url: 'http://127.0.0.1:41001/mcp' },
  }));
  AlranCodeProvider.setExecutablePathLoader(() => process.execPath);
  const provider = new AlranCodeProvider({ protocol });
  await provider.initialize({ model: 'alran-code:m:alran:Alran-Werk:v:' });
  const chunks: StreamChunk[] = [];
  for await (const chunk of provider.sendMessage('hello', undefined, undefined, undefined, process.cwd())) chunks.push(chunk);
  return { provider, chunks };
}

afterEach(() => {
  BaseAgentProvider.setTrustChecker(null);
  AlranCodeProvider.setMCPConfigLoader(null);
  AlranCodeProvider.setExecutablePathLoader(null);
  AlranCodeProvider.setShellEnvironmentLoader(null);
  AlranCodeProvider.setEnhancedPathLoader(null);
});

describe('AlranCodeProvider turn setup', () => {
  it('reports the MCP server count the protocol delivered', async () => {
    const { provider } = await runTurn(protocolWith({ deliveredMcpServerCount: 2 }));
    expect(provider.getInitData()?.mcpServerCount).toBe(2);
  });

  it('reports the model Alran Code runs, not the one requested', async () => {
    const { provider } = await runTurn(protocolWith({ appliedModel: 'alran-code:m:alran:Alran-Werk:v:thinking' }));
    expect(provider.getInitData()?.model).toBe('alran-code:m:alran:Alran-Werk:v:thinking');
  });

  it('falls back to the requested model when the protocol cannot observe one', async () => {
    const { provider } = await runTurn(protocolWith());
    expect(provider.getInitData()?.model).toBe('alran-code:m:alran:Alran-Werk:v:');
  });

  it.each([
    ['ENOENT', 'spawn ENOENT', /not available in this workspace/],
    ['EACCES', 'spawn EACCES', /not executable/],
    [undefined, 'Request failed: session is not valid (401 unauthorized)', /not signed in/],
  ] as const)('explains a %s start failure', async (code, message, expected) => {
    const error = Object.assign(new Error(message), code ? { code } : {});
    const { chunks } = await runTurn(protocolWith({ createError: error }));
    const failures = chunks.filter((chunk) => chunk.type === 'error');
    expect(failures).toHaveLength(1);
    expect(failures[0].error).toMatch(expected);
  });
});

describe('AlranCodeProvider permission requests', () => {
  function request(toolName: string): AlranCodePermissionRequest {
    return {
      requestId: 'call-1',
      sessionId: 'mvs_1',
      alranSessionId: 'host-1',
      workspacePath: '/work',
      toolName,
      providerToolName: toolName.toLowerCase(),
      toolTitle: toolName,
      toolInput: { file_path: '/work/a.txt' },
      toolCall: { toolCallId: 'call-1' },
      options: [],
      signal: new AbortController().signal,
    } as AlranCodePermissionRequest;
  }

  async function decide(mode: 'ask' | 'allow-all' | 'bypass-all', trusted: boolean, toolName: string) {
    BaseAgentProvider.setTrustChecker(() => ({ trusted, mode }));
    const provider = new AlranCodeProvider({ protocol: protocolWith() });
    return (provider as unknown as {
      handleProtocolPermissionRequest(r: AlranCodePermissionRequest): Promise<{ decision: string }>;
    }).handleProtocolPermissionRequest(request(toolName));
  }

  it('denies every tool in an untrusted workspace', async () => {
    await expect(decide('bypass-all', false, 'Write')).resolves.toMatchObject({ decision: 'deny' });
  });

  it('allows everything under bypass-all and file tools under allow-all', async () => {
    await expect(decide('bypass-all', true, 'Bash')).resolves.toMatchObject({ decision: 'allow' });
    await expect(decide('allow-all', true, 'Edit')).resolves.toMatchObject({ decision: 'allow' });
  });
});

describe('AlranCodeProvider model catalog', () => {
  it('turns Alran Code model option entries into host models, once each', () => {
    expect(alranCodeModelsFromEntries([
      { value: 'm:alran:Alran-Werk:v:', name: 'Ottili Werk 1.1' },
      { value: 'm:alran:Alran-Werk:v:', name: 'Ottili Werk 1.1' },
      { value: '', name: 'empty' },
    ])).toEqual([
      { id: 'alran-code:m:alran:Alran-Werk:v:', name: 'Ottili Werk 1.1', provider: 'alran-code' },
    ]);
  });
});

describe('AlranCodeProvider edit snapshots', () => {
  it('emits none, because the diff block\'s "before" text is the replaced fragment, not the file', () => {
    // Alran Code stays on 'tool-args' fidelity: the workspace watcher and the
    // pre-edit tag path give the diff its baseline.
    const events: ProtocolEvent[] = readFileSync(CAPTURE, 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        const update = readAlranCodeACPUpdateEnvelope(JSON.parse(line) as Record<string, unknown>);
        return update ? mapAlranCodeAcpSessionUpdate(update, '/workspace') : [];
      });
    expect(events.some((event) => event.type === 'tool_result')).toBe(true);
    const build = (new AlranCodeProvider({ protocol: protocolWith() }) as unknown as {
      buildEditSnapshots(e: ProtocolEvent): Generator<StreamChunk>;
    }).buildEditSnapshots.bind(new AlranCodeProvider({ protocol: protocolWith() }));
    expect(events.flatMap((event) => [...build(event)])).toEqual([]);
  });
});

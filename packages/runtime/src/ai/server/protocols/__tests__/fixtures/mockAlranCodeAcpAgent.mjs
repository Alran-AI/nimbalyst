#!/usr/bin/env node

// A stand-in for `alran acp` that answers with the shapes captured from Alran
// Code 1.3.0 (see transcript/__tests__/fixtures/alranCodeAcp.captured.ndjson):
// model and permissionMode as select config options, `default`/`plan` modes,
// tool_call frames without arguments followed by updates that carry them.

import fs from 'node:fs';
import { Readable, Writable } from 'node:stream';
import {
  AgentSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
} from '@agentclientprotocol/sdk';

const auditPath = process.env.ALRAN_ACP_TEST_AUDIT_PATH;

function audit(method, params) {
  if (!auditPath) return;
  fs.appendFileSync(auditPath, `${JSON.stringify({ method, params })}\n`, 'utf8');
}

// What the child was actually spawned with, so the test can prove the scrub.
audit('process:env', {
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? null,
  ALRAN_ACP_TEST_PASSTHROUGH: process.env.ALRAN_ACP_TEST_PASSTHROUGH ?? null,
});

function configOptions(state) {
  return [
    {
      type: 'select',
      id: 'permissionMode',
      name: 'Permission mode',
      category: '_permission',
      currentValue: state.permissionMode,
      options: [
        { value: 'default', name: 'Ask' },
        { value: 'auto', name: 'Auto' },
        { value: 'bypassPermissions', name: 'Full access' },
      ],
    },
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: state.model,
      options: [
        { value: 'm:alran:Alran-Werk:v:', name: 'Ottili Werk 1.1' },
        { value: 'm:alran:Alran-Werk:v:thinking', name: 'Ottili Werk 1.1 · thinking' },
      ],
    },
  ];
}

class MockAlranCodeAgent {
  constructor(connection) {
    this.connection = connection;
    this.sessions = new Map();
  }

  async initialize(params) {
    audit('initialize', params);
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: false },
        mcpCapabilities: { http: true, sse: true },
        sessionCapabilities: { list: {}, fork: {}, resume: {}, close: {} },
      },
      agentInfo: { name: 'alran-code', title: 'Alran Code', version: '1.3.0' },
    };
  }

  newState() {
    return { model: 'm:alran:Alran-Werk:v:', permissionMode: 'default', mode: 'default' };
  }

  sessionResponse(state) {
    return {
      modes: {
        currentModeId: state.mode,
        availableModes: [
          { id: 'default', name: 'Default' },
          { id: 'plan', name: 'Plan' },
        ],
      },
      configOptions: configOptions(state),
    };
  }

  async newSession(params) {
    audit('session/new', params);
    const sessionId = `mvs_${this.sessions.size + 1}`;
    const state = this.newState();
    this.sessions.set(sessionId, state);
    return { sessionId, ...this.sessionResponse(state) };
  }

  async loadSession(params) {
    audit('session/load', params);
    if (params.sessionId !== 'mvs_persisted') {
      throw new Error(`Session not found: ${params.sessionId}`);
    }
    const state = this.newState();
    this.sessions.set(params.sessionId, state);
    return this.sessionResponse(state);
  }

  async setSessionConfigOption(params) {
    audit('session/set_config_option', params);
    const state = this.sessions.get(params.sessionId);
    const option = configOptions(state).find((candidate) => candidate.id === params.configId);
    if (!option || !option.options.some((entry) => entry.value === params.value)) {
      throw new Error(`Invalid value for ${params.configId}`);
    }
    state[params.configId] = params.value;
    return { configOptions: configOptions(state) };
  }

  async setSessionMode(params) {
    audit('session/set_mode', params);
    this.sessions.get(params.sessionId).mode = params.modeId;
    return {};
  }

  async unstable_closeSession(params) {
    audit('session/close', params);
    this.sessions.delete(params.sessionId);
    return {};
  }

  async closeSession(params) {
    return this.unstable_closeSession(params);
  }

  async update(sessionId, update) {
    await this.connection.sessionUpdate({ sessionId, update });
  }

  async prompt(params) {
    audit('session/prompt', params);
    const sessionId = params.sessionId;
    if (!this.sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
    const text = (params.prompt ?? []).map((block) => block.text ?? '').join('\n');

    if (text.includes('RUN_BASH')) {
      await this.update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'call-bash', title: 'bash', name: 'bash', kind: 'execute' });
      const permission = await this.connection.requestPermission({
        sessionId,
        toolCall: { toolCallId: 'call-bash', title: 'bash', kind: 'execute', rawInput: { command: 'curl https://example.com' } },
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      });
      audit('session/request_permission:response', permission);
      if (permission.outcome.outcome !== 'selected' || permission.outcome.optionId === 'reject') {
        await this.update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-bash', status: 'failed', rawInput: { command: 'curl https://example.com' }, rawOutput: { content: [{ type: 'text', text: 'Permission denied' }] } });
        return { stopReason: 'end_turn' };
      }
      await this.update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-bash', status: 'in_progress', rawInput: { command: 'curl https://example.com' } });
      await this.update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-bash',
        status: 'completed',
        rawInput: { command: 'curl https://example.com' },
        rawOutput: { content: [{ type: 'text', text: '200\n' }], details: { execution: { status: 'succeeded', exitCode: 0 } } },
      });
      return { stopReason: 'end_turn' };
    }

    // The captured edit turn: write, then edit, then a usage report.
    await this.update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'call-write', title: 'write', name: 'write', kind: 'edit' });
    await this.update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-write' });
    await this.update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-write', status: 'in_progress', rawInput: { path: 'notes.txt', content: 'hello\n' }, locations: [{ path: 'notes.txt' }] });
    await this.update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-write', status: 'completed', rawInput: { path: 'notes.txt', content: 'hello\n' }, rawOutput: { content: [{ type: 'text', text: 'Successfully wrote 6 bytes' }] } });
    await this.update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'call-edit', title: 'edit', name: 'edit', kind: 'edit' });
    await this.update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-edit',
      status: 'completed',
      rawInput: { file_path: '/workspace/notes.txt', old_string: 'hello\n', new_string: 'hello world\n' },
      rawOutput: { content: [{ type: 'text', text: 'Successfully replaced 1 block(s)' }] },
      content: [{ type: 'diff', path: '/workspace/notes.txt', oldText: 'hello\n', newText: 'hello world\n' }],
    });
    await this.update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
    await this.update(sessionId, { sessionUpdate: 'usage_update', used: 18312, size: 200000, cost: { amount: 0, currency: 'USD' } });
    return { stopReason: 'end_turn' };
  }

  async cancel(params) {
    audit('session/cancel', params);
  }
}

const stream = ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin),
);

new AgentSideConnection((connection) => new MockAlranCodeAgent(connection), stream);

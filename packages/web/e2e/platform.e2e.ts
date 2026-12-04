/**
 * Alran against a local Ottili Platform: sign-in, agent session with live stream, memory, and a
 * document that syncs between two browser tabs. Only `scripts/local-platform.mjs` stands between
 * this and a deployed Platform (it replaces the not-yet-wired agent runtime, ottili-platform#110).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
// @ts-expect-error plain ESM script without types
import { PASSWORD, startLocalPlatform } from '../scripts/local-platform.mjs';
import { PlatformHttp } from '../src/platform/http';
import { AgentSessionsClient, type AgentSessionEvent } from '../src/platform/agentSessions';
import { applyEvent, emptyTranscript } from '../src/platform/agentEvents';
import { AgentMemoryClient } from '../src/platform/memory';
import { CollabRoomsClient, roomIds } from '../src/platform/collab';

const ready = Boolean(process.env.ALRAN_PLATFORM_DIR && process.env.OTTILI_PG_ADMIN_URL);

type Platform = { hostUrl: string; gatewayUrl: string; companyId: string; subjects: Record<string, string>; close: () => Promise<void> };

let platform: Platform;
let browser: Browser | null = null;

/** Sign in through the Alran host the way the login form does; returns the host cookie. */
async function hostCookie(username: string): Promise<string> {
  const response = await fetch(`${platform.hostUrl}/auth/dev-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  expect(response.status).toBe(200);
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

function httpFor(cookie: string): PlatformHttp {
  return new PlatformHttp({
    baseUrl: platform.hostUrl,
    credentials: () => ({ sessionId: null, companyId: platform.companyId }),
    fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), cookie } }),
  });
}

describe.skipIf(!ready)('Alran web on a local Ottili Platform', () => {
  beforeAll(async () => {
    platform = await startLocalPlatform({ log: () => {} });
  });

  afterAll(async () => {
    await browser?.close();
    await platform?.close();
  });

  it('API: an agent session streams its events over SSE through the host', async () => {
    const http = httpFor(await hostCookie('alice'));
    const agent = new AgentSessionsClient(http);
    const templates = await agent.templates();
    expect(templates.map((t) => t.template_id)).toContain('alran.coding');

    const session = await agent.create({ templateId: 'alran.coding', title: 'API smoke', permissionMode: 'ask' });
    expect(session.autonomy?.selected).toBe('T1');
    const turn = await agent.postTurn(session.session_id, 'hello platform');

    const controller = new AbortController();
    let transcript = emptyTranscript();
    const seen: AgentSessionEvent[] = [];
    const streaming = agent.stream(session.session_id, {
      signal: controller.signal,
      reconnectDelayMs: 200,
      onEvent: (event) => {
        seen.push(event);
        transcript = applyEvent(transcript, event);
        if (event.type === 'acp.turn_output') controller.abort();
      },
    });
    await Promise.race([streaming, new Promise((_, reject) => setTimeout(() => reject(new Error(`no turn_output; saw ${seen.map((e) => e.type).join(',')}`)), 30_000))]);
    controller.abort();

    expect(seen.map((e) => e.seq)).toEqual([...seen.map((e) => e.seq)].sort((a, b) => a - b));
    const text = transcript.items.filter((i) => i.kind === 'assistant').map((i) => (i.kind === 'assistant' ? i.text : '')).join('');
    expect(text).toContain('You said: hello platform');
    expect(transcript.items.find((i) => i.kind === 'tool')).toMatchObject({ name: 'Read', status: 'completed', diffs: [{ path: 'notes.md' }] });
    expect(transcript.usage.size).toBe(400000);

    // The turn completes server-side; the client reads its state.
    for (let i = 0; i < 20; i++) {
      if ((await agent.getTurn(session.session_id, turn.turn_id)).state === 'completed') break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect((await agent.getTurn(session.session_id, turn.turn_id)).state).toBe('completed');
    expect((await agent.list()).sessions.map((s) => s.session_id)).toContain(session.session_id);
  });

  it('API: cancel reaches the Platform', async () => {
    const agent = new AgentSessionsClient(httpFor(await hostCookie('alice')));
    const session = await agent.create({ templateId: 'alran.coding', title: 'Cancel smoke' });
    const turn = await agent.postTurn(session.session_id, 'a long task');
    const cancelled = await agent.cancelTurn(session.session_id, turn.turn_id);
    expect(['cancelled', 'completed']).toContain(cancelled.state);
  });

  it('API: memory notes round-trip on /v2/agent-memory', async () => {
    const memory = new AgentMemoryClient(httpFor(await hostCookie('alice')));
    const note = await memory.remember({ text: 'Alran smoke prefers green tea', scope: 'user' });
    expect(note.note_id).toBeTruthy();
    const hits = await memory.recall({ query: 'green tea' });
    expect(hits.map((h) => h.note_id)).toContain(note.note_id);
    await memory.forget(note.note_id);
    expect((await memory.recall({ query: 'green tea' })).map((h) => h.note_id)).not.toContain(note.note_id);
  });

  it('API: a document room is created and listed', async () => {
    const rooms = new CollabRoomsClient(httpFor(await hostCookie('alice')));
    const doc = await rooms.createDocument(platform.companyId, 'Listed doc');
    const listed = await rooms.listDocuments(platform.companyId);
    expect(listed.map((d) => d.documentId)).toContain(doc.documentId);
    expect(roomIds.document(platform.companyId, doc.documentId)).toBe(`org:${platform.companyId}:doc:${doc.documentId}`);
  });

  describe('browser', () => {
    let pageA: Page;
    let pageB: Page;

    beforeAll(async () => {
      // Use an installed Chromium when Playwright's pinned build is absent (PLAYWRIGHT_CHROMIUM_EXECUTABLE).
      browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {});
      const context = await browser.newContext();
      pageA = await context.newPage();
      pageB = await context.newPage();
      const errors: string[] = [];
      pageA.on('pageerror', (e) => errors.push(e.message));
      await pageA.goto(platform.hostUrl);
      await pageA.getByLabel('Username').fill('alice');
      await pageA.getByLabel('Password').fill(PASSWORD);
      await pageA.getByRole('button', { name: 'Sign in (test)' }).click();
      await pageA.getByRole('navigation', { name: 'Main' }).waitFor();
      expect(errors).toEqual([]);
    });

    it('signs in and shows the company, with no Platform credential in web storage', async () => {
      await expect(pageA.locator('#alran-company').inputValue()).resolves.toBe(platform.companyId);
      const storage = await pageA.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie);
      expect(storage).not.toMatch(/ses_|x-ottili-session/);
    });

    it('runs an agent session and renders the live stream', async () => {
      await pageA.getByLabel('New session title').fill('Browser smoke');
      await pageA.locator('[data-action="create-session"]').click();
      await pageA.getByLabel('Prompt').fill('hello from the browser');
      await pageA.locator('[data-action="send"]').click();
      await pageA.locator('.alran-msg-user', { hasText: 'hello from the browser' }).waitFor();
      await pageA.locator('.alran-msg-assistant', { hasText: 'You said: hello from the browser' }).waitFor({ timeout: 30_000 });
      await pageA.locator('[data-tool-name="Read"]').waitFor();
      await pageA.locator('[data-turn-state="completed"]').waitFor({ timeout: 30_000 });
      await expect(pageA.locator('[data-stream-status]').getAttribute('data-stream-status')).resolves.toBe('open');
    });

    it('syncs a document between two tabs', async () => {
      await pageA.getByRole('button', { name: 'Documents' }).click();
      await pageA.getByLabel('New document title').fill('Two tab doc');
      await pageA.locator('[data-action="create-document"]').click();
      await pageA.waitForURL(/\?doc=/);
      const docUrl = pageA.url();
      const editorA = pageA.locator('[data-testid="document-editor"] [contenteditable="true"]').first();
      await editorA.waitFor({ timeout: 30_000 });
      await pageA.locator('[data-connection="connected"]').waitFor({ timeout: 30_000 });

      await pageB.goto(docUrl);
      const editorB = pageB.locator('[data-testid="document-editor"] [contenteditable="true"]').first();
      await editorB.waitFor({ timeout: 30_000 });
      await pageB.locator('[data-connection="connected"]').waitFor({ timeout: 30_000 });

      await editorA.click();
      await pageA.keyboard.type('Hello from tab A');
      await pageB.locator('[data-testid="document-editor"]', { hasText: 'Hello from tab A' }).waitFor({ timeout: 30_000 });

      await editorB.click();
      await pageB.keyboard.press('End');
      await pageB.keyboard.type(' and tab B');
      await pageA.locator('[data-testid="document-editor"]', { hasText: 'and tab B' }).waitFor({ timeout: 30_000 });
    });
  });
});

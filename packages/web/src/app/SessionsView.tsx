import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { services } from '../services';
import type { SignedIn } from './App';
import { FINAL_TURN_STATES, type AgentSession, type AgentTemplate, type AgentTurn, type PermissionMode } from '../platform/agentSessions';
import { applyEvent, emptyTranscript, liveTurnId, withUserPrompt, type TranscriptItem, type TranscriptState } from '../platform/agentEvents';
import { isReadOnlyMember } from '../platform/auth';
import { unifiedDiff } from '../platform/diff';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function SessionsView({ signedIn, defaultTemplate = null }: { signedIn: SignedIn; defaultTemplate?: string | null }) {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [templateId, setTemplateId] = useState(defaultTemplate ?? services.config.defaultTemplateId);
  const [mode, setMode] = useState<PermissionMode>('ask');
  const [gitUrl, setGitUrl] = useState('');
  const readOnly = isReadOnlyMember(signedIn.company);

  const load = useCallback(async () => {
    try {
      const page = await services.agent.list({ archived: showArchived });
      setSessions(page.sessions);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [showArchived]);

  useEffect(() => {
    void load();
    services.agent.templates().then((list) => {
      setTemplates(list);
      if (list.length > 0 && !list.some((t) => t.template_id === templateId)) setTemplateId(list[0].template_id);
    }, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  async function create() {
    try {
      const session = await services.agent.create({ templateId, title: title || undefined, permissionMode: mode, git: gitUrl.trim() ? { url: gitUrl.trim() } : undefined });
      setTitle('');
      setGitUrl('');
      setSessions((list) => [session, ...list]);
      setSelected(session.session_id);
    } catch (err) {
      setError(errorText(err));
    }
  }

  useEffect(() => {
    if (defaultTemplate) setTemplateId(defaultTemplate);
  }, [defaultTemplate]);

  const current = sessions.find((s) => s.session_id === selected) ?? null;

  return (
    <div className="alran-split alran-sessions">
      <aside className="alran-list" aria-label="Sessions">
        <div className="alran-toolbar" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <input className="alran-input" placeholder="New session title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="New session title" />
          <div style={{ display: 'flex', gap: 6 }}>
            <select className="alran-select" value={templateId} onChange={(e) => setTemplateId(e.target.value)} aria-label="Agent template" style={{ flex: 1 }}>
              {(templates.length > 0 ? templates : [{ template_id: templateId }]).map((t) => (
                <option key={t.template_id} value={t.template_id}>{t.title ?? t.template_id}</option>
              ))}
            </select>
            <select className="alran-select" value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)} aria-label="Permission mode">
              <option value="ask">Ask</option>
              <option value="auto">Auto</option>
              <option value="allow-all">Allow all</option>
              <option value="bypass-all">Bypass</option>
            </select>
          </div>
          <input className="alran-input" placeholder="Git repository URL (optional)" value={gitUrl} onChange={(e) => setGitUrl(e.target.value)} aria-label="Git repository URL" />
          <button className="alran-btn alran-btn-primary" onClick={() => void create()} disabled={readOnly} data-action="create-session">New session</button>
          <label className="alran-note"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived</label>
        </div>
        {error && <div className="alran-error" role="alert">{error}</div>}
        {sessions.map((s) => (
          <button key={s.session_id} className="alran-list-item" aria-selected={s.session_id === selected} onClick={() => setSelected(s.session_id)} data-session-id={s.session_id}>
            {s.title || 'Untitled session'}
            <small>{s.template_id} · {s.state}{s.archived ? ' · archived' : ''}</small>
          </button>
        ))}
        {sessions.length === 0 && !error && <p className="alran-note" style={{ padding: 12 }}>No sessions yet.</p>}
      </aside>
      {current ? (
        <SessionPanel key={current.session_id} session={current} readOnly={readOnly} onChanged={load} />
      ) : (
        <div className="alran-center alran-note">Select or create a session.</div>
      )}
    </div>
  );
}

type Action = { type: 'event'; event: Parameters<typeof applyEvent>[1] } | { type: 'prompt'; turnId: string | null; text: string } | { type: 'reset' };

function reducer(state: TranscriptState, action: Action): TranscriptState {
  if (action.type === 'event') return applyEvent(state, action.event);
  if (action.type === 'prompt') return withUserPrompt(state, action.turnId, action.text);
  return emptyTranscript();
}

function SessionPanel({ session, readOnly, onChanged }: { session: AgentSession; readOnly: boolean; onChanged: () => void }) {
  const [transcript, dispatch] = useReducer(reducer, undefined, emptyTranscript);
  const [streamStatus, setStreamStatus] = useState('connecting');
  const [turn, setTurn] = useState<AgentTurn | null>(null);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  // Live events: replay from the start, then follow; the client resumes with Last-Event-ID.
  useEffect(() => {
    const controller = new AbortController();
    void services.agent.stream(session.session_id, {
      signal: controller.signal,
      onEvent: (event) => dispatch({ type: 'event', event }),
      onStatus: (status, err) => {
        setStreamStatus(status);
        if (status === 'closed' && err) setError(errorText(err));
      },
    });
    return () => controller.abort();
  }, [session.session_id]);

  // Turn lifecycle is not on the event stream yet (#120); follow the active turn by reading it.
  useEffect(() => {
    if (!turn || FINAL_TURN_STATES.has(turn.state)) return;
    const timer = setInterval(() => {
      services.agent.getTurn(session.session_id, turn.turn_id).then(setTurn, () => {});
    }, 1500);
    return () => clearInterval(timer);
  }, [session.session_id, turn]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [transcript.items.length]);

  // After a reload the page has no turn object; the event stream still says which turn is open.
  const streamTurn = liveTurnId(transcript);
  const running = (turn !== null && !FINAL_TURN_STATES.has(turn.state) && transcript.turnStates[turn.turn_id] !== 'completed'
    && transcript.turnStates[turn.turn_id] !== 'failed' && transcript.turnStates[turn.turn_id] !== 'cancelled') || streamTurn !== null;

  async function send() {
    const text = prompt.trim();
    if (!text) return;
    setError(null);
    try {
      const posted = await services.agent.postTurn(session.session_id, text);
      dispatch({ type: 'prompt', turnId: posted.turn_id, text });
      setPrompt('');
      setTurn(posted);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function cancel() {
    const turnId = turn && !FINAL_TURN_STATES.has(turn.state) ? turn.turn_id : streamTurn;
    if (!turnId) return;
    try {
      setTurn(await services.agent.cancelTurn(session.session_id, turnId));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function act(action: () => Promise<unknown>) {
    try {
      await action();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const usage = transcript.usage;
  return (
    <section className="alran-session" aria-label="Session">
      <div className="alran-toolbar">
        <strong>{session.title || 'Untitled session'}</strong>
        <span className="alran-note" data-stream-status={streamStatus}>stream: {streamStatus}</span>
        {turn && <span className="alran-note" data-turn-state={turn.state}>turn: {turn.state}{turn.error_class ? ` (${turn.error_class})` : ''}</span>}
        {usage.used !== null && (
          <span className="alran-note">context {usage.used}{usage.size ? ` / ${usage.size}` : ''} tokens{usage.cost ? ` · ${usage.cost.amount} ${usage.cost.currency}` : ''}</span>
        )}
        <span style={{ flex: 1 }} />
        <button className="alran-btn" onClick={() => { const t = window.prompt('Rename session', session.title ?? ''); if (t) void act(() => services.agent.rename(session.session_id, t)); }}>Rename</button>
        <button className="alran-btn" onClick={() => void act(() => services.agent.setArchived(session.session_id, !session.archived))}>{session.archived ? 'Unarchive' : 'Archive'}</button>
        <button className="alran-btn" onClick={() => { if (window.confirm('Delete this session?')) void act(() => services.agent.remove(session.session_id)); }}>Delete</button>
      </div>
      <div className="alran-transcript" data-testid="transcript">
        {transcript.items.length === 0 && <p className="alran-note">No events yet.</p>}
        {transcript.items.map((item) => <TranscriptRow key={item.id} item={item} sessionId={session.session_id} readOnly={readOnly} onError={setError} />)}
        {running && <p className="alran-note" data-agent-working>The agent is working…</p>}
        {Object.keys(transcript.unknownEvents).length > 0 && (
          <p className="alran-note">Unrendered event types: {Object.entries(transcript.unknownEvents).map(([t, n]) => `${t} (${n})`).join(', ')}</p>
        )}
        <div ref={bottom} />
      </div>
      {error && <div className="alran-error" role="alert" style={{ margin: '0 16px' }}>{error}</div>}
      <div className="alran-composer">
        <textarea
          className="alran-textarea"
          placeholder={readOnly ? 'Your role is read-only in this company.' : 'Ask Alran…'}
          value={prompt}
          disabled={readOnly}
          aria-label="Prompt"
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
          }}
        />
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="alran-btn alran-btn-primary" onClick={() => void send()} disabled={readOnly || running || !prompt.trim()} data-action="send">Send</button>
          <button className="alran-btn" onClick={() => void cancel()} disabled={!running} data-action="cancel">Stop</button>
          <span className="alran-note" style={{ alignSelf: 'center' }}>Ctrl/Cmd+Enter to send. The agent runs in a sandbox on the Ottili Platform; model, permissions and instructions are in Settings.</span>
        </div>
      </div>
    </section>
  );
}

function PermissionRow({ item, sessionId, readOnly, onError }: { item: Extract<TranscriptItem, { kind: 'permission' }>; sessionId: string; readOnly: boolean; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  async function answer(optionId: string | null) {
    if (!item.requestId) return;
    setBusy(true);
    try {
      await services.workspace.answerPermission(sessionId, item.requestId, optionId ? { optionId } : { cancelled: true });
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const chosen = item.decision ? item.options.find((o) => o.optionId === item.decision?.optionId)?.name ?? item.decision.outcome : null;
  return (
    <div className="alran-tool alran-permission" data-permission-request={item.requestId ?? ''}>
      <strong>Permission requested:</strong> {item.title}
      {chosen ? (
        <div className="alran-note" data-permission-decision>Answered: {chosen}</div>
      ) : item.requestId && !readOnly ? (
        <div className="alran-permission-actions">
          {item.options.map((o) => (
            <button key={o.optionId} className={`alran-btn${o.kind.startsWith('allow') ? ' alran-btn-primary' : ''}`} disabled={busy} onClick={() => void answer(o.optionId)} data-permission-option={o.optionId}>{o.name}</button>
          ))}
          <button className="alran-btn" disabled={busy} onClick={() => void answer(null)}>Dismiss</button>
        </div>
      ) : (
        <div className="alran-note">Waiting for the session owner.</div>
      )}
    </div>
  );
}

function TranscriptRow({ item, sessionId, readOnly, onError }: { item: TranscriptItem; sessionId: string; readOnly: boolean; onError: (message: string) => void }) {
  switch (item.kind) {
    case 'user':
      return <div className="alran-msg alran-msg-user">{item.text}</div>;
    case 'assistant':
      return <div className="alran-msg alran-msg-assistant">{item.text}</div>;
    case 'thought':
      return <div className="alran-msg alran-msg-thought">{item.text}</div>;
    case 'tool':
      return (
        <div className="alran-tool" data-tool-name={item.name}>
          <strong>{item.name}</strong>
          {item.title && item.title !== item.name && <span className="alran-note"> {item.title}</span>}
          <span className={`alran-status alran-status-${item.status}`}>{item.status}</span>
          {item.locations.length > 0 && <div className="alran-note">{item.locations.join(', ')}</div>}
          {item.input !== undefined && <details><summary>Input</summary><pre>{JSON.stringify(item.input, null, 2)}</pre></details>}
          {item.text && <pre>{item.text}</pre>}
          {item.output !== undefined && <details><summary>Output</summary><pre>{typeof item.output === 'string' ? item.output : JSON.stringify(item.output, null, 2)}</pre></details>}
          {item.diffs.map((d) => (
            <details key={d.path} className="alran-diff" open>
              <summary>Changed {d.path}</summary>
              <pre>{unifiedDiff(d.oldText ?? '', d.newText)}</pre>
            </details>
          ))}
        </div>
      );
    case 'plan':
      return (
        <div className="alran-tool">
          <strong>Plan</strong>
          {item.entries.length > 0 ? (
            <ul>{item.entries.map((e, i) => <li key={i}>{e.status === 'completed' ? '[x]' : '[ ]'} {e.content}</li>)}</ul>
          ) : (
            <span className="alran-note"> {item.count} steps</span>
          )}
        </div>
      );
    case 'permission':
      return <PermissionRow item={item} sessionId={sessionId} readOnly={readOnly} onError={onError} />;
    case 'error':
      return <div className="alran-error" data-agent-error>{item.message}</div>;
    case 'turn-summary':
      return item.contentAvailable ? null : (
        <div className="alran-note" data-turn-summary>
          The agent finished this turn without a text answer{item.thoughtChars ? ` (${item.thoughtChars} characters of reasoning)` : ''}.
        </div>
      );
  }
}

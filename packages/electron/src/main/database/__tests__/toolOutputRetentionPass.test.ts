// @vitest-environment node
/**
 * Exercises the retention pass against a real in-memory better-sqlite3
 * database, because the invariants that matter here are about ROW SELECTION --
 * which rows the SQL admits and which it must never touch. A mocked handle
 * would assert the query I wrote rather than the query the database runs.
 */
import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { Database as SqliteDatabase } from 'better-sqlite3';
import {
  createToolOutputRetentionWork,
  createRawMessagePruneWork,
  createInitDedupWork,
  estimateReclaimableBytes,
} from '../toolOutputRetentionPass';

const NOW = Date.parse('2026-08-19T12:00:00.000Z');
const OLD = '2026-01-01T00:00:00.000Z';
const RECENT = '2026-08-18T00:00:00.000Z';
const BIG = 'stdout line\n'.repeat(4000);

/** An Alran Code ACP `session/update` notification, as the provider stores it. */
function acpUpdate(update: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-1', update } });
}

/** A completed Alran Code `bash` call whose stdout is `content`. */
function toolResult(content: string): string {
  return acpUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-bash',
    name: 'bash',
    kind: 'execute',
    status: 'completed',
    rawInput: { command: 'npm test' },
    rawOutput: {
      content: [{ type: 'text', text: content }],
      details: { processOutput: { stdout: content, stderr: '', exitCode: 0 } },
    },
  });
}

/** An Alran Code tool CALL: the file it writes is the user's content, never output. */
function toolUse(fileContent: string): string {
  return acpUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'call-write',
    name: 'write',
    kind: 'edit',
    status: 'pending',
    rawInput: { path: 'plan.md', content: fileContent },
  });
}

function makeDb(): SqliteDatabase {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE ai_sessions (id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE ai_agent_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      source TEXT NOT NULL,
      direction TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      message_kind TEXT
    );
    INSERT INTO ai_sessions (id, status)
      VALUES ('idle-session', 'idle'), ('live-session', 'running'), ('other-session', 'idle');
  `);
  return db;
}

function insert(
  db: SqliteDatabase,
  row: Partial<{
    session: string;
    createdAt: string;
    source: string;
    direction: string;
    content: string;
    kind: string;
    metadata: Record<string, unknown>;
  }>,
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_agent_messages
         (session_id, created_at, source, direction, content, metadata, message_kind)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.session ?? 'idle-session',
      row.createdAt ?? OLD,
      row.source ?? 'alran-code',
      row.direction ?? 'output',
      row.content ?? toolResult(BIG),
      row.metadata ? JSON.stringify(row.metadata) : null,
      row.kind ?? 'tool',
    );
  return Number(info.lastInsertRowid);
}

/** Insert at an explicit id, to lay out a deliberate id distribution. */
function insertAt(db: SqliteDatabase, id: number, content: string): void {
  db.prepare(
    `INSERT INTO ai_agent_messages (id, session_id, created_at, source, direction, content, message_kind)
     VALUES (?, 'idle-session', ?, 'alran-code', 'output', ?, 'tool')`,
  ).run(id, OLD, content);
}

/** Drive the chunk loop to completion, as runBackground would. */
function runPass(db: SqliteDatabase, retentionDays = 30) {
  let result: any = null;
  const work = createToolOutputRetentionWork(
    { retentionDays, now: () => NOW },
    (r) => { result = r; },
  );
  for (let i = 0; i < 100; i++) {
    if (work.chunk(db).done) break;
  }
  return result;
}

function contentOf(db: SqliteDatabase, id: number): string {
  return (db.prepare('SELECT content FROM ai_agent_messages WHERE id = ?').get(id) as any).content;
}

describe('tool output retention pass', () => {
  it('tombstones aged tool output and reports the bytes saved', () => {
    const db = makeDb();
    const id = insert(db, {});
    const before = contentOf(db, id).length;

    const result = runPass(db);

    expect(result.rewritten).toBe(1);
    expect(result.bytesSaved).toBeGreaterThan(before / 2);
    expect(contentOf(db, id)).toContain('Output discarded to reclaim disk');
  });

  it('resumes after startAfterId and reports the last id it examined', () => {
    const db = makeDb();
    const first = insert(db, {});
    const second = insert(db, {});
    const before = contentOf(db, first);

    let result: any = null;
    const work = createToolOutputRetentionWork(
      { retentionDays: 30, now: () => NOW, startAfterId: first },
      (r) => { result = r; },
    );
    for (let i = 0; i < 100 && !work.chunk(db).done; i++) { /* drive */ }

    expect(contentOf(db, first)).toBe(before);
    expect(result.rewritten).toBe(1);
    expect(result.lastId).toBe(second);
  });

  it('stops at the first row still inside the window, so that row is reached once it ages', () => {
    // Ids and timestamps do not rise together: an imported or copied row keeps
    // its old timestamp at a new id. Advancing the cursor to that row skipped
    // every younger row below it for good.
    const db = makeDb();
    const aged = insert(db, {});
    const young = insert(db, { createdAt: RECENT });
    const agedAtHighId = insert(db, {});

    const run = (now: number, startAfterId: number) => {
      let result: any = null;
      const work = createToolOutputRetentionWork(
        { retentionDays: 30, now: () => now, startAfterId },
        (r) => { result = r; },
      );
      for (let i = 0; i < 100 && !work.chunk(db).done; i++) { /* drive */ }
      return result;
    };

    const first = run(NOW, 0);
    expect(first.lastId).toBe(aged);
    expect(first.stoppedEarly).toBe(false);
    expect(contentOf(db, aged)).toContain('Output discarded to reclaim disk');

    const sixtyDaysLater = NOW + 60 * 24 * 60 * 60 * 1000;
    const second = run(sixtyDaysLater, first.lastId);
    expect(contentOf(db, young)).toContain('Output discarded to reclaim disk');
    expect(contentOf(db, agedAtHighId)).toContain('Output discarded to reclaim disk');
    expect(second.lastId).toBe(agedAtHighId);
  });

  it('walks past a row dated in the future instead of stopping at it forever', () => {
    const db = makeDb();
    insert(db, { createdAt: '2099-01-01T00:00:00.000Z' });
    const aged = insert(db, {});

    const result = runPass(db);

    expect(contentOf(db, aged)).toContain('Output discarded to reclaim disk');
    expect(result.lastId).toBe(aged);
  });


  it('never touches user prompts', () => {
    const db = makeDb();
    const id = insert(db, { direction: 'input', kind: 'user', content: toolResult(BIG) });
    const before = contentOf(db, id);

    runPass(db);

    expect(contentOf(db, id)).toBe(before);
  });

  it('never touches assistant text', () => {
    const db = makeDb();
    const id = insert(db, { kind: 'assistant', content: toolResult(BIG) });
    const before = contentOf(db, id);

    runPass(db);

    expect(contentOf(db, id)).toBe(before);
  });

  it('never touches a tool_use call, however large the file it wrote', () => {
    const db = makeDb();
    const id = insert(db, { content: toolUse('plan line\n'.repeat(8000)) });
    const before = contentOf(db, id);

    runPass(db);

    expect(contentOf(db, id)).toBe(before);
  });

  it('never touches rows newer than the retention window', () => {
    const db = makeDb();
    const id = insert(db, { createdAt: RECENT });
    const before = contentOf(db, id);

    runPass(db);

    expect(contentOf(db, id)).toBe(before);
  });

  it('never touches a session that is still running', () => {
    const db = makeDb();
    const id = insert(db, { session: 'live-session' });
    const before = contentOf(db, id);

    runPass(db);

    expect(contentOf(db, id)).toBe(before);
  });

  it('is idempotent across runs', () => {
    const db = makeDb();
    const id = insert(db, {});

    const first = runPass(db);
    const afterFirst = contentOf(db, id);
    const second = runPass(db);

    expect(first.rewritten).toBe(1);
    expect(second.rewritten).toBe(0);
    expect(contentOf(db, id)).toBe(afterFirst);
  });

  it('bounds every chunk rather than scanning the whole table', () => {
    // The regression this guards is an app hang, not a wrong value: an
    // unbounded scan of this table held the SQLite worker for 35s at a time.
    const db = makeDb();
    for (let i = 0; i < 900; i++) insert(db, {});

    const prepare = vi.spyOn(db, 'prepare');
    runPass(db);

    const selects = prepare.mock.calls
      .map((c) => String(c[0]))
      .filter((sql) => sql.includes('FROM ai_agent_messages'));
    expect(selects.length).toBeGreaterThan(0);
    for (const sql of selects) expect(sql).toContain('LIMIT');
  });

  it('estimates from a bounded sample without reading every row', () => {
    const db = makeDb();
    for (let i = 0; i < 50; i++) insert(db, {});

    const est = estimateReclaimableBytes(db, 30, NOW);

    expect(est.candidateRows).toBe(50);
    expect(est.estimatedBytesSaved).toBeGreaterThan(0);
    expect(est.sampledRows).toBeLessThanOrEqual(2000);
  });

  it('counts every candidate row rather than saturating at a cost guard', () => {
    // Regression: the count was once wrapped in LIMIT 1000000 as a cost guard.
    // On a real 10 GB store it saturated at exactly that value and reported
    // ~1.4 GB reclaimable instead of ~3.9 GB -- a wrong number that looks
    // precise and reads LOW, talking the user out of space they need.
    const db = makeDb();
    const total = 2500;
    for (let i = 0; i < total; i++) insert(db, {});

    const est = estimateReclaimableBytes(db, 30, NOW);

    expect(est.candidateRows).toBe(total);
    // Sampling still bounds the expensive half (the content reads).
    expect(est.sampledRows).toBeLessThan(total);
    // Extrapolation scales the sample to the FULL population.
    const expected = (est.sampleBytesSaved / est.sampledRows) * total;
    expect(est.estimatedBytesSaved).toBeCloseTo(expected, -3);
    expect(est.estimatedBytesSaved).toBeGreaterThan(est.sampleBytesSaved);
  });

  it('spreads its sample across the id range instead of one contiguous run', () => {
    // The defect behind NIM-3661. The sampler took the first N candidates after
    // each window cursor -- on the real install that was ~125 CONSECUTIVE ids
    // out of a 200,000-id window, eight times over, each run belonging to a
    // single session. Every probe landed in the same barren stretch and the
    // estimate reported 0 reclaimable against 1,020,087 candidate rows.
    //
    // Here the first 400 ids hold nothing worth reclaiming and the entire
    // reclaimable mass sits further up the id range, which is exactly the
    // layout the old sampler could not see past.
    const db = makeDb();
    for (let id = 1; id <= 400; id++) insertAt(db, id, toolResult('ok'));
    for (let id = 30_000; id < 30_400; id++) insertAt(db, id, toolResult(BIG));

    const est = estimateReclaimableBytes(db, 30, NOW);

    expect(est.candidateRows).toBe(800);
    expect(est.probesTaken).toBeGreaterThan(1);
    expect(est.sampleBytesSaved).toBeGreaterThan(0);
    expect(est.estimatedBytesSaved).toBeGreaterThan(0);
  });

  it('bounds each sampling probe above as well as below', () => {
    // A probe with only `id > ?` keeps scanning past its region hunting for
    // LIMIT matches, which is how a "bounded" estimate becomes a long scan on
    // a sparse table. Every sampling statement must carry an upper bound.
    const db = makeDb();
    for (let i = 0; i < 40; i++) insert(db, {});

    const prepare = vi.spyOn(db, 'prepare');
    estimateReclaimableBytes(db, 30, NOW);

    const samplers = prepare.mock.calls
      .map((c) => String(c[0]))
      .filter((sql) => sql.includes('m.content'));
    expect(samplers.length).toBeGreaterThan(0);
    for (const sql of samplers) {
      expect(sql).toContain('m.id > ?');
      expect(sql).toContain('m.id <= ?');
      expect(sql).toContain('LIMIT');
    }
  });

  it('never counts rows it would refuse to rewrite', () => {
    const db = makeDb();
    for (let i = 0; i < 10; i++) insert(db, {});
    insert(db, { direction: 'input', kind: 'user' });
    insert(db, { kind: 'assistant' });
    insert(db, { session: 'live-session' });
    insert(db, { createdAt: RECENT });

    expect(estimateReclaimableBytes(db, 30, NOW).candidateRows).toBe(10);
  });
});

describe('estimate confidence', () => {
  // A bare `estimatedBytesSaved: 0` means two completely different things --
  // "there is nothing to reclaim" and "I barely looked" -- and the second one
  // cost a full investigation before anyone questioned the number. The result
  // has to say which it is.
  it('says the sample found nothing rather than implying the table is clean', () => {
    const db = makeDb();
    for (let i = 0; i < 20; i++) insert(db, { content: toolResult('ok') });

    const est = estimateReclaimableBytes(db, 30, NOW);

    expect(est.candidateRows).toBe(20);
    expect(est.estimatedBytesSaved).toBe(0);
    expect(est.lowConfidence).toBe(true);
    expect(est.note).toMatch(/floor, not a guarantee/);
  });

  it('distinguishes an empty candidate set from an uninformative sample', () => {
    const db = makeDb();

    const est = estimateReclaimableBytes(db, 30, NOW);

    expect(est.candidateRows).toBe(0);
    expect(est.lowConfidence).toBe(false);
    expect(est.note).toMatch(/No rows are old enough/);
  });

  it('reports coverage so a thin sample cannot pass as a survey', () => {
    const db = makeDb();
    for (let i = 0; i < 300; i++) insert(db, {});

    const est = estimateReclaimableBytes(db, 30, NOW);

    expect(est.sampleCoverage).toBeGreaterThan(0);
    expect(est.sampleCoverage).toBeLessThanOrEqual(1);
    expect(est.probesTaken).toBeGreaterThan(0);
  });
});

/** Drive the prune lane to completion, as runBackground would. */
function runPrune(db: SqliteDatabase, retentionDays = 30, ignoreAge = false) {
  let result: any = null;
  const work = createRawMessagePruneWork(
    { retentionDays, ignoreAge, now: () => NOW },
    (r) => { result = r; },
  );
  for (let i = 0; i < 100; i++) {
    if (work.chunk(db).done) break;
  }
  return result;
}

function runInitDedup(db: SqliteDatabase) {
  let result: any = null;
  const work = createInitDedupWork({ now: () => NOW }, (r) => { result = r; });
  for (let i = 0; i < 100; i++) {
    if (work.chunk(db).done) break;
  }
  return result;
}

const exists = (db: SqliteDatabase, id: number): boolean =>
  db.prepare('SELECT 1 FROM ai_agent_messages WHERE id = ?').get(id) !== undefined;

const initFrame = (n: number) =>
  JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', tools: Array(n).fill('Tool') });

/** The start of a turn: the provider logs the user's prompt before it runs. */
const turnStart = (db: SqliteDatabase, session = 'idle-session') =>
  insert(db, { session, direction: 'input', kind: 'user', content: 'go' });

const textDelta = (db: SqliteDatabase, session = 'idle-session', createdAt = OLD) => insert(db, {
  session, kind: 'meta', createdAt,
  content: acpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial answer' } }),
});

const thoughtDelta = (db: SqliteDatabase, session = 'idle-session') => insert(db, {
  session, kind: 'meta',
  content: acpUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'let me think' } }),
});

/** What `HeadlessCliAgentProvider.storeAssistantResponse` writes at `complete`. */
const turnFinal = (db: SqliteDatabase, session = 'idle-session') => insert(db, {
  session, kind: 'assistant',
  metadata: { eventType: 'item.completed' },
  content: JSON.stringify({
    type: 'item.completed',
    item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] },
  }),
});

describe('raw message prune lane', () => {
  it('deletes an aged text delta its own turn superseded and reports why', () => {
    const db = makeDb();
    turnStart(db);
    const delta = textDelta(db);
    turnFinal(db);

    const result = runPrune(db);

    expect(result.deleted).toBe(1);
    expect(result.byReason).toEqual({ alranCodeTextDelta: 1 });
    expect(result.bytesFreed).toBeGreaterThan(0);
    expect(exists(db, delta)).toBe(false);
  });

  // Every guard the tombstone lane has, the prune lane must have too -- it is
  // strictly more destructive.
  it('never touches recent rows, input, live sessions, or rendering frames', () => {
    const db = makeDb();
    turnStart(db);
    const survivors = [
      textDelta(db, 'idle-session', RECENT),
      insert(db, { direction: 'input', kind: 'user', content: acpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }) }),
      insert(db, { content: toolResult(BIG) }),
      insert(db, { content: toolUse('x') }),
    ];
    turnFinal(db);
    turnStart(db, 'live-session');
    survivors.push(textDelta(db, 'live-session'));
    turnFinal(db, 'live-session');

    const result = runPrune(db);

    expect(result.deleted).toBe(0);
    for (const id of survivors) expect(exists(db, id)).toBe(true);
  });

  it('is idempotent', () => {
    const db = makeDb();
    turnStart(db);
    textDelta(db);
    turnFinal(db);
    expect(runPrune(db).deleted).toBe(1);
    expect(runPrune(db).deleted).toBe(0);
  });

  // The classifier calls a delta "superseded by the turn-final item.completed",
  // and that row is written from exactly one place: the provider's
  // `case 'complete':`. A turn the user cancels, or whose CLI dies mid-stream,
  // never reaches it -- and then these deltas are the ONLY record of what the
  // assistant said. `id`-ordered storage makes "a later item.completed exists in
  // this session" true for such a turn as long as SOME later turn completed, so
  // three turns is the smallest layout that shows the guard.
  it('does not let a later turn vouch for a cancelled turn between two completed ones', () => {
    const db = makeDb();

    turnStart(db);
    const turnAdelta = textDelta(db);
    turnFinal(db);

    turnStart(db);
    const cancelledTurnBdelta = textDelta(db);

    turnStart(db);
    const turnCdelta = textDelta(db);
    turnFinal(db);

    runPrune(db);

    expect(exists(db, cancelledTurnBdelta)).toBe(true);
    // The turns that did complete are still reclaimed, so the guard is scoped
    // rather than simply refusing everything.
    expect(exists(db, turnAdelta)).toBe(false);
    expect(exists(db, turnCdelta)).toBe(false);
  });

  // The turn-final item.completed carries assistant text and no reasoning, so a
  // thought delta is the sole copy of the agent's thinking even for a turn that
  // completed perfectly.
  it('never deletes a reasoning delta, even for a turn that completed', () => {
    const db = makeDb();

    turnStart(db);
    const thought = thoughtDelta(db);
    const text = textDelta(db);
    turnFinal(db);

    const result = runPrune(db);

    expect(exists(db, thought)).toBe(true);
    expect(exists(db, text)).toBe(false);
    expect(result.keptAwaitingTurnFinal).toBe(0);
  });

  // A session with no prompt rows is a session whose turn boundaries were lost,
  // not one that had no turns.
  it('keeps deltas in a session whose turn boundaries were never logged', () => {
    const db = makeDb();
    const orphaned = textDelta(db);
    turnFinal(db);

    const result = runPrune(db);

    expect(exists(db, orphaned)).toBe(true);
    expect(result.keptAwaitingTurnFinal).toBe(1);
  });

  it('prunes a delta only once its own turn stored a final message', () => {
    const db = makeDb();

    turnStart(db);
    const completedTurn = textDelta(db);
    // A row of a removed provider is never a candidate and never a proof.
    const otherProvider = insert(db, {
      source: 'claude-code', kind: 'meta',
      content: acpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }),
    });
    const final = turnFinal(db);
    // Cancelled last turn: a completion exists in this session, but before it.
    turnStart(db);
    const cancelledTurn = textDelta(db);
    // A session that never completed a turn at all.
    turnStart(db, 'other-session');
    const neverCompleted = textDelta(db, 'other-session');

    const result = runPrune(db);

    expect(exists(db, completedTurn)).toBe(false);
    for (const id of [otherProvider, final, cancelledTurn, neverCompleted]) {
      expect(exists(db, id)).toBe(true);
    }
    expect(result.keptAwaitingTurnFinal).toBe(2);
    expect(result.byReason.alranCodeTextDelta).toBe(1);
  });

  // A frame that renders nothing renders nothing on the day it is written, so
  // this lane can drop the age gate. The session-status guard is what actually
  // protects a turn in flight, and it still applies.
  it('with ignoreAge, takes recent dead frames but still spares live sessions', () => {
    const db = makeDb();
    turnStart(db);
    const recentDelta = textDelta(db, 'idle-session', RECENT);
    const realOutput = insert(db, { content: toolResult(BIG), createdAt: RECENT });
    turnFinal(db);
    turnStart(db, 'live-session');
    const liveDelta = textDelta(db, 'live-session', RECENT);
    turnFinal(db, 'live-session');

    const result = runPrune(db, 30, true);

    expect(result.deleted).toBe(1);
    expect(exists(db, recentDelta)).toBe(false);
    expect(exists(db, liveDelta)).toBe(true);
    expect(exists(db, realOutput)).toBe(true);
  });
});

describe('claude-code init dedup lane', () => {
  it('keeps the newest init per session and deletes the rest', () => {
    const db = makeDb();
    const first = insert(db, { content: initFrame(5), kind: 'system', source: 'claude-code' });
    const second = insert(db, { content: initFrame(6), kind: 'system', source: 'claude-code' });
    const newest = insert(db, { content: initFrame(7), kind: 'system', source: 'claude-code' });
    const otherSession = insert(db, {
      content: initFrame(2), kind: 'system', session: 'live-session', source: 'claude-code',
    });

    const result = runInitDedup(db);

    expect(result.deleted).toBe(2);
    expect(exists(db, first)).toBe(false);
    expect(exists(db, second)).toBe(false);
    // Newest survives, and a running session is never touched at all.
    expect(exists(db, newest)).toBe(true);
    expect(exists(db, otherSession)).toBe(true);
    expect(result.bytesFreed).toBeGreaterThan(0);
  });

  it('leaves a session with a single init alone, and is idempotent', () => {
    const db = makeDb();
    const only = insert(db, { content: initFrame(4), kind: 'system', source: 'claude-code' });
    expect(runInitDedup(db).deleted).toBe(0);
    expect(exists(db, only)).toBe(true);
  });
});

import { parseIdentities } from '../../src/bus/pins.js';
import { visualResolver } from '../../src/observe/context.js';
import { preloadedThemes } from '../helpers/themes.js';
import { loadThemePack } from 'familiar-theme';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectSnapshot } from '../../src/bus/projection.js';
import { planWindowSignals } from '../../integrations/niri/signal.js';
import { EMPTY_SESSIONS } from '../../src/bus/sessions.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEvent, normalizeEvent } from 'relay';

const generation = 'generation-1';
const handle = { platform: 'linux', host: 'host', bootId: 'boot', pid: 42, start: '123' };
const context = { cwd: '/repo', projectKey: 'familiar-key', project: 'repo', remote: null, repoRoot: '/repo/wt', repositoryRoot: '/repo', projectColor: '#123456', family: null, role: null };
const row = (sid, extra = {}) => ({
  id: `codex:${sid}`, harness: 'codex', sessionId: sid, scope: 'session',
  process: handle, cwd: '/repo', repoRoot: '/repo', remote: null, projectKey: 'relay-key',
  project: 'repo', state: 'working', updatedAt: 1000, ...extra,
});
const snapshot = (...rows) => ({ schema: 2, generation, revision: 10, agents: Object.fromEntries(rows.map((r) => [r.id, r])) });
const basis = (agent, gen = generation) => ({ generation: gen, agentId: agent.id, process: agent.process, cwd: agent.cwd });
const prepared = (agent, extra = {}) => ({ basis: basis(agent), terminal: { pid: 100, starttime: 200 }, context, ...extra });
const session = (agent, extra = {}) => ({
  sessionId: agent.sessionId, agentId: agent.id, harness: agent.harness,
  basis: basis(agent), ...context, pid: 100, starttime: 200,
  seq: 1, admitted: 1, state: agent.state, updatedAt: agent.updatedAt, ...extra,
});
const prior = (...records) => ({ ...structuredClone(EMPTY_SESSIONS), sessions: Object.fromEntries(records.map((r) => [r.sessionId, r])) });
const ended = (record, seq) => ({ sessionId: record.sessionId, harness: record.harness, project: record.project, pid: record.pid, starttime: record.starttime, seq });
const visuals = async (sessions) => ({ intent: Object.fromEntries(Object.keys(sessions).map((sid) => [sid, { visual: sid }])), faults: new Map() });
const project = (options = {}) => projectSnapshot({ snapshot: snapshot(), prior: prior(), priorIntent: {}, seq: 5, mode: 'full', event: null, prepared: null, resolveVisuals: visuals, ...options });

test('a fresh prepared event admits its session with every context and terminal field', async () => {
  const a = row('a');
  const result = await project({ snapshot: snapshot(a), event: { sessionId: 'a' }, prepared: prepared(a) });
  assert.deepEqual(result.sessions.sessions.a, session(a, { seq: 5, admitted: 5 }));
  assert.deepEqual(result.sessions.registry, { generation, revision: 10 });
  assert.deepEqual(result.intent, { a: { visual: 'a' } });
  assert.deepEqual(result.capture, { prev: null, next: result.sessions.sessions.a });
  assert.equal(result.stale, false);
});

// `seq` moves on every event and state change, so it is no arrival order; `admitted` is
// the seq at which a record entered sessions.json, kept while it stays (the local state contract).
test('a new record is admitted at its seq, keeps it while it stays, and is admitted again on return', async () => {
  const a = row('a');
  const admit = await project({ snapshot: snapshot(a), event: { sessionId: 'a' }, prepared: prepared(a), seq: 5 });
  assert.equal(admit.sessions.sessions.a.admitted, 5);
  const done = row('a', { state: 'done', updatedAt: 2000 });
  const changed = await project({ snapshot: snapshot(done), prior: admit.sessions, seq: 9 });
  assert.deepEqual([changed.sessions.sessions.a.seq, changed.sessions.sessions.a.admitted], [9, 5]);
  const event = await project({ snapshot: snapshot(done), prior: changed.sessions, seq: 10,
    event: { sessionId: 'a' }, prepared: prepared(done) });
  assert.deepEqual([event.sessions.sessions.a.seq, event.sessions.sessions.a.admitted], [10, 5]);
  const dropped = await project({ snapshot: snapshot(row('b')), prior: event.sessions, seq: 11, mode: 'drop-only' });
  assert.equal(Object.hasOwn(dropped.sessions.sessions, 'a'), false);
  const back = await project({ snapshot: snapshot(a), prior: dropped.sessions, seq: 12,
    event: { sessionId: 'a' }, prepared: prepared(a) });
  assert.equal(back.sessions.sessions.a.admitted, 12);
});

// A record written before admission existed has no arrival order to recover: its next
// projection, full or drop-only, gives it the current seq, which it then keeps.
test('a pre-change record without admitted gets the current seq once', async () => {
  const a = row('a');
  const b = row('b');
  const old = prior(session(a), session(b));
  for (const record of Object.values(old.sessions)) delete record.admitted;
  const reconciled = await project({ snapshot: snapshot(a, b), prior: old, seq: 7 });
  assert.deepEqual([reconciled.sessions.sessions.a.admitted, reconciled.sessions.sessions.b.admitted], [7, 7]);
  const later = await project({ snapshot: snapshot(row('a', { state: 'idle', updatedAt: 3000 }), b),
    prior: reconciled.sessions, seq: 8 });
  assert.deepEqual([later.sessions.sessions.a.seq, later.sessions.sessions.a.admitted], [8, 7]);
  const teardown = await project({ snapshot: snapshot(a), prior: old, seq: 4, mode: 'drop-only' });
  assert.deepEqual(Object.keys(teardown.sessions.sessions), ['a']);
  assert.equal(teardown.sessions.sessions.a.admitted, 4);
});

test('an unadmitted registry agent without prepared enrichment is not projected', async () => {
  const result = await project({ snapshot: snapshot(row('a')) });
  assert.deepEqual(result.sessions.sessions, {});
  assert.deepEqual(result.intent, {});
});

test('the projection depends on the snapshot, not on the seq order', async () => {
  const a = row('a', { state: 'done', updatedAt: 2000 });
  const first = await project({ snapshot: snapshot(a), event: { sessionId: 'a' }, prepared: prepared(a), seq: 20 });
  const second = await project({ snapshot: snapshot(a), prior: first.sessions, seq: 10 });
  assert.equal(second.sessions.sessions.a.state, 'done');
  assert.equal(second.sessions.sessions.a.updatedAt, 2000);
  assert.equal(second.sessions.sessions.a.seq, 20);
  const newer = row('a', { state: 'idle', updatedAt: 3000 });
  const third = await project({ snapshot: snapshot(newer), prior: second.sessions, seq: 11 });
  assert.equal(third.sessions.sessions.a.state, 'idle');
  assert.equal(third.sessions.sessions.a.updatedAt, 3000);
});

test('projection preserves the Niri winner through reconcile and unrelated events', async () => {
  const a = row('a');
  const b = row('b');
  const c = row('c');
  const resolveVisuals = async (sessions) => ({
    intent: Object.fromEntries(Object.entries(sessions).map(([sid, record]) => [sid, {
      current: { state: record.state, urgency: record.state === 'done' ? 'notice' : 'none',
        motion: 'static', motionPolicy: 'full', color: { base: '#123456' }, identity: { theme: 'cats', member: sid } },
      expiresAt: null, after: null,
    }])), faults: new Map(),
  });
  let previous = prior(session(a), session(b, { seq: 2 }), session(c, { seq: 3 }));
  let signals = { sent: new Map(), states: new Map() };
  const resync = (sessions, intent) => {
    signals = planWindowSignals({ intent, sessions: sessions.sessions,
      sessionWindows: { a: { windowId: 7 }, b: { windowId: 7 } },
      windows: [{ id: 7, signal: { sources: ['familiar'] } }],
      ...signals, now: 1000,
    });
    return signals;
  };
  resync(previous, (await resolveVisuals(previous.sessions)).intent);
  assert.equal(JSON.parse(signals.sent.get(7)).tag, 'cats/b');
  for (const options of [
    { seq: 4 },
    { seq: 5, event: { sessionId: 'c' }, prepared: prepared(c) },
  ]) {
    const result = await project({ snapshot: snapshot(a, b, c), prior: previous, resolveVisuals, ...options });
    resync(result.sessions, result.intent);
    assert.equal(JSON.parse(signals.sent.get(7)).tag, 'cats/b');
    assert.deepEqual(signals.commands, [], 'no winner change or completion pulse');
    assert.equal(result.sessions.sessions.a.seq, 1);
    assert.equal(result.sessions.sessions.b.seq, 2);
    previous = result.sessions;
  }
  const ownEvent = await project({ snapshot: snapshot(a, b, c), prior: previous, resolveVisuals,
    seq: 6, event: { sessionId: 'a' }, prepared: prepared(a) });
  resync(ownEvent.sessions, ownEvent.intent);
  assert.equal(ownEvent.sessions.sessions.a.seq, 6);
  assert.equal(ownEvent.sessions.sessions.b.seq, 2);
  assert.equal(JSON.parse(signals.sent.get(7)).tag, 'cats/a');
  assert.equal(signals.commands.some(({ args }) => args[0] === 'pulse-window-signal'), false);

  const doneB = row('b', { state: 'done', updatedAt: 2000 });
  const changed = await project({ snapshot: snapshot(a, doneB, c), prior: ownEvent.sessions, resolveVisuals, seq: 7 });
  resync(changed.sessions, changed.intent);
  assert.equal(changed.sessions.sessions.a.seq, 6);
  assert.equal(changed.sessions.sessions.b.seq, 7);
  assert.equal(JSON.parse(signals.sent.get(7)).tag, 'cats/b');
  assert.deepEqual(signals.commands.filter(({ args }) => args[0] === 'pulse-window-signal').map(({ args }) => args[6]), ['done']);
  const unchanged = await project({ snapshot: snapshot(a, doneB, c), prior: changed.sessions, resolveVisuals, seq: 8 });
  resync(unchanged.sessions, unchanged.intent);
  assert.equal(unchanged.sessions.sessions.b.seq, 7);
  assert.deepEqual(signals.commands, []);
});

test('changed state or timestamp advances ordering without an own event', async () => {
  const a = row('a');
  for (const update of [{ state: 'idle' }, { updatedAt: 2000 }]) {
    const result = await project({ snapshot: snapshot(row('a', update)), prior: prior(session(a)), seq: 5 });
    assert.equal(result.sessions.sessions.a.seq, 5);
  }
});

test('stale enrichment is discarded for a changed process, cwd or generation', async () => {
  const a = row('a', { state: 'done', updatedAt: 2000 });
  const changes = [
    { ...basis(a), process: { ...handle, start: '999' } },
    { ...basis(a), cwd: '/old' },
    { ...basis(a), generation: 'old-generation' },
  ];
  for (const staleBasis of changes) {
    const enrichment = prepared(a, { basis: staleBasis, context: { ...context, project: 'stale-project' } });
    const kept = await project({ snapshot: snapshot(a), prior: prior(session(a)), event: { sessionId: 'a' }, prepared: enrichment });
    assert.equal(kept.stale, true);
    assert.equal(kept.sessions.sessions.a.project, 'repo');
    assert.equal(kept.sessions.sessions.a.state, 'done');
    assert.equal(kept.capture, null);
    assert.equal(kept.sessions.sessions.a.seq, 1, 'stale event does not reorder unchanged session');
    const old = session(a, { basis: staleBasis });
    const dropped = await project({ snapshot: snapshot(a), prior: prior(old), event: { sessionId: 'a' }, prepared: enrichment });
    assert.equal(dropped.stale, true);
    assert.deepEqual(dropped.sessions.sessions, {});
    assert.deepEqual(dropped.intent, {});
    assert.deepEqual(dropped.sessions.ended.a, ended(old, 5));
    assert.equal(dropped.capture, null);
    const unadmitted = await project({ snapshot: snapshot(a), event: { sessionId: 'a' }, prepared: enrichment });
    assert.deepEqual(unadmitted.sessions.sessions, {});
  }
});

test('a row whose basis moved since admission leaves the projection on reconcile', async () => {
  const old = session(row('a'));
  const result = await project({ snapshot: snapshot(row('a', { cwd: '/moved' })), prior: prior(old) });
  assert.deepEqual(result.sessions.sessions, {});
  assert.deepEqual(result.sessions.ended.a, ended(old, 5));
  assert.equal(result.capture, null);
});

test('session-end drop-only copies survivors and intent unchanged and never resolves visuals', async () => {
  const a = session(row('a'));
  const b = session(row('b'), { pid: 101 });
  const p = prior(a, b);
  const priorIntent = { a: { visual: 'old-a' }, b: { visual: 'old-b' } };
  const result = await project({ snapshot: snapshot(row('b', { cwd: '/changed', state: 'done' }), row('unadmitted')), prior: p, priorIntent, mode: 'drop-only', event: { sessionId: 'a' }, resolveVisuals: () => assert.fail('must not resolve') });
  assert.deepEqual(result.sessions.sessions, { b });
  assert.deepEqual(result.intent, { b: priorIntent.b });
  assert.deepEqual(result.sessions.ended.a, ended(a, 5));
  assert.deepEqual(result.capture, { prev: ended(a, 5), next: null });
  assert.deepEqual(p, prior(a, b));
  assert.deepEqual(priorIntent.a, { visual: 'old-a' });
});

test('removal by another observer preserves ended evidence for its own drop-only capture', async () => {
  const a = session(row('a'));
  const b = session(row('b'), { pid: 101 });
  const first = await project({ snapshot: snapshot(row('b')), prior: prior(a, b), event: { sessionId: 'b' } });
  const second = await project({ snapshot: snapshot(row('b')), prior: first.sessions, priorIntent: first.intent, mode: 'drop-only', seq: 6, event: { sessionId: 'a' } });
  assert.deepEqual(second.capture, { prev: ended(a, 5), next: null });
  assert.deepEqual(second.sessions.ended.a, ended(a, 5));
});

test('no ended entry when a present session owns the same terminal process', async () => {
  const a = session(row('a'));
  const b = row('b');
  const result = await project({ snapshot: snapshot(b), prior: prior(a), prepared: prepared(b), event: { sessionId: 'b' } });
  assert.deepEqual(result.sessions.ended, {});
  const teardown = await project({ snapshot: snapshot(b), prior: result.sessions, priorIntent: result.intent, mode: 'drop-only', event: { sessionId: 'a' } });
  assert.deepEqual(teardown.capture, { prev: null, next: null });
});

test('an admitted session with the same terminal retires a matching ended entry', async () => {
  const a = session(row('a'));
  const p = prior();
  p.ended.a = ended(a, 2);
  const b = row('b');
  const result = await project({ snapshot: snapshot(b), prior: p, event: { sessionId: 'b' }, prepared: prepared(b) });
  assert.deepEqual(result.sessions.ended, {});
});

test('re-admission under the same id replaces its ended entry', async () => {
  const a = row('a');
  const p = prior();
  p.ended.a = ended(session(a, { pid: 999 }), 2);
  const result = await project({ snapshot: snapshot(a), prior: p, event: { sessionId: 'a' }, prepared: prepared(a) });
  assert.deepEqual(result.sessions.ended, {});
  assert.deepEqual(result.capture.prev, p.ended.a);
  assert.equal(result.capture.next.pid, 100);
});

test('a visual fault omits intent but keeps the session including capture.next', async () => {
  const a = row('a');
  const result = await project({ snapshot: snapshot(a), prepared: prepared(a), event: { sessionId: 'a' }, resolveVisuals: async (records) => {
    assert.ok(records.a);
    return { intent: {}, faults: new Map([['a', 'missing sprite']]) };
  } });
  assert.ok(result.sessions.sessions.a);
  assert.equal(result.capture.next, result.sessions.sessions.a);
  assert.deepEqual(result.intent, {});
  assert.equal(result.faults.get('a'), 'missing sprite');
});

test('worker rows fold into their root, taking the latest state and updatedAt', async () => {
  const root = row('a');
  const worker = row('worker', { scope: 'worker', root: root.id, state: 'needs-input', updatedAt: 3000 });
  const orphan = row('orphan', { scope: 'worker', root: 'codex:missing', updatedAt: 4000 });
  const result = await project({ snapshot: snapshot(root, worker, orphan), event: { sessionId: 'a' }, prepared: prepared(root) });
  assert.deepEqual(Object.keys(result.sessions.sessions), ['a']);
  assert.equal(result.sessions.sessions.a.state, 'needs-input');
  assert.equal(result.sessions.sessions.a.updatedAt, 3000);
  assert.deepEqual(result.sessions.sessions.a.basis, basis(root));
  const newerRoot = row('a', { state: 'done', updatedAt: 5000 });
  const next = await project({ snapshot: snapshot(newerRoot, worker), prior: result.sessions, seq: 6 });
  assert.equal(next.sessions.sessions.a.state, 'done');
  assert.equal(next.sessions.sessions.a.updatedAt, 5000);
  assert.equal(next.sessions.sessions.a.seq, 6);
  const folded = await project({ snapshot: snapshot(root, worker), prior: prior(session(root)), seq: 7 });
  assert.equal(folded.sessions.sessions.a.seq, 7);
  const stable = await project({ snapshot: snapshot(root, worker), prior: folded.sessions, seq: 8 });
  assert.equal(stable.sessions.sessions.a.seq, 7);
});

test('a sessionId shared by two agents is a collision', async () => {
  const a = row('a');
  const other = row('a', { id: 'claude-code:a', harness: 'claude-code' });
  for (const admitted of [a, other]) {
    const old = session(admitted);
    const result = await project({ snapshot: snapshot(a, other), prior: prior(old), event: { sessionId: 'a' }, prepared: prepared(a) });
    assert.deepEqual(result.sessions.sessions, {});
    assert.deepEqual(result.intent, {});
    assert.deepEqual(result.sessions.ended.a, ended(old, 5));
    assert.match(result.diagnostics.join('\n'), /codex:a/);
    assert.match(result.diagnostics.join('\n'), /claude-code:a/);
  }
});

test('a null snapshot projects to no sessions and preserves cleanup evidence', async () => {
  const a = session(row('a'));
  const result = await project({ snapshot: null, prior: prior(a) });
  assert.deepEqual(result.sessions.sessions, {});
  assert.deepEqual(result.sessions.ended.a, ended(a, 5));
  assert.equal(result.sessions.registry, null);
});

test('generation reset drops absent sessions and records the new registry', async () => {
  const a = session(row('a'));
  const result = await project({ snapshot: { ...snapshot(row('b')), generation: 'new-generation', revision: 1 }, prior: prior(a) });
  assert.deepEqual(result.sessions.sessions, {});
  assert.deepEqual(result.sessions.ended.a, ended(a, 5));
  assert.deepEqual(result.sessions.registry, { generation: 'new-generation', revision: 1 });
});

test('session ids that name object properties stay ordinary session keys', async () => {
  const a = row('__proto__');
  const result = await project({ snapshot: snapshot(a), event: { sessionId: '__proto__' }, prepared: prepared(a) });
  assert.deepEqual(result.capture.prev, null);
  assert.deepEqual(result.sessions.sessions.__proto__, session(a, { seq: 5, admitted: 5 }));
  assert.deepEqual(Object.keys(result.intent), ['__proto__']);
});

test('a reused terminal pid with a different starttime does not retire cleanup evidence', async () => {
  const a = session(row('a'));
  const b = row('b');
  const result = await project({ snapshot: snapshot(b), prior: prior(a), event: { sessionId: 'b' }, prepared: prepared(b, { terminal: { pid: 100, starttime: 999 } }) });
  assert.deepEqual(result.sessions.ended.a, ended(a, 5));
});

test('drop-only preserves surviving visual faults and existing cleanup evidence', async () => {
  const a = session(row('a'));
  const b = session(row('b'));
  const p = prior(b);
  p.ended.a = ended(a, 2);
  const result = await project({ snapshot: snapshot(row('b')), prior: p, priorIntent: {}, mode: 'drop-only', event: { sessionId: 'a' }, resolveVisuals: () => assert.fail('must not resolve') });
  assert.deepEqual(result.intent, {});
  assert.deepEqual(result.sessions.sessions.b, b);
  assert.deepEqual(result.sessions.ended.a, ended(a, 2));
  assert.deepEqual(result.capture, { prev: ended(a, 2), next: null });
});

test('prepared enrichment whose row disappeared is stale and cannot emit', async () => {
  const a = row('a');
  const result = await project({ snapshot: null, prior: prior(session(a)), event: { sessionId: 'a' }, prepared: prepared(a) });
  assert.equal(result.stale, true);
  assert.equal(result.capture, null);
  assert.deepEqual(result.sessions.sessions, {});
});

// Worktree pin precedence survives the relay snapshot -> presentation -> intent boundary.
test('projection keeps checkout labels and repository anchors for path and remote pins', async () => {
  const pack = await loadThemePack(new URL('../fixtures/theme-pack', import.meta.url).pathname);
  const cases = [
    { pins: [{ path: '/fixture/api', slot: 7 }], remote: null, slot: 7 },
    { pins: [{ path: '/fixture/api', slot: 7 }, { path: '/fixture/fix-api', slot: 3 }], remote: null, slot: 3 },
    { pins: [{ path: '/fixture/api', slot: 7 }, { path: '/fixture/fix-api', slot: 3 }, { remote: 'github.com/example/api', slot: 6 }], remote: 'github.com/example/api', slot: 6 },
    { pins: [{ path: '/fixture/fix-api', slot: 3 }], remote: 'github.com/example/api', slot: 3 },
  ];
  for (const { pins, remote, slot } of cases) {
    const a = row('a');
    const ctx = { cwd: '/fixture/fix-api/src', repoRoot: '/fixture/fix-api', repositoryRoot: '/fixture/api',
      remote, projectKey: remote ?? '/fixture/api', project: 'fix-api', projectColor: null, family: null, role: null };
    const result = await project({ snapshot: snapshot(a), event: { sessionId: 'a' }, prepared: prepared(a, { context: ctx }),
      resolveVisuals: visualResolver({ themes: preloadedThemes({ fixture: pack }), catalog: parseIdentities(JSON.stringify({ identities: pins })),
        tone: { mode: 'dark', satScale: 1 }, motionPolicy: 'full' }),
    });
    assert.deepEqual(result.faults, new Map());
    const record = result.sessions.sessions.a;
    assert.equal(record.repoRoot, '/fixture/fix-api');
    assert.equal(record.repositoryRoot, '/fixture/api');
    assert.equal(record.remote, remote);
    assert.equal(record.projectKey, remote ?? '/fixture/api');
    assert.equal(record.project, 'fix-api');
    assert.equal(result.intent.a.current.identity.slot, slot);
    assert.equal(result.intent.a.current.identity.project, 'fix-api');
    assert.equal(result.intent.a.current.identity.member, 'pip');
    assert.equal(result.intent.a.current.identity.projectColor, null);
  }
});

for (const { name, steps } of [
  { name: 'a Stop with a shell running and its idle prompt both project idle', steps: [
    { nativeEvent: 'Stop', types: ['shell'], state: 'idle' },
    { nativeEvent: 'Notification:idle_prompt', state: 'idle' },
  ] },
  { name: 'an agent Stop projects working and an idle prompt projects the published state', steps: [
    { nativeEvent: 'Stop', types: ['subagent'], state: 'working' },
    { nativeEvent: 'Notification:idle_prompt', state: ['working', 'needs-input'] },
  ] },
  { name: 'mixed work, a shell-only Stop and a Stop with nothing running project working, idle and done', steps: [
    { nativeEvent: 'Stop', types: ['subagent', 'shell'], state: 'working' },
    { nativeEvent: 'Stop', types: ['shell'], state: 'idle' },
    { nativeEvent: 'Stop', types: [], state: 'done' },
  ] },
]) test(name, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'familiar-background-projection-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pack = await loadThemePack(new URL('../fixtures/theme-pack', import.meta.url).pathname);
  const processHandle = { ...handle, bootId: '11111111-1111-4111-8111-111111111111' };
  const options = {
    paths: { stateDir: dir, agentsPath: join(dir, 'agents.json'), lockPath: join(dir, 'agents.lock') },
    processOps: { handleOf: () => processHandle, probe: () => ({ status: 'alive' }) },
    resolveSessionPid: () => 42, gitContext: async () => ({ repoRoot: '/repo', remote: null }),
    now: () => 1000,
  };
  let previous = prior();
  for (const { nativeEvent, types, state } of steps) {
    const event = normalizeEvent('claude-code', nativeEvent, JSON.stringify({
      session_id: 'a', cwd: '/repo',
      ...(types ? { background_tasks: types.map((type, i) => ({ id: `task-${i}`, type, status: 'running', description: 'background work' })) } : {}),
    }));
    const { snapshot } = await applyEvent(event, options);
    const result = await project({ snapshot, prior: previous, event,
      prepared: { ...prepared(snapshot.agents[event.agentId]), basis: basis(snapshot.agents[event.agentId], snapshot.generation) },
      resolveVisuals: visualResolver({ themes: preloadedThemes({ fixture: pack }), catalog: { identities: [] }, tone: { mode: 'dark', satScale: 1 }, motionPolicy: 'full' }),
    });
    assert.deepEqual(result.faults, new Map());
    const expected = Array.isArray(state) ? snapshot.agents[event.agentId].state : state;
    if (Array.isArray(state)) assert.ok(state.includes(expected), expected);
    assert.equal(result.intent.a.current.state, expected, nativeEvent);
    assert.equal(result.sessions.sessions.a.state, expected, nativeEvent);
    assert.equal(Object.hasOwn(result.sessions.sessions.a, 'background'), false);
    previous = result.sessions;
  }
});

test('stored Claude agent-only idle prompts preserve both published states', async () => {
  for (const state of ['working', 'needs-input']) {
    const agent = row('a', { id: 'claude-code:a', harness: 'claude-code', state,
      background: { agents: 1, other: 0 } });
    const result = await project({ snapshot: snapshot(agent), prior: prior(session(agent, { state: 'working' })) });
    assert.equal(result.sessions.sessions.a.state, state);
  }
});

// The status line's agent token: the root row's own background count, before any folding.
test('a root row\'s background agents ride on its session record', async () => {
  const a = row('a', { background: { agents: 3, other: 1 } });
  const admitted = await project({ snapshot: snapshot(a), event: { sessionId: 'a' }, prepared: prepared(a) });
  assert.deepEqual(admitted.sessions.sessions.a, session(a, { seq: 5, admitted: 5, agents: 3 }));
  const reconciled = await project({ snapshot: snapshot(a), prior: admitted.sessions, seq: 6 });
  assert.equal(reconciled.sessions.sessions.a.agents, 3);
});

test('zero, missing, malformed background, and a worker\'s background add no agents key', async () => {
  const backgrounds = [
    { agents: 0, other: 2 }, undefined, null, { agents: -1, other: 0 }, { agents: 1.5, other: 0 },
    { agents: '2', other: 0 }, { other: 1 },
  ];
  for (const background of backgrounds) {
    const a = row('a', background === undefined ? {} : { background });
    // A prior record that carried a count loses it once the row reports none.
    const result = await project({ snapshot: snapshot(a), prior: prior(session(a, { agents: 2 })) });
    assert.equal(Object.hasOwn(result.sessions.sessions.a, 'agents'), false, JSON.stringify(background));
  }
  const root = row('a');
  const worker = row('worker', { scope: 'worker', root: root.id, background: { agents: 4, other: 0 } });
  const result = await project({ snapshot: snapshot(root, worker), event: { sessionId: 'a' }, prepared: prepared(root) });
  assert.equal(Object.hasOwn(result.sessions.sessions.a, 'agents'), false);
});

test('a worker newer than its root does not change the root\'s agents', async () => {
  const root = row('a', { background: { agents: 3, other: 0 } });
  const worker = row('worker', { scope: 'worker', root: root.id, state: 'needs-input', updatedAt: 3000,
    background: { agents: 7, other: 0 } });
  const result = await project({ snapshot: snapshot(root, worker), event: { sessionId: 'a' }, prepared: prepared(root) });
  assert.equal(result.sessions.sessions.a.state, 'needs-input');
  assert.equal(result.sessions.sessions.a.agents, 3);
});

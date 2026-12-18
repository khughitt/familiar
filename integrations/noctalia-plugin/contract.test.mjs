// The Noctalia plugin's contract, executed: every production Luau entry and module runs
// under the pinned Luau 0.743 runtime inside tests/fixtures/noctalia-host.luau, a mock of
// Noctalia 5.3.0's host. Fixtures are real: attention states from the production reducer
// and store writer, `familiar attention status` output from the real CLI, and workspace
// feeds from the coordinator's own reducer and latest-value writer. Mocked host
// contracts do not prove Wayland layout, gestures or native latency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crashCount as nodeCrashCount, healthStatus as nodeHealthStatus, normaliseCrashes } from '../../src/attention/store.js';
import { writeJsonAtomic } from '../../src/bus/store.js';
import { attentionByWorkspace } from '../niri/attention.js';
import { createLatestWriter, reduceTopology } from '../niri/topology.js';
import { createRegistry, nativeEvent, traceAttention } from '../../tests/helpers/attention.js';
import { LUAU, requireLuau, runLuau } from '../../tests/helpers/luau.mjs';

const BIN = fileURLToPath(new URL('../../bin/familiar', import.meta.url));
const MANIFEST = fileURLToPath(new URL('./plugin.toml', import.meta.url));
const HOME = '/home/tester';
const STATE = `${HOME}/.local/state/familiar`;
const BOOT = '11111111-1111-4111-8111-111111111111';
const SOCKET = '/run/user/1000/niri.wayland-1.sock';
const T0 = 1_000_000;
const EPOCH = { bootId: BOOT, desktopSession: SOCKET };
const bytesOf = (value) => `${JSON.stringify(value, null, 2)}\n`;

// --- fixtures -------------------------------------------------------------------------------

const niriRow = (id, idx, output, extra = {}) => ({
  id, idx, name: null, output, is_urgent: false, is_active: false, is_focused: false, active_window_id: 1, ...extra,
});
// Output A (DP-1) is focused on 10; output B (HDMI-A-1) also has a workspace at index 2.
const OUTPUTS = [
  niriRow(10, 1, 'DP-1', { is_active: true, is_focused: true }), niriRow(11, 2, 'DP-1', { name: 'code' }),
  niriRow(20, 1, 'HDMI-A-1', { is_active: true }), niriRow(21, 2, 'HDMI-A-1', { is_urgent: true }),
];
const topologyAt = (writtenAt, rows = OUTPUTS, extra = {}) => ({
  ...reduceTopology(null, { WorkspacesChanged: { workspaces: rows } }, { now: writtenAt, instanceId: 'coordinator-1', epoch: EPOCH }),
  ...extra,
});
const healthAt = (writtenAt, extra = {}) => ({ schema: 2, instanceId: 'coordinator-1', epoch: EPOCH, owner: { pid: 77, start: '1' }, writtenAt, stopped: false, crashedAt: [], ...extra });

// A live desktop: an approval from codex root `a` on output B's workspace 21, a Claude
// input on output A's 11, a Codex worker approval and a withheld completion on 11.
function attentionScene() {
  const t = traceAttention({ start: T0 - 100_000 });
  const r = createRegistry({ now: () => t.now });
  t.observe([]);
  const send = (harness, native, ids) => {
    const event = nativeEvent(harness, native, ids);
    r.apply(event);
    t.observe(r.rows(), event);
  };
  send('codex', 'PermissionRequest', { session: 'a' });
  send('claude-code', 'Notification:idle_prompt', { session: 'b' });
  send('codex', 'UserPromptSubmit', { session: 'c' });
  send('codex', 'SubagentStart', { session: 'c', worker: 'w1' });
  send('codex', 'PermissionRequest', { session: 'c', worker: 'w1' });
  send('codex', 'Stop', { session: 'c' });
  t.desktop({ focused: '10', origins: { 'codex:a': '21', 'claude-code:b': '11', 'codex:c': '11' } });
  return { t, send, r };
}

// Files, decoded literals and environment for one Luau run. `events` replace a file's
// bytes at a virtual time; every byte string gets its decoded literal.
function desktop({ state, topology, health, events = [], env = {}, extraDecoded = [] }) {
  /** @type {Record<string, string>} */
  const files = { '/proc/sys/kernel/random/boot_id': `${BOOT}\n` };
  const decoded = {};
  const put = (target, path, value) => {
    if (value === undefined) return;
    const bytes = typeof value === 'string' ? value : bytesOf(value);
    target[path] = bytes;
    if (typeof value !== 'string') decoded[bytes] = value;
  };
  put(files, `${STATE}/attention.json`, state);
  put(files, `${STATE}/niri-workspaces.json`, topology);
  put(files, `${STATE}/attention-health.json`, health);
  const timed = events.map(({ at, file, value }) => {
    const bytes = value === null ? null : (typeof value === 'string' ? value : bytesOf(value));
    if (value !== null && typeof value !== 'string') decoded[bytes] = value;
    return { at, path: `${STATE}/${file}`, ...(bytes === null ? { remove: true } : { bytes }) };
  });
  for (const value of extraDecoded) decoded[JSON.stringify(value)] = value;
  return { files, decoded, events: timed, env: /** @type {Record<string, string>} */ ({ HOME, NIRI_SOCKET: SOCKET, ...env }) };
}

const PRELUDE = `
local D = fixture("desktop")
for path, bytes in D.files do Host.files[path] = bytes end
for bytes, value in D.decoded do Host.decoded[bytes] = value end
for name, value in D.env do Host.env[name] = value end
for _, event in D.events do
  Host.at(event.at - Host.now, function()
    if event.remove then Host.files[event.path] = nil else Host.files[event.path] = event.bytes end
  end)
end
local P = Host.module("presentation")
local function argvOf(record) return record.argv end
`;
const luau = (body, fixtures) => runLuau(`${PRELUDE}\n${body}`, { fixtures: { desktop: desktop(fixtures) } });
const out = (result) => result.emitted;

// A steady, healthy desktop: feed refreshed every second, heartbeat every two.
function steady(state, until = 30_000, rows = OUTPUTS) {
  const events = [];
  for (let at = T0 + 1000; at <= T0 + until; at += 1000) events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at, rows) });
  for (let at = T0 + 2000; at <= T0 + until; at += 2000) events.push({ at, file: 'attention-health.json', value: healthAt(at) });
  return { state, topology: topologyAt(T0, rows), health: healthAt(T0), events };
}

// --- prerequisites ----------------------------------------------------------------------------

test('the pinned Luau runtime is provisioned, and a missing one fails with its setup route', () => {
  assert.equal(requireLuau(), LUAU);
  const probe = spawnSync(LUAU, ['--version'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  assert.equal(probe.error, undefined);
});

test('the manifest declares the plugin, its three entries and API level 34', () => {
  const manifest = readFileSync(MANIFEST, 'utf8');
  for (const line of ['id = "khughitt/familiar"', 'plugin_api = 34', 'id = "workspaces"', 'entry = "widget.luau"',
    'id = "alerts"', 'entry = "panel.luau"', 'id = "attention"', 'entry = "service.luau"']) {
    assert.ok(manifest.includes(line), line);
  }
  assert.match(manifest, /^version = "\d+\.\d+\.\d+"$/m);
  assert.match(manifest, /^dependencies = \["familiar"\]$/m);
  assert.equal(/middle\s*=/.test(manifest), false, 'middle click stays the host settings gesture');
});

// --- pure presentation, against the real producers ------------------------------------------------

test('validateView accepts the real CLI status JSON with its nulls dropped, and rejects bad schemas', async () => {
  const { t } = attentionScene();
  const dir = mkdtempSync(join(tmpdir(), 'familiar-plugin-status-'));
  try {
    await writeJsonAtomic(join(dir, 'attention.json'), t.state);
    const status = spawnSync(process.execPath, [BIN, 'attention', 'status'], { encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, FAMILIAR_STATE_DIR: dir, NIRI_SOCKET: SOCKET } });
    assert.equal(status.status, 0, status.stderr);
    const view = JSON.parse(status.stdout);
    assert.equal(view.health.record, null);
    const [result] = out(runLuau(`
      local P = Host.module("presentation")
      local view = fixture("view")
      local ok, err = P.validateView(view)
      local bad = table.clone(view)
      bad.schema = 2
      local _, badErr = P.validateView(bad)
      emit({ ok = ok ~= nil, err = err, badErr = badErr, recordDropped = view.health.record == nil,
        instanceKept = view.desktop.instanceId == "coordinator-1" })
    `, { fixtures: { view } }));
    assert.deepEqual(result, { ok: true, badErr: 'attention view: expected schema 1', recordDropped: true, instanceKept: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('healthStatus in Luau is the Node rule', () => {
  const live = { now: 55_000, instanceId: 'c1', bootId: 'b1', desktopSession: '/s' };
  const health = { schema: 2, instanceId: 'c1', epoch: { bootId: 'b1', desktopSession: '/s' }, owner: { pid: 7, start: '1' }, writtenAt: 50_000, stopped: false, crashedAt: [] };
  /** @type {[any, any][]} */
  const cases = [
    [health, live], [null, live], [health, { ...live, now: 60_001 }], [{ ...health, writtenAt: 55_001 }, live],
    [health, { ...live, instanceId: 'c2' }], [health, { ...live, bootId: null }],
    [{ ...health, extra: 1 }, live], [{ ...health, owner: { pid: 7, start: '01' } }, live],
    [{ ...health, schema: 1 }, live], [{ ...health, schema: 3 }, live], [{ ...health, stopped: 'no' }, live],
    [{ ...health, stopped: true }, live], [{ ...health, crashedAt: [10, 50_000] }, live], [{ ...health, crashedAt: [5, 4] }, live],
    [{ ...health, crashedAt: [50_001] }, live], [{ ...health, crashedAt: [1.5] }, live], [{ ...health, crashedAt: [-1] }, live],
    [{ ...health, crashedAt: Array.from({ length: 9 }, () => 1) }, live], [{ ...health, crashedAt: Array.from({ length: 8 }, () => 1) }, live],
    [{ ...health, writtenAt: 700_000, crashedAt: [99_999] }, { ...live, now: 700_000 }],
    [{ ...health, writtenAt: 700_000, crashedAt: [100_000, 700_000] }, { ...live, now: 700_000 }],
    [{ ...health, crashedAt: { a: 1 } }, live],
  ];
  const expected = cases.map(([record, options]) => nodeHealthStatus(record, options));
  const [actual] = out(runLuau(`
    local P = Host.module("presentation")
    local results = {}
    for i, case in fixture("cases") do results[i] = P.healthStatus(case.record, case.live) end
    emit(results)
  `, { fixtures: { cases: cases.map(([record, options]) => ({ record, live: { ...options, bootId: options.bootId ?? undefined } })) } }));
  assert.deepEqual(actual, expected);
});

test('crashCount in Luau is the Node rule', () => {
  const W = 700_000;
  const live = { now: W, bootId: 'b1', desktopSession: '/s' };
  const record = (extra = {}) => ({ schema: 2, instanceId: 'c1', epoch: { bootId: 'b1', desktopSession: '/s' }, owner: { pid: 7, start: '1' },
    writtenAt: W, stopped: false, crashedAt: [], ...extra });
  /** @type {[any, any][]} */
  const cases = [
    [record({ crashedAt: [W - 5, W - 4] }), live], [record(), live], [record({ crashedAt: [W - 5, W - 4], stopped: true }), live],
    [record({ crashedAt: [W - 5, W - 4] }), { ...live, bootId: 'b2' }], [record({ crashedAt: [W - 5, W - 4] }), { ...live, desktopSession: '/other' }],
    [record({ crashedAt: [W - 5, W - 4] }), { ...live, bootId: null }], [record({ crashedAt: [W - 5, W - 4] }), { ...live, desktopSession: '' }],
    [record({ epoch: { bootId: 'b1', desktopSession: null }, crashedAt: [W - 5] }), { ...live, desktopSession: null }],
    [null, live], [record({ schema: 1, crashedAt: [W - 5, W - 4] }), live], [record({ crashedAt: [W - 4, W - 5] }), live],
    [record({ crashedAt: [W - 600_001] }), live], [record({ extra: 1 }), live], [record({ crashedAt: { a: 1 } }), live],
    [record({ crashedAt: [W - 600_000, W - 5] }), live], [record({ crashedAt: [W - 600_000, W - 5] }), { ...live, now: W + 1 }],
    [record({ crashedAt: [W - 10, W] }), { ...live, now: W - 5 }],
    [record({ crashedAt: Array.from({ length: 8 }, (_, i) => W - 8 + i) }), live],
  ];
  const expected = cases.map(([health, options]) => nodeCrashCount(health, options) ?? 'null');
  assert.deepEqual(expected.slice(0, 3), [2, 0, 2]);
  const [actual] = out(runLuau(`
    local P = Host.module("presentation")
    local results = {}
    for i, case in fixture("cases") do
      local count = P.crashCount(case.record, case.live)
      results[i] = if count == nil then "null" else count
    end
    emit(results)
  `, { fixtures: { cases: cases.map(([health, options]) => ({ record: health, live: options })) } }));
  assert.deepEqual(actual, expected);
});

test('the unstable label names the count, and the cap as 8 or more', () => {
  const [result] = out(runLuau(`
    local P = Host.module("presentation")
    emit({ two = P.unstableLabel(2), eight = P.unstableLabel(8), notice = P.UNSTABLE_NOTICE, threshold = P.UNSTABLE_CRASHES })
  `));
  assert.deepEqual(result, {
    two: 'Agent alerts unstable — the coordinator crashed 2 times in 10 minutes; alerts arriving at each crash may be lost',
    eight: 'Agent alerts unstable — the coordinator crashed 8 or more times in 10 minutes; alerts arriving at each crash may be lost',
    notice: 'Agent alerts unstable — the coordinator keeps crashing',
    threshold: 2,
  });
});

test('Luau marker rules agree with the Node statement of them on the same state', () => {
  const { t } = attentionScene();
  const node = attentionByWorkspace(t.state);
  const [luauView] = out(luau(`
    local view = Host.decoded[Host.files["${STATE}/attention.json"]]
    emit(P.attentionByWorkspace(view))
  `, { state: t.state }));
  // The fixture's encoder writes an empty table as {}; an empty ID list is still a list.
  const list = (ids) => (Array.isArray(ids) ? ids : []);
  const shape = (group) => ({ kind: group.kind ?? null, winnerId: group.winnerId ?? null, count: group.count,
    episodeIds: list(group.episodeIds), diagnosticIds: list(group.diagnosticIds),
    dismissedDiagnosticIds: list(group.dismissedDiagnosticIds) });
  for (const [workspace, group] of Object.entries(node.workspaces)) {
    assert.deepEqual(shape({ kind: null, winnerId: null, ...luauView.workspaces[workspace] }), shape(group), workspace);
  }
  assert.deepEqual(Object.keys(luauView.workspaces).sort(), Object.keys(node.workspaces).sort());
  assert.equal(node.workspaces['11'].kind, 'needs-approval'); // the worker's approval outranks the input
  assert.equal(node.workspaces['11'].diagnosticIds.length, 1);
});

test('pills are scoped to their output, keep native urgency apart and explain themselves', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    local view = Host.decoded[Host.files["${STATE}/attention.json"]]
    local topology = Host.decoded[Host.files["${STATE}/niri-workspaces.json"]]
    local b = P.pillsFor(view, topology, "HDMI-A-1", { now = Host.now })
    local a = P.pillsFor(view, topology, "DP-1", { now = Host.now })
    local ids = {}
    for _, pill in b do table.insert(ids, pill.workspaceId) end
    local by = {}
    for _, pill in b do by[pill.workspaceId] = pill end
    for _, pill in a do by[pill.workspaceId] = pill end
    emit({ outputB = ids, urgent21 = by["21"].urgent, kind21 = by["21"].kind, accent21 = by["21"].accent,
      tooltip21 = by["21"].tooltip, tooltip11 = by["11"].tooltip, withheld11 = by["11"].withheld, label11 = by["11"].label,
      dismiss21 = P.dismissIds(by["21"]), dismiss11 = P.dismissIds(by["11"]), empty20 = by["20"].kind == nil })
  `, { state: t.state, topology: topologyAt(T0) }));
  const outputAWorkspace = '11';
  const pillsForOutputB = result.outputB.map((workspaceId) => ({ workspaceId }));
  assert.equal(pillsForOutputB.some((p) => p.workspaceId === outputAWorkspace), false);
  assert.deepEqual(result.outputB, ['20', '21']);
  assert.equal(result.urgent21, true);
  assert.equal(result.kind21, 'needs-approval');
  const view = { approvalLabel: result.tooltip21.split(' — ')[0] };
  assert.equal(view.approvalLabel, 'Approval requested — response unconfirmed'.split(' — ')[0]);
  assert.match(result.tooltip21, /^Approval requested — response unconfirmed — agent session, observed \d+ (s|min|h) ago/);
  assert.match(result.tooltip21, /Right-click to dismiss current alerts/);
  assert.match(result.tooltip11, /Claude sub-agents share one session here/);
  assert.match(result.tooltip11, /Completion withheld — worker status unconfirmed: codex:w1 needs-approval/);
  assert.match(result.tooltip11, /worker w1/);
  assert.equal(result.withheld11, true);
  assert.equal(result.label11, 'code');
  assert.deepEqual(result.dismiss21, [Object.values(t.state.episodes).find((e) => t.state.sources[e.sourceKey].agentId === 'codex:a').id]);
  assert.equal(result.dismiss11.length, 3);
  assert.equal(result.empty20, true);
});

test('feed rows refuse unsafe IDs and untrusted feeds are named', () => {
  const [result] = out(runLuau(`
    local P = Host.module("presentation")
    local rows, err = P.rowsFromNiri({ { id = 9007199254740992, idx = 1, is_active = true, is_focused = true, is_urgent = false } })
    local okRows = P.rowsFromNiri({ { id = 9007199254740991, idx = 1, is_active = true, is_focused = true, is_urgent = false, output = "DP-1" } })
    local live = { now = 5000, bootId = "b", desktopSession = "s" }
    local base = { schema = 1, instanceId = "c", revision = 1, writtenAt = 4000, connected = true, epoch = { bootId = "b", desktopSession = "s" }, workspaces = {} }
    local function with(change) local t = table.clone(base); for k, v in change do t[k] = v end; return t end
    emit({ unsafe = err, safeId = okRows[1].id,
      trusted = P.topologyTrust(base, live), missing = P.topologyTrust(nil, live),
      stale = P.topologyTrust(with({ writtenAt = 2999 }), live), future = P.topologyTrust(with({ writtenAt = 5001 }), live),
      disconnected = P.topologyTrust(with({ connected = false }), live), invalid = P.topologyTrust(with({ schema = 2 }), live),
      mismatched = P.topologyTrust(with({ epoch = { bootId = "other", desktopSession = "s" } }), live) })
  `));
  assert.deepEqual(result, { unsafe: 'niri workspaces: malformed workspace', safeId: '9007199254740991', trusted: 'trusted', missing: 'missing',
    stale: 'stale', future: 'future', disconnected: 'disconnected', invalid: 'invalid', mismatched: 'mismatched' });
});

// --- service and widget together ------------------------------------------------------------------

test('a click on output B focuses its captured stable ID; the active highlight follows the feed', () => {
  const { t } = attentionScene();
  const scene = steady(t.state);
  scene.events.push({ at: T0 + 5500, file: 'niri-workspaces.json', value: topologyAt(T0 + 5500, OUTPUTS.map((row) => ({ ...row,
    is_focused: row.id === 21, is_active: row.output === 'HDMI-A-1' ? row.id === 21 : row.is_active }))) });
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "" } end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    local a = Host.widget("DP-1")
    Host.advance(3000)
    b:click("ws-21")
    local before = b:find("ws-21").props.selected
    Host.advance(3000)
    emit({ leftClick = Host.processes[#Host.processes], keysB = b:keys("ws-"), keysA = a:keys("ws-"),
      before = before, after = b:find("ws-21").props.selected })
  `, scene));
  const outputBWorkspaceIdString = '21';
  assert.deepEqual(result.leftClick.argv, ['familiar', 'niri', 'focus', outputBWorkspaceIdString]);
  assert.equal(result.leftClick.timeout, 2000);
  assert.deepEqual(result.keysB.sort(), ['ws-20', 'ws-21']);
  assert.deepEqual(result.keysA.sort(), ['ws-10', 'ws-11']);
  assert.deepEqual([result.before, result.after], [false, true]);
});

test('right click dismisses exactly the captured IDs; a newer request on that workspace survives', () => {
  const { t, send } = attentionScene();
  const first = structuredClone(t.state);
  send('codex', 'PermissionRequest', { session: 'd' });
  t.desktop({ focused: '10', origins: { 'codex:a': '21', 'claude-code:b': '11', 'codex:c': '11', 'codex:d': '21' } });
  const scene = steady(first);
  scene.events.push({ at: T0 + 4100, file: 'attention.json', value: t.state });
  const capturedId = Object.values(first.episodes).find((e) => first.sources[e.sourceKey].agentId === 'codex:a').id;
  const newId = Object.values(t.state.episodes).find((e) => t.state.sources[e.sourceKey].agentId === 'codex:d').id;
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "" } end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(3000)
    local stale = b:find("ws-21").props.onRightClick
    Host.advance(3000)
    stale("", "")
    local staleClick = Host.processes[#Host.processes]
    b:click("ws-21", "onRightClick")
    emit({ staleClick = staleClick, current = Host.processes[#Host.processes] })
  `, scene));
  const rightClick = result.staleClick;
  assert.deepEqual(rightClick.argv, ['familiar', 'attention', 'dismiss', capturedId]);
  const newConcurrentIdWasDismissed = rightClick.argv.includes(newId);
  assert.equal(newConcurrentIdWasDismissed, false);
  assert.deepEqual(result.current.argv.slice(0, 3), ['familiar', 'attention', 'dismiss']);
  assert.deepEqual(result.current.argv.slice(3).sort(), [capturedId, newId].sort());
});

test('the Alerts panel scrolls its sections under a fixed title, so every workspace stays reachable', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "" } end
    Host.service()
    Host.advance(3000)
    local panel = Host.openPanel()
    Host.advance(1000)
    local function keysUnder(node, into)
      for _, child in node.children do
        if child.props.key then table.insert(into, child.props.key) end
        keysUnder(child, into)
      end
      return into
    end
    local root = panel.tree
    local scroll = root.children[2]
    local direct = {}
    for _, child in root.children do table.insert(direct, child.type .. ":" .. tostring(child.props.key)) end
    emit({ direct = direct, rootGrow = root.props.flexGrow, grow = scroll and scroll.props.flexGrow, inScroll = keysUnder(scroll or { children = {} }, {}) })
  `, steady(t.state)));
  assert.deepEqual(result.direct, ['label:title', 'scroll:sections']);
  // The host measures a child without flexGrow at its natural height, so both the root
  // and the scroll must grow for the scroll to be bounded by the panel.
  assert.equal(result.rootGrow, 1);
  assert.equal(result.grow, 1);
  const sections = result.inScroll.filter((key) => key.startsWith('section-')).sort();
  assert.deepEqual(sections, ['section-11', 'section-21']);
});

test('the Alerts panel dismisses per workspace when right click is intercepted', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "" } end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(3000)
    b:click("alerts")
    local opened = Host.panels[#Host.panels]
    local panel = Host.openPanel()
    Host.advance(1000)
    panel:click("dismiss-21")
    emit({ opened = opened.id, dismiss = Host.processes[#Host.processes].argv, keys = panel:keys("dismiss-") })
  `, steady(t.state)));
  const captured = Object.values(t.state.episodes).find((e) => t.state.sources[e.sourceKey].agentId === 'codex:a').id;
  assert.equal(result.opened, 'khughitt/familiar:alerts');
  const panelDismissWorksWithRightClickIntercepted = JSON.stringify(result.dismiss) === JSON.stringify(['familiar', 'attention', 'dismiss', captured]);
  assert.equal(panelDismissWorksWithRightClickIntercepted, true);
  assert.deepEqual(result.keys.sort(), ['dismiss-11', 'dismiss-21']);
});

test('with the coordinator dead, navigation and highlight continue but attribution is withdrawn', () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 30_000);
  scene.events = scene.events.filter((e) => e.file !== 'attention-health.json');
  scene.events.push({ at: T0 + 20_500, file: 'niri-workspaces.json', value: topologyAt(T0 + 20_500, OUTPUTS.map((row) => ({ ...row,
    is_focused: row.id === 20, is_active: row.output === 'HDMI-A-1' ? row.id === 20 : row.is_active }))) });
  for (let at = T0 + 21_000; at <= T0 + 30_000; at += 1000) {
    scene.events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at, OUTPUTS.map((row) => ({ ...row,
      is_focused: row.id === 20, is_active: row.output === 'HDMI-A-1' ? row.id === 20 : row.is_active }))) });
  }
  const [result] = out(luau(`
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(5000)
    local healthyTooltip = b:find("ws-21").props.tooltip
    Host.advance(20000)
    emit({ healthyTooltip = healthyTooltip, deadTooltip = b:find("ws-21").props.tooltip,
      focused20 = b:find("ws-20").props.selected, health = b:find("status-health") ~= nil,
      healthTip = b:find("status-health") and b:find("status-health").props.tooltip })
  `, scene));
  assert.match(result.healthyTooltip, /Approval requested/);
  assert.equal(result.deadTooltip.includes('Approval requested'), false);
  const activeHighlightStillUpdatesWithCoordinatorDead = result.focused20 === true;
  assert.equal(activeHighlightStillUpdatesWithCoordinatorDead, true);
  assert.equal(result.health, true);
  assert.equal(result.healthTip, 'Agent alerts disconnected — toasts unavailable');
});

test('a lost feed falls back to a bounded read-only Niri query, and late replies cannot regress recovery', () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 2000);
  const fallbackRows = OUTPUTS.map((row) => ({ ...row, is_focused: row.id === 21, is_active: row.output === 'HDMI-A-1' ? row.id === 21 : row.is_active }));
  // The feed returns at +9000 (fresh), after a fallback query that is still in flight.
  for (let at = T0 + 9000; at <= T0 + 12_000; at += 1000) scene.events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at) });
  for (let at = T0 + 2000; at <= T0 + 12_000; at += 2000) scene.events.push({ at, file: 'attention-health.json', value: healthAt(at) });
  scene.extraDecoded = [fallbackRows];
  const [result] = out(luau(`
    local slow = false
    Host.processHandler = function(argv)
      if argv[1] == "niri" then return { exitCode = 0, stdout = ${JSON.stringify(JSON.stringify(fallbackRows))}, delay = if slow then 600 else 5 } end
      return { exitCode = 0, stdout = "" }
    end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(6000)
    local starts = {}
    local overlap = false
    local inflight = 0
    for _, record in Host.processes do if record.argv[1] == "niri" then table.insert(starts, record.at) end end
    local nav = b:find("status-nav")
    local fallbackFocus = b:find("ws-21").props.selected
    slow = true
    Host.advance(3200)
    Host.advance(1000)
    emit({ argv = Host.processes[1].argv, timeout = Host.processes[1].timeout, starts = starts,
      navTip = nav and nav.props.tooltip, fallbackFocus = fallbackFocus,
      recovered = b:find("status-nav") == nil, recoveredFocus = b:find("ws-21").props.selected,
      attribution = string.find(b:find("ws-21").props.tooltip or "", "Approval requested", 1, true) ~= nil })
  `, scene));
  assert.deepEqual(result.argv, ['niri', 'msg', '-j', 'workspaces']);
  assert.equal(result.timeout, 2000);
  const gaps = result.starts.slice(1).map((at, i) => at - result.starts[i]);
  assert.ok(gaps.length >= 6, `${gaps.length} fallback queries`);
  assert.ok(gaps.every((gap) => gap >= 250), JSON.stringify(gaps));
  assert.equal(result.navTip, 'Workspace feed reconnecting');
  assert.equal(result.fallbackFocus, true);
  assert.equal(result.recovered, true);
  assert.equal(result.recoveredFocus, false, 'a late fallback reply must not overwrite the recovered feed');
  assert.equal(result.attribution, true);
});

// The narrow case the generation guard exists for: a slow fallback reply that started
// before the feed recovered lands after it, and the feed is lost again soon after. The
// old reply must not reappear as current navigation.
test('a fallback reply from before a recovery is never used after the feed drops again', () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 2000);
  scene.events.push({ at: T0 + 9000, file: 'niri-workspaces.json', value: topologyAt(T0 + 9000) });
  for (let at = T0 + 2000; at <= T0 + 14_000; at += 2000) scene.events.push({ at, file: 'attention-health.json', value: healthAt(at) });
  const early = OUTPUTS.map((row) => ({ ...row, is_focused: row.id === 21, is_active: row.output === 'HDMI-A-1' ? row.id === 21 : row.is_active }));
  const late = OUTPUTS.map((row) => ({ ...row, is_focused: row.id === 20, is_active: row.output === 'HDMI-A-1' ? row.id === 20 : row.is_active }));
  scene.extraDecoded = [early, late];
  const [result] = out(luau(`
    local slow = false
    Host.processHandler = function(argv)
      if argv[1] ~= "niri" then return { exitCode = 0, stdout = "" } end
      if slow then return { exitCode = 0, stdout = ${JSON.stringify(JSON.stringify(late))}, delay = 600 } end
      return { exitCode = 0, stdout = ${JSON.stringify(JSON.stringify(early))}, delay = 5 }
    end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(8600)
    slow = true
    Host.advance(2700)
    local nav = b:find("status-nav")
    emit({ navTip = nav and nav.props.tooltip, lateFocus = b:find("ws-20").props.selected })
  `, scene));
  assert.equal(result.navTip, 'Workspace navigation unavailable');
  assert.equal(result.lateFocus, false);
});

test('when Niri fails too, cached rows remain as disabled stale labels', () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 3000);
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 1, stdout = "", stderr = "niri gone" } end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(9000)
    emit({ enabled = b:find("ws-21").props.enabled, navTip = b:find("status-nav").props.tooltip,
      attribution = string.find(b:find("ws-21").props.tooltip or "", "Approval", 1, true) ~= nil })
  `, scene));
  assert.deepEqual(result, { enabled: false, navTip: 'Workspace navigation unavailable', attribution: false });
});

test('a first start with no familiar files navigates from Niri and reports the missing coordinator after grace', () => {
  const [result] = out(luau(`
    Host.processHandler = function(argv)
      if argv[1] == "niri" then return { exitCode = 0, stdout = ${JSON.stringify(JSON.stringify(OUTPUTS))} } end
      return { exitCode = 0, stdout = "off" }
    end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(5000)
    local early = b:find("status-health")
    Host.advance(9000)
    emit({ keys = b:keys("ws-"), early = early ~= nil, late = b:find("status-health") ~= nil, notices = #Host.notifications })
  `, { extraDecoded: [OUTPUTS] }));
  assert.deepEqual(result.keys.sort(), ['ws-20', 'ws-21']);
  assert.deepEqual([result.early, result.late], [false, true]);
  assert.equal(result.notices, 1);
});

test('health notices: one per disconnected minute, only on an exact DND off, never backlogged', () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 4000);
  for (let at = T0 + 5000; at <= T0 + 200_000; at += 1000) scene.events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at) });
  // Heartbeat stops at +4000 (stale from +14000, first notice). A flap inside the minute:
  // healthy +30000..+40000, failing again from +50000 — throttled, and never sent later.
  // A real recovery +100000..+110000, failing again from +120000 — a minute on: notice.
  for (let at = T0 + 30_000; at <= T0 + 40_000; at += 2000) scene.events.push({ at, file: 'attention-health.json', value: healthAt(at) });
  for (let at = T0 + 100_000; at <= T0 + 110_000; at += 2000) scene.events.push({ at, file: 'attention-health.json', value: healthAt(at) });
  const [result] = out(luau(`
    Host.processHandler = function(argv)
      if argv[1] == "noctalia" then return { exitCode = 0, stdout = "off\\n", delay = 5 } end
      return { exitCode = 0, stdout = "" }
    end
    Host.service()
    Host.widget("HDMI-A-1")
    Host.advance(70000)
    local healthToastsDuringOneDisconnectedMinute = #Host.notifications
    Host.advance(30000)
    local afterThrottledFlap = #Host.notifications
    Host.advance(30000)
    local dndQueries = 0
    for _, r in Host.processes do
      if r.argv[1] == "noctalia" then dndQueries += 1; assert(r.argv[3] == "notification-dnd-status") end
    end
    emit({ minute = healthToastsDuringOneDisconnectedMinute, throttled = afterThrottledFlap, later = #Host.notifications,
      body = Host.notifications[1] and Host.notifications[1].body, dndQueries = dndQueries })
  `, scene));
  assert.equal(result.minute, 1);
  assert.equal(result.body, 'Agent alerts disconnected — toasts unavailable');
  assert.equal(result.throttled, 1, 'a failure inside the minute is dropped, not deferred');
  assert.equal(result.later, 2);
  assert.equal(result.dndQueries, 2);
});

for (const [name, handler, expected] of [
  ['DND on', '{ exitCode = 0, stdout = "on" }', 0],
  ['an unknown DND answer', '{ exitCode = 0, stdout = "maybe" }', 0],
  ['a failed DND query', '{ exitCode = 1, stdout = "off" }', 0],
  ['a truncated DND answer', '{ exitCode = 0, stdout = "off", stdoutTruncated = true }', 0],
  ['a slow DND query', '{ exitCode = 0, stdout = "off", delay = 5000 }', 0],
]) test(`a health notice is dropped on ${name}`, () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 4000);
  for (let at = T0 + 5000; at <= T0 + 30_000; at += 1000) scene.events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at) });
  const [result] = out(luau(`
    Host.processHandler = function(argv)
      if argv[1] == "noctalia" then return ${handler} end
      return { exitCode = 0, stdout = "" }
    end
    Host.service()
    Host.widget("HDMI-A-1")
    Host.advance(30000)
    emit({ notices = #Host.notifications, health = Host.vms[2]:find("status-health") ~= nil })
  `, scene));
  assert.deepEqual(result, { notices: expected, health: true });
});

test('an off reply that arrives after recovery sends no stale notice', () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 4000);
  for (let at = T0 + 5000; at <= T0 + 30_000; at += 1000) scene.events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at) });
  // Stale from +14000 (notice query starts then, answering 1900 ms later); healthy again at +15000.
  for (let at = T0 + 15_000; at <= T0 + 30_000; at += 2000) scene.events.push({ at, file: 'attention-health.json', value: healthAt(at) });
  const [result] = out(luau(`
    Host.processHandler = function(argv)
      if argv[1] == "noctalia" then return { exitCode = 0, stdout = "off", delay = 1900 } end
      return { exitCode = 0, stdout = "" }
    end
    Host.service()
    Host.widget("HDMI-A-1")
    Host.advance(30000)
    emit({ notices = #Host.notifications })
  `, scene));
  assert.equal(result.notices, 0);
});

test('the boot ID is read with cat, since the host cannot read a sysctl file; an unreadable one is a fault', () => {
  const { t } = attentionScene();
  const [ok] = out(luau(`
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(12000)
    emit({ health = b:find("status-health") ~= nil, nav = b:find("status-nav") ~= nil,
      read = Host.fileReads[1] and Host.fileReads[1].argv })
  `, steady(t.state)));
  assert.deepEqual(ok, { health: false, nav: false, read: ['cat', '/proc/sys/kernel/random/boot_id'] });
  const [bad] = out(luau(`
    Host.files["/proc/sys/kernel/random/boot_id"] = nil
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(1000)
    local status = b:find("status-health")
    emit({ tip = status and status.props.tooltip })
  `, steady(t.state)));
  assert.match(bad.tip, /cannot read the boot ID/);
});

test('a mismatched boot, a future heartbeat or a stale one is disconnected; recovery clears it', () => {
  const { t } = attentionScene();
  for (const [bad, early] of /** @type {[any, boolean][]} */ ([[healthAt(T0, { epoch: { bootId: 'other', desktopSession: SOCKET } }), false], [healthAt(T0 + 60_000), true]])) {
    const scene = steady(t.state, 20_000);
    scene.health = bad;
    scene.events = scene.events.filter((e) => e.file !== 'attention-health.json');
    const [result] = out(luau(`
      Host.service()
      local b = Host.widget("HDMI-A-1")
      Host.advance(3000)
      local early = b:find("status-health") ~= nil
      Host.advance(11000)
      emit({ early = early, health = b:find("status-health") ~= nil })
    `, scene));
    assert.deepEqual(result, { early, health: true }, JSON.stringify(bad.epoch));
  }
  const scene = steady(t.state, 40_000);
  scene.events = scene.events.filter((e) => e.file !== 'attention-health.json' || e.at > T0 + 25_000);
  const [result] = out(luau(`
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(20000)
    local down = b:find("status-health") ~= nil
    Host.advance(10000)
    emit({ down = down, up = b:find("status-health") == nil })
  `, scene));
  assert.deepEqual(result, { down: true, up: true });
});

// Login: the state directory still holds the previous boot's heartbeat until the new
// coordinator writes its own, here five seconds in (longer than the confirmation wait,
// within the startup grace). That is not a disconnection.
test('a heartbeat left from the previous boot raises no alarm while the coordinator starts', () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 20_000);
  scene.health = healthAt(T0 - 500_000, { epoch: { bootId: 'previous-boot', desktopSession: '/run/user/1000/old.sock' } });
  scene.events = scene.events.filter((e) => e.file !== 'attention-health.json');
  for (let at = T0 + 5000; at <= T0 + 20_000; at += 2000) scene.events.push({ at, file: 'attention-health.json', value: healthAt(at) });
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "off" } end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    local alarmed = false
    for _ = 1, 300 do
      Host.advance(50)
      if b:find("status-health") ~= nil then alarmed = true end
    end
    emit({ alarmed = alarmed, notices = #Host.notifications })
  `, scene));
  assert.deepEqual(result, { alarmed: false, notices: 0 });
});

// A coordinator restart: the saved state and the heartbeat change instance a moment
// apart, in either order. Neither moment is a disconnection.
for (const [name, stateAt, healthFrom] of /** @type {[string, number, number][]} */ ([['state first', 20_000, 20_300], ['heartbeat first', 20_300, 20_000]])) {
  test(`a coordinator restart raises no alarm (${name})`, () => {
    const { t } = attentionScene();
    const scene = steady(t.state, 40_000);
    scene.events = scene.events.filter((e) => e.file !== 'attention-health.json' || e.at < T0 + healthFrom);
    const restarted = structuredClone(t.state);
    restarted.desktop.instanceId = 'coordinator-2';
    scene.events.push({ at: T0 + stateAt, file: 'attention.json', value: restarted });
    for (let at = T0 + healthFrom; at <= T0 + 40_000; at += 2000) {
      scene.events.push({ at, file: 'attention-health.json', value: healthAt(at, { instanceId: 'coordinator-2' }) });
    }
    const [result] = out(luau(`
      Host.processHandler = function(argv) return { exitCode = 0, stdout = "off" } end
      Host.service()
      local b = Host.widget("HDMI-A-1")
      Host.advance(19000)
      local alarmed = false
      for _ = 1, 400 do
        Host.advance(50)
        if b:find("status-health") ~= nil then alarmed = true end
      end
      emit({ alarmed = alarmed, notices = #Host.notifications,
        attributed = string.find(b:find("ws-21").props.tooltip or "", "Approval", 1, true) ~= nil })
    `, scene));
    assert.deepEqual(result, { alarmed: false, notices: 0, attributed: true });
  });
}

// --- an unstable coordinator ---------------------------------------------------------------------

const UNSTABLE_TWO = 'Agent alerts unstable — the coordinator crashed 2 times in 10 minutes; alerts arriving at each crash may be lost';
const UNSTABLE_NOTICE = 'Agent alerts unstable — the coordinator keeps crashing';
const DISCONNECTED = 'Agent alerts disconnected — toasts unavailable';
// Two crashes a minute apart, shortly before the plugin starts. Every heartbeat carries
// them as the writer normalises them against its own clock.
const CRASHES = [T0 - 120_000, T0 - 60_000];
const crashedHealthAt = (at, crashes = CRASHES, extra = {}) => healthAt(at, { crashedAt: normaliseCrashes(crashes, at), ...extra });
function unstableScene(state, until, crashes = CRASHES) {
  const scene = steady(state, until);
  scene.health = crashedHealthAt(T0, crashes);
  scene.events = scene.events.map((e) => (e.file === 'attention-health.json' ? { ...e, value: crashedHealthAt(e.at, crashes) } : e));
  return scene;
}
// Topology to `until` and nothing else after `from`: the caller adds its own heartbeats.
function feedOnly(scene, from, until) {
  scene.events = scene.events.filter((e) => e.file !== 'attention-health.json' || e.at < from);
  for (let at = T0 + 1000; at <= until; at += 1000) {
    if (!scene.events.some((e) => e.file === 'niri-workspaces.json' && e.at === at)) {
      scene.events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at) });
    }
  }
  return scene;
}
const DND_OFF = `
  Host.processHandler = function(argv)
    if argv[1] == "noctalia" then return { exitCode = 0, stdout = "off", delay = 5 } end
    return { exitCode = 0, stdout = "" }
  end
  local function bodies()
    local list = {}
    for _, n in Host.notifications do table.insert(list, n.body) end
    return list
  end
`;
const list = (value) => (Array.isArray(value) ? value : []);
const restartedState = (state, instanceId) => {
  const restarted = structuredClone(state);
  restarted.desktop.instanceId = instanceId;
  return restarted;
};

test('two crashes in ten minutes show the unstable node beside DND-unknown and send one notice', () => {
  const { t } = attentionScene();
  const state = structuredClone(t.state);
  state.desktop.dnd = 'unknown';
  const [result] = out(luau(`
    ${DND_OFF}
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(30000)
    local unstable = b:find("status-unstable")
    local dnd = b:find("status-dnd")
    emit({ unstableTip = unstable and unstable.props.tooltip, glyph = unstable and unstable.children[1].props.text,
      color = unstable and unstable.children[1].props.color, dndTip = dnd and dnd.props.tooltip,
      health = b:find("status-health") ~= nil, notices = bodies(), published = Host.state["familiar/attention"].health,
      attributed = string.find(b:find("ws-21").props.tooltip or "", "Approval requested", 1, true) ~= nil })
  `, unstableScene(state, 30_000)));
  assert.equal(result.unstableTip, UNSTABLE_TWO);
  assert.deepEqual([result.glyph, result.color], ['⚠', 'outline']);
  assert.equal(result.dndTip, 'Do Not Disturb status unknown — toasts and popups are not shown, and are not replayed later');
  assert.equal(result.health, false);
  assert.deepEqual(list(result.notices), [UNSTABLE_NOTICE]);
  assert.deepEqual(result.published, { status: 'healthy', disconnected: false, crashes: 2, unstable: true });
  const pillsStillAttributedWhileUnstable = result.attributed;
  assert.equal(pillsStillAttributedWhileUnstable, true);
});

test('restarts inside an unstable episode do not re-notify', () => {
  const { t } = attentionScene();
  const until = T0 + 300_000;
  const restarts = [60_000, 120_000, 180_000, 240_000].map((r) => T0 + r);
  // Each restart is a crash: the new instance carries its predecessor's last heartbeat.
  const before = (at) => restarts.filter((r) => r <= at);
  const historyAt = (at) => [...CRASHES, ...before(at).map((r) => r - 2000)];
  const scene = feedOnly(steady(t.state, 2000), T0 + 2000, until);
  scene.health = crashedHealthAt(T0);
  for (let at = T0 + 2000; at <= until; at += 2000) {
    scene.events.push({ at, file: 'attention-health.json',
      value: crashedHealthAt(at, historyAt(at), { instanceId: `coordinator-${before(at).length + 1}` }) });
  }
  // The heartbeat changes instance first; the saved state follows two seconds later.
  restarts.forEach((r, i) => scene.events.push({ at: r + 2000, file: 'attention.json', value: restartedState(t.state, `coordinator-${i + 2}`) }));
  const [result] = out(luau(`
    ${DND_OFF}
    Host.service()
    local b = Host.widget("HDMI-A-1")
    local mismatched, alarmed = 0, false
    for _ = 1, 1200 do
      Host.advance(250)
      if Host.state["familiar/attention"].health.status == "mismatched" then mismatched += 1 end
      if b:find("status-health") ~= nil then alarmed = true end
    end
    emit({ mismatched = mismatched, alarmed = alarmed, notices = bodies(), unstable = b:find("status-unstable") ~= nil })
  `, scene));
  assert.ok(result.mismatched >= 4, `${result.mismatched} mismatched readings`);
  assert.equal(result.alarmed, false);
  assert.deepEqual(list(result.notices), [UNSTABLE_NOTICE]);
  assert.equal(result.unstable, true);
});

// The node is the lasting signal: a restart's `mismatched` moment inside the episode does
// not blink it off, and it clears when the episode ends, at the first healthy reading
// with fewer than two crashes.
test('the unstable node stays through a restart and clears when the episode ends', () => {
  const { t } = attentionScene();
  // The two older crashes leave the window at +50000 and +60000; the restart at +20000
  // adds one, so the count reads 2, 3, 2, then 1.
  const old = [T0 - 550_000, T0 - 540_000];
  const restart = T0 + 20_000;
  const scene = feedOnly(steady(t.state, 2000), T0 + 2000, T0 + 80_000);
  scene.health = crashedHealthAt(T0, old);
  for (let at = T0 + 2000; at <= T0 + 80_000; at += 2000) {
    const after = at >= restart;
    scene.events.push({ at, file: 'attention-health.json', value: crashedHealthAt(at, after ? [...old, restart - 2000] : old,
      { instanceId: after ? 'coordinator-2' : 'coordinator-1' }) });
  }
  scene.events.push({ at: restart + 2000, file: 'attention.json', value: restartedState(t.state, 'coordinator-2') });
  const [result] = out(luau(`
    ${DND_OFF}
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(5000)
    local mismatched, gaps, clearedAt = 0, 0, nil
    while Host.now < ${T0 + 75_000} do
      Host.advance(50)
      local shown = b:find("status-unstable") ~= nil
      if Host.state["familiar/attention"].health.status == "mismatched" then mismatched += 1 end
      if clearedAt == nil and not shown then
        if Host.now < ${T0 + 60_000} then gaps += 1 else clearedAt = Host.now end
      elseif clearedAt ~= nil and shown then
        gaps += 1
      end
    end
    emit({ mismatched = mismatched, gaps = gaps, clearedAt = clearedAt, notices = bodies(),
      health = b:find("status-health") ~= nil, published = Host.state["familiar/attention"].health })
  `, scene));
  assert.ok(result.mismatched >= 20, `${result.mismatched} mismatched samples`);
  const nodeBlinkedOffDuringTheEpisode = result.gaps > 0;
  assert.equal(nodeBlinkedOffDuringTheEpisode, false);
  assert.ok(result.clearedAt > T0 + 60_000 && result.clearedAt <= T0 + 60_500, `${result.clearedAt - T0}`);
  assert.equal(result.health, false);
  assert.deepEqual(list(result.notices), [UNSTABLE_NOTICE]);
  assert.deepEqual(result.published, { status: 'healthy', disconnected: false, crashes: 1, unstable: false });
});

// The disconnected notice and the unstable one share the minute bound; the outage starts
// more than a minute after the episode's notice, so its own notice is sent. Recovery must
// not start a new episode. The long outage recovers more than a minute after the
// disconnected notice, where a second unstable notice would not be refused by the bound.
for (const [name, build] of /** @type {[string, (t: any, scene: any) => void][]} */ ([
  ['a 4 s mismatched stretch', (t, scene) => {
    const restart = T0 + 70_000;
    for (let at = T0 + 2000; at <= T0 + 200_000; at += 2000) {
      const after = at >= restart;
      scene.events.push({ at, file: 'attention-health.json', value: crashedHealthAt(at, after ? [...CRASHES, restart - 2000] : CRASHES,
        { instanceId: after ? 'coordinator-2' : 'coordinator-1' }) });
    }
    scene.events.push({ at: restart + 4000, file: 'attention.json', value: restartedState(t.state, 'coordinator-2') });
  }],
  ['a long outage', (t, scene) => {
    const back = T0 + 150_000;
    for (let at = T0 + 2000; at <= T0 + 200_000; at += 2000) {
      if (at > T0 + 68_000 && at < back) continue;
      const after = at >= back;
      scene.events.push({ at, file: 'attention-health.json', value: crashedHealthAt(at, after ? [...CRASHES, T0 + 68_000] : CRASHES,
        { instanceId: after ? 'coordinator-2' : 'coordinator-1' }) });
    }
    scene.events.push({ at: back, file: 'attention.json', value: restartedState(t.state, 'coordinator-2') });
  }],
])) {
  test(`a restart that reads disconnected keeps the unstable episode (${name})`, () => {
    const { t } = attentionScene();
    const scene = feedOnly(steady(t.state, 2000), T0 + 2000, T0 + 200_000);
    scene.health = crashedHealthAt(T0);
    build(t, scene);
    const [result] = out(luau(`
      ${DND_OFF}
      Host.service()
      local b = Host.widget("HDMI-A-1")
      local disconnected = false
      for _ = 1, 800 do
        Host.advance(250)
        if Host.state["familiar/attention"].health.disconnected then disconnected = true end
      end
      local at = {}
      for _, n in Host.notifications do table.insert(at, n.at) end
      emit({ disconnected = disconnected, notices = bodies(), at = at, unstable = b:find("status-unstable") ~= nil })
    `, scene));
    assert.equal(result.disconnected, true);
    assert.deepEqual(list(result.notices), [UNSTABLE_NOTICE, DISCONNECTED]);
    assert.ok(result.at[1] - result.at[0] > 60_000, JSON.stringify(result.at));
    assert.equal(result.unstable, true);
  });
}

test('an unstable episode found at plugin start sends one notice', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    ${DND_OFF}
    Host.service()
    Host.widget("HDMI-A-1")
    Host.advance(150000)
    emit({ notices = bodies(), first = Host.notifications[1] and Host.notifications[1].at })
  `, unstableScene(t.state, 150_000)));
  assert.deepEqual(list(result.notices), [UNSTABLE_NOTICE]);
  assert.ok(result.first - T0 < 1000, `${result.first - T0} ms after start`);
});

test('disconnected hides the unstable node', () => {
  const { t } = attentionScene();
  // Unstable and healthy, then the heartbeat stops: stale, so disconnected, from +14000.
  const scene = feedOnly(unstableScene(t.state, 4000), T0 + 6000, T0 + 30_000);
  const [result] = out(luau(`
    ${DND_OFF}
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(3000)
    local before = b:find("status-unstable") ~= nil
    Host.advance(17000)
    local health = b:find("status-health")
    emit({ before = before, after = b:find("status-unstable") ~= nil, healthTip = health and health.props.tooltip })
  `, scene));
  assert.deepEqual(result, { before: true, after: false, healthTip: DISCONNECTED });
  // The widget's own precedence, whatever is published: a shown fault or disconnection
  // replaces the unstable node.
  for (const [published, shown] of [
    [{ health: { status: 'healthy', disconnected: false, crashes: 2, unstable: true } }, true],
    [{ health: { status: 'healthy', disconnected: true, crashes: 2, unstable: true } }, false],
    [{ configError: 'HOME must be an absolute path', health: { status: 'healthy', disconnected: false, crashes: 2, unstable: true } }, false],
  ]) {
    const [widget] = out(runLuau(`
      Host.state["familiar/attention"] = fixture("published")
      local w = Host.widget("HDMI-A-1")
      local node = w:find("status-unstable")
      emit({ shown = node ~= nil, tip = node and node.props.tooltip, health = w:find("status-health") ~= nil })
    `, { fixtures: { published } }));
    assert.deepEqual(widget, shown ? { shown, tip: UNSTABLE_TWO, health: false } : { shown, health: true }, JSON.stringify(published));
  }
});

test('a notice refused by the shared minute bound is dropped, not delayed', () => {
  const { t } = attentionScene();
  // Healthy with no crashes, then the heartbeat stops (disconnected notice at +14000). A
  // restarted instance resumes at +44000 carrying two crashes: its episode's notice
  // falls inside the minute.
  const back = T0 + 44_000;
  const scene = feedOnly(steady(t.state, 4000), T0 + 6000, T0 + 200_000);
  for (let at = back; at <= T0 + 200_000; at += 2000) {
    scene.events.push({ at, file: 'attention-health.json', value: crashedHealthAt(at, [T0 - 60_000, T0 + 4000], { instanceId: 'coordinator-2' }) });
  }
  scene.events.push({ at: back, file: 'attention.json', value: restartedState(t.state, 'coordinator-2') });
  const [result] = out(luau(`
    ${DND_OFF}
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(50000)
    local early = b:find("status-unstable")
    Host.advance(150000)
    emit({ notices = bodies(), early = early and early.props.tooltip, late = b:find("status-unstable") ~= nil })
  `, scene));
  assert.deepEqual(list(result.notices), [DISCONNECTED]);
  assert.equal(result.early, UNSTABLE_TWO);
  assert.equal(result.late, true);
});

test('the unstable node clears when crashes age out', () => {
  const { t } = attentionScene();
  // The older crash leaves the window at +10000, ending the episode. A crash at +39000
  // makes one again (no episode); another at +79000 makes two, a new episode more than a
  // minute after the first notice: it notifies again.
  const old = [T0 - 590_000, T0 - 580_000];
  const later = (at) => [T0 + 39_000, T0 + 79_000].filter((crash) => at > crash);
  const scene = feedOnly(steady(t.state, 2000), T0 + 2000, T0 + 120_000);
  scene.health = crashedHealthAt(T0, old);
  for (let at = T0 + 2000; at <= T0 + 120_000; at += 2000) {
    scene.events.push({ at, file: 'attention-health.json', value: crashedHealthAt(at, [...old, ...later(at)]) });
  }
  const [result] = out(luau(`
    ${DND_OFF}
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(5000)
    local node = b:find("status-unstable")
    local before = node and node.props.tooltip
    Host.advance(15000)
    local after = b:find("status-unstable") ~= nil
    local aged = Host.state["familiar/attention"].health
    Host.advance(70000)
    emit({ before = before, after = after, aged = aged, notices = bodies(), again = b:find("status-unstable") ~= nil })
  `, scene));
  assert.equal(result.before, UNSTABLE_TWO);
  assert.equal(result.after, false);
  assert.deepEqual(result.aged, { status: 'healthy', disconnected: false, crashes: 1, unstable: false });
  assert.deepEqual(list(result.notices), [UNSTABLE_NOTICE, UNSTABLE_NOTICE]);
  assert.equal(result.again, true);
});

test('an unstable notice is dropped on DND on, unknown or a failed query', () => {
  const { t } = attentionScene();
  for (const [name, handler] of [
    ['DND on', '{ exitCode = 0, stdout = "on" }'],
    ['an unknown DND answer', '{ exitCode = 0, stdout = "maybe" }'],
    ['a failed DND query', '{ exitCode = 1, stdout = "off" }'],
    ['a truncated DND answer', '{ exitCode = 0, stdout = "off", stdoutTruncated = true }'],
    ['a slow DND query', '{ exitCode = 0, stdout = "off", delay = 5000 }'],
  ]) {
    const [result] = out(luau(`
      Host.processHandler = function(argv)
        if argv[1] == "noctalia" then return ${handler} end
        return { exitCode = 0, stdout = "" }
      end
      Host.service()
      local b = Host.widget("HDMI-A-1")
      Host.advance(30000)
      local queries = 0
      for _, r in Host.processes do if r.argv[1] == "noctalia" then queries += 1 end end
      emit({ notices = #Host.notifications, queries = queries, unstable = b:find("status-unstable") ~= nil })
    `, unstableScene(t.state, 30_000)));
    assert.deepEqual(result, { notices: 0, queries: 1, unstable: true }, name);
  }
});

test('a dismissed withheld-completion diagnostic stays in the tooltip and says what dismissal does', () => {
  const { t } = attentionScene();
  const [diagnosticId] = Object.keys(t.state.diagnostics);
  t.dismiss([diagnosticId]);
  const [result] = out(luau(`
    local view = Host.decoded[Host.files["${STATE}/attention.json"]]
    local topology = Host.decoded[Host.files["${STATE}/niri-workspaces.json"]]
    local pill = nil
    for _, p in P.pillsFor(view, topology, "DP-1", { now = Host.now }) do if p.workspaceId == "11" then pill = p end end
    emit({ tooltip = pill.tooltip, withheld = pill.withheld, dismiss = P.dismissIds(pill) })
  `, { state: t.state, topology: topologyAt(T0) }));
  assert.match(result.tooltip, /Completion withheld — worker status unconfirmed \(dismissed\): codex:w1/);
  assert.match(result.tooltip, /Dismissing only hides this notice: the completion gate stays closed until the worker reports or the session ends, and a completion withheld meanwhile is not shown later/);
  assert.equal(result.withheld, false);
  assert.equal(result.dismiss.includes(diagnosticId), false);
});

// An agent whose terminal cannot be found (inside tmux, say) has no workspace: its
// dismissed diagnostic must still explain itself in the bar and the panel.
test('a dismissed diagnostic for a root with no known workspace stays explained', () => {
  const { t } = attentionScene();
  t.desktop({ focused: '10', origins: { 'codex:a': '21', 'claude-code:b': '11' } });
  const [diagnosticId] = Object.keys(t.state.diagnostics);
  t.dismiss([diagnosticId]);
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "" } end
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(2000)
    local panel = Host.openPanel()
    Host.advance(1000)
    local node = b:find("status-unmapped")
    local section = panel:find("section-unmapped")
    local lines = section and section.children[2] and section.children[2].props.text
    panel:click("dismiss-unmapped")
    emit({ tip = node and node.props.tooltip, panel = lines, dismissed = Host.processes[#Host.processes].argv })
  `, steady(t.state)));
  assert.match(result.tip, /Completion withheld — worker status unconfirmed \(dismissed\)/);
  assert.match(result.tip, /Dismissing only hides this notice/);
  assert.match(result.panel, /Completion withheld — worker status unconfirmed \(dismissed\)/);
  // The root's unmapped worker approval can still be dismissed; the diagnostic is not
  // dismissed twice.
  assert.equal(result.dismissed.includes(diagnosticId), false);
  assert.ok(result.dismissed.length > 3);
});

test('an unknown Do Not Disturb status is shown, not mistaken for a quiet desktop', () => {
  const { t } = attentionScene();
  const state = structuredClone(t.state);
  state.desktop.dnd = 'unknown';
  const [result] = out(luau(`
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(2000)
    local node = b:find("status-dnd")
    emit({ tip = node and node.props.tooltip })
  `, steady(state)));
  assert.equal(result.tip, 'Do Not Disturb status unknown — toasts and popups are not shown, and are not replayed later');
});

test('an invalid attention file is shown as a fault, not as no attention', () => {
  const scene = steady(undefined);
  scene.state = '{"schema":2}\n';
  const [result] = out(luau(`
    Host.decoded[Host.files["${STATE}/attention.json"]] = { schema = 2 }
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(3000)
    local status = b:find("status-health")
    emit({ tip = status and status.props.tooltip, keys = b:keys("ws-") })
  `, scene));
  assert.match(result.tip, /attention view: expected schema 1/);
  assert.deepEqual(result.keys.sort(), ['ws-20', 'ws-21']);
});

test('the state directory follows FAMILIAR_STATE_DIR and refuses an empty or relative override', () => {
  const { t } = attentionScene();
  const custom = steady(t.state);
  const moved = { ...custom, events: [] };
  const fixtures = desktop(moved);
  const relocate = (files) => Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path.replace(STATE, '/custom/state'), bytes]));
  fixtures.files = relocate(fixtures.files);
  fixtures.env.FAMILIAR_STATE_DIR = '/custom/state';
  const [ok] = runLuau(`${PRELUDE}
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(1000)
    emit({ keys = b:keys("ws-"), approval = string.find(b:find("ws-21").props.tooltip or "", "Approval", 1, true) ~= nil })
  `, { fixtures: { desktop: fixtures } }).emitted;
  assert.deepEqual(ok.keys.sort(), ['ws-20', 'ws-21']);
  assert.equal(ok.approval, true);
  for (const value of ['', 'relative/state']) {
    const [bad] = out(luau(`
      Host.service()
      local b = Host.widget("HDMI-A-1")
      Host.advance(1000)
      emit({ logs = Host.logs, tip = b:find("status-health") and b:find("status-health").props.tooltip })
    `, { ...steady(t.state), env: { FAMILIAR_STATE_DIR: value } }));
    assert.match(bad.tip, /FAMILIAR_STATE_DIR must be an absolute path/);
  }
});

test('both bar orientations render the same pills in their own direction', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    Host.service()
    local h = Host.widget("HDMI-A-1")
    local v = Host.widget("HDMI-A-1", { vertical = true })
    Host.advance(2000)
    emit({ h = h.tree.type, v = v.tree.type, same = Host.encode(h:keys("ws-")) == Host.encode(v:keys("ws-")) })
  `, steady(t.state)));
  assert.deepEqual(result, { h: 'row', v: 'column', same: true });
});

// --- cadence and latency ------------------------------------------------------------------------------

test('motion cadences: a finite arrival, a 200 ms pulse until seen, and static otherwise', () => {
  const { t, send } = attentionScene();
  const before = structuredClone(t.state);
  send('codex', 'PermissionRequest', { session: 'e' });
  t.desktop({ focused: '10', origins: { 'codex:a': '21', 'claude-code:b': '11', 'codex:c': '11', 'codex:e': '20' } });
  const scene = steady(before, 40_000);
  scene.events.push({ at: T0 + 10_000, file: 'attention.json', value: t.state });
  const [result] = out(luau(`
    Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(9000)
    local quietInterval = b.interval
    local mark = #b.updateTimes
    Host.advance(1500)
    local times = {}
    for i = mark + 1, #b.updateTimes do table.insert(times, b.updateTimes[i]) end
    Host.advance(5000)
    local pulseTimes = {}
    for i = #b.updateTimes - 9, #b.updateTimes do table.insert(pulseTimes, b.updateTimes[i]) end
    emit({ quietInterval = quietInterval, times = times, pulseTimes = pulseTimes })
  `, scene));
  // Before the new request only the old, already-known ones exist: no arrival replays.
  assert.equal(result.quietInterval, 200, 'old unseen requests pulse at 200 ms; nothing at 16 ms on attach');
  const sixteen = result.times.filter((at, i) => i > 0 && at - result.times[i - 1] === 16);
  assert.ok(sixteen.length >= 5, 'a 16 ms arrival runs');
  const arrival = result.times.filter((at, i) => i > 0 && at - result.times[i - 1] === 16);
  assert.ok(arrival[arrival.length - 1] - arrival[0] <= 350, 'the arrival is finite, within 350 ms');
  const pulse = result.pulseTimes.slice(1).map((at, i) => at - result.pulseTimes[i]);
  const sustainedPulseIntervalMs = pulse[pulse.length - 1];
  assert.equal(sustainedPulseIntervalMs, 200);
});

// The widget's own timer is what is counted; once the service has published, its 50 ms
// polling changes nothing the widget draws, so only its sign of life is kept, to keep the
// run short.
test('a static hour costs 1800 widget updates', () => {
  const t = traceAttention({ start: T0 - 100_000 });
  t.observe([]);
  t.desktop({ focused: '10' });
  const [result] = out(luau(`
    local service = Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(1000)
    service.alive = false
    local function beat()
      service.env.noctalia.state.set("familiar/alive", Host.now)
      Host.at(1000, beat)
    end
    beat()
    local start = b.updates
    Host.advance(3600000)
    emit({ staticHour = b.updates - start, interval = b.interval })
  `, { ...steady(t.state, 0), events: [] }));
  const widgetTicksDuringOneStaticHour = result.staticHour;
  assert.equal(widgetTicksDuringOneStaticHour, 1800);
  assert.equal(result.interval, 2000);
});

test('reduced or off motion, DND and an unhealthy coordinator are static', () => {
  const { t } = attentionScene();
  for (const change of [{ motionPolicy: 'reduced' }, { motionPolicy: 'off' }, { dnd: 'on' }, { dnd: 'unknown' }]) {
    const state = structuredClone(t.state);
    if (change.dnd) state.desktop.dnd = change.dnd;
    for (const id of Object.keys(state.episodes)) state.desktop.enrichment[id] = { motionPolicy: change.motionPolicy ?? 'full' };
    const [result] = out(luau(`
      Host.service()
      local b = Host.widget("HDMI-A-1")
      Host.advance(10000)
      emit({ interval = b.interval })
    `, steady(state)));
    assert.equal(result.interval, 2000, JSON.stringify(change));
  }
});

// --- a service the host stopped ------------------------------------------------------------------

// Every callback has 25 ms of CPU in Noctalia, and three overruns in a row stop the service
// for good, so a tick that finds nothing new must not serialise anything.
test('a quiet desktop encodes no attention and republishes nothing', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    local service = Host.service()
    Host.advance(3000)
    local encodes, attention, navigation = service.encodes, service.sets["familiar/attention"], service.sets["familiar/navigation"]
    Host.advance(10000)
    emit({ encodes = service.encodes - encodes, attention = service.sets["familiar/attention"] - attention,
      navigation = service.sets["familiar/navigation"] - navigation })
  `, steady(t.state)));
  // The feed is rewritten every second; its rows, not the view, are compared by content.
  assert.ok(result.encodes <= 10, `${result.encodes} encodes in 200 ticks`);
  assert.equal(result.attention, 0);
  assert.equal(result.navigation, 0);
});

// An overrun aborts the callback where it stands. What it was doing must be done again,
// not counted as done; but under a burst of host load the same work overruns again, and
// five overruns in a minute stop the service, so it is not repeated at once.
for (const name of ['decode " .. Host.files["' + STATE + '/attention.json"] .. "', 'set familiar/attention']) {
  const what = name.split(' ')[0];
  const scene = () => {
    const { t, send } = attentionScene();
    const before = structuredClone(t.state);
    send('codex', 'PermissionRequest', { session: 'd' });
    t.desktop({ focused: '10', origins: { 'codex:a': '21', 'claude-code:b': '11', 'codex:c': '11', 'codex:d': '20' } });
    const desk = steady(before);
    desk.events.push({ at: T0 + 4100, file: 'attention.json', value: t.state });
    return desk;
  };
  test(`an overrun in ${what} loses no update`, () => {
    const [result] = out(luau(`
      local service = Host.service()
      local b = Host.widget("HDMI-A-1")
      Host.advance(4105)
      local early = b:find("ws-20").props.tooltip
      service:overrunIn("${name}")
      Host.advance(6000)
      emit({ early = early, late = b:find("ws-20").props.tooltip, overruns = service.overruns, logs = #Host.logs })
    `, scene()));
    assert.equal(result.early.includes('Approval requested'), false);
    assert.deepEqual([result.overruns, result.logs], [1, 1]);
    assert.match(result.late, /Approval requested/);
  });
  test(`an overrun in ${what} that repeats for 15 s stays under the host's limit`, () => {
    const [result] = out(luau(`
      local service = Host.service()
      local b = Host.widget("HDMI-A-1")
      Host.advance(4105)
      service:overrunIn("${name}", 1000)
      Host.advance(15000)
      local overruns = service.overruns
      service.overrun = nil
      Host.advance(6000)
      emit({ overruns = overruns, late = b:find("ws-20").props.tooltip })
    `, scene()));
    assert.ok(result.overruns >= 2 && result.overruns < 5, `${result.overruns} overruns`);
    assert.match(result.late, /Approval requested/);
  });
}

// The feed is trusted for two seconds, so its retry cannot wait as long as the view's.
test('an overrun reading the workspace feed does not drop attribution, and a burst of them stays under the limit', () => {
  const { t } = attentionScene();
  const run = (times) => out(luau(`
    local service = Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(3990)
    local path = "${STATE}/niri-workspaces.json"
    for _, event in D.events do
      if event.path == path and event.at == ${T0 + 4000} then service:overrunIn("decode " .. event.bytes, ${times}) end
    end
    local withdrawn = 0
    for _ = 1, 300 do
      Host.advance(10)
      if b:find("status-nav") ~= nil or not string.find(b:find("ws-21").props.tooltip, "Approval requested", 1, true) then withdrawn += 1 end
    end
    emit({ overruns = service.overruns, withdrawn = withdrawn })
  `, steady(t.state)))[0];
  assert.deepEqual(run(1), { overruns: 1, withdrawn: 0 });
  const burst = run(1000);
  assert.ok(burst.overruns >= 2 && burst.overruns < 5, `${burst.overruns} overruns`);
});

test('a stopped service is named, its last state is not vouched for, and the host is asked to reload it', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    local service = Host.service()
    Host.processHandler = function(argv)
      if argv[1] == "touch" then Host.at(50, function() service = Host.service() end) end
      return { exitCode = 0, stdout = "" }
    end
    local b = Host.widget("HDMI-A-1")
    Host.advance(5000)
    local function shown()
      local health, nav = b:find("status-health"), b:find("status-nav")
      return { health = health and health.props.tooltip, nav = nav and nav.props.tooltip, enabled = b:find("ws-21").props.enabled,
        attributed = string.find(b:find("ws-21").props.tooltip, "Approval requested", 1, true) ~= nil }
    end
    local live = shown()
    service:autoDisable()
    local stoppedAt = Host.now
    local mark = #Host.processes
    repeat Host.advance(10) until #Host.processes > mark or Host.now > stoppedAt + 60000
    local detected, command = Host.now - stoppedAt, Host.processes[mark + 1]
    local stopped = shown()
    Host.advance(1000)
    emit({ live = live, detected = detected, command = command, stopped = stopped, recovered = shown(),
      touches = #Host.ran("touch") })
  `, steady(t.state)));
  const live = { enabled: true, attributed: true };
  assert.deepEqual(result.live, live);
  // Writing service.luau is what makes Noctalia reload the entry.
  assert.deepEqual(result.command?.argv, ['touch', '/plugins/familiar/service.luau']);
  assert.ok(result.detected > 4000 && result.detected <= 10_000, `${result.detected} ms to notice`);
  assert.deepEqual(result.stopped, { health: 'Agent alerts stopped — the service will be reloaded', nav: 'Workspace navigation unavailable', enabled: false, attributed: false });
  assert.deepEqual(result.recovered, live);
  assert.equal(result.touches, 1);
});

test('a service that was only held up is trusted again at its next sign of life', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "" } end
    local service = Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(5030) -- between reads, which a stall delays but does not lose
    service.alive = false
    repeat Host.advance(10) until b:find("status-health") ~= nil or Host.now > ${T0} + 60000
    local held = b:find("status-health") ~= nil
    service.alive = true
    service:schedule()
    Host.advance(100)
    emit({ held = held, after = b:find("status-health") ~= nil, enabled = b:find("ws-21").props.enabled })
  `, steady(t.state)));
  assert.deepEqual(result, { held: true, after: false, enabled: true });
});

test('reloads that do not help back off, and every bar shares them', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    local service = Host.service()
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "" } end
    Host.widget("HDMI-A-1")
    Host.widget("DP-1")
    Host.advance(3000)
    service:autoDisable()
    Host.advance(3600000)
    local at = {}
    for _, record in Host.ran("touch") do table.insert(at, record.at) end
    emit({ at = at })
  `, steady(t.state, 3000)));
  assert.ok(Array.isArray(result.at), 'the service was never reloaded');
  const gaps = result.at.slice(1).map((at, i) => Math.round((at - result.at[i]) / 60_000));
  assert.deepEqual(gaps, [1, 5, 15, 15, 15]);
});

test('time the desktop spent suspended is not silence', () => {
  const { t } = attentionScene();
  const scene = steady(t.state, 5000);
  for (let at = T0 + 8 * 3600_000; at <= T0 + 8 * 3600_000 + 20_000; at += 1000) {
    scene.events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at) }, { at, file: 'attention-health.json', value: healthAt(at) });
  }
  const [result] = out(luau(`
    Host.processHandler = function(argv) return { exitCode = 0, stdout = "" } end
    Host.service()
    Host.widget("HDMI-A-1")
    Host.advance(5000)
    Host.suspend(8 * 3600000 - 5000)
    Host.advance(15000)
    emit({ touches = #Host.ran("touch") })
  `, scene));
  assert.equal(result.touches, 0);
});

test('the Alerts panel does not present a stopped service\'s last view as current', () => {
  const { t } = attentionScene();
  const [result] = out(luau(`
    local service = Host.service()
    Host.advance(3000)
    local panel = Host.openPanel()
    local live = panel:keys("section-")
    service:autoDisable()
    Host.advance(10000)
    local status = panel:find("status")
    local stopped, text = panel:keys("section-"), status and status.props.text
    Host.now -= 60000 -- the clock is set back
    panel:call("update")
    emit({ live = live, stopped = stopped, text = text, setBack = panel:keys("section-") })
  `, steady(t.state)));
  assert.equal(result.live.length, 2);
  assert.deepEqual(result.stopped, {}); // an empty list, as the fixture encodes it
  assert.deepEqual(result.setBack, {});
  assert.equal(result.text, 'Agent alerts stopped — the service will be reloaded');
});

test('a workspace event reaches widget state within 100 ms through the real writer and worst-phase polling', async () => {
  // Node: the coordinator's latest-value writer, each write held 10 ms, with an older
  // freshness write already in flight when the event's publication is queued.
  const dir = await mkdtemp(join(tmpdir(), 'familiar-plugin-latency-'));
  let publishMs;
  try {
    let clock = 0;
    const pending = [];
    const sleep = (ms) => new Promise((resolve) => pending.push({ at: clock + ms, resolve }));
    const completed = [];
    // Real writes finish before fake time moves on, so the measurement is the fake delays.
    const io = new Set();
    const writer = createLatestWriter({ path: join(dir, 'feed.json'), writeAtomic: async (path, value) => {
      await sleep(10);
      const write = writeJsonAtomic(path, value);
      io.add(write);
      try { await write; } finally { io.delete(write); }
      completed.push({ value, at: clock });
    } });
    const settle = async () => {
      for (let k = 0; k < 10; k++) {
        while (io.size) await Promise.all([...io]);
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    const advance = async (ms) => {
      for (let i = 0; i < ms; i++) {
        await settle();
        clock += 1;
        for (const item of pending.filter((p) => p.at <= clock)) {
          pending.splice(pending.indexOf(item), 1);
          item.resolve();
        }
        await settle();
      }
    };
    writer.publish({ freshness: true });
    await advance(5);
    const eventAt = clock;
    const moved = { moved: true };
    writer.publish(moved);
    await advance(40);
    await writer.idle();
    publishMs = completed.find((entry) => entry.value === moved).at - eventAt;
    assert.ok(publishMs <= 20, `${publishMs} ms to publish`);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'feed.json'), 'utf8')), moved);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  // Luau: the publication lands 1 ms after a service poll started (the worst phase), the
  // poll's read sees the old bytes, reads take 10 ms and widget invalidation is held 20 ms.
  const { t } = attentionScene();
  const movedRows = topologyAt(T0, OUTPUTS.map((row) => ({ ...row, is_focused: row.id === 21,
    is_active: row.output === 'HDMI-A-1' ? row.id === 21 : row.is_active }))).workspaces;
  const fixtures = desktop(steady(t.state, 2000));
  const [result] = runLuau(`${PRELUDE}
    Host.watchDelay = 20
    local service = Host.service()
    local b = Host.widget("HDMI-A-1")
    Host.advance(2050)
    local polls = #service.updateTimes
    repeat Host.advance(1) until #service.updateTimes > polls
    local eventAt = Host.now + 1 - fixture("publishMs")
    local path = "${STATE}/niri-workspaces.json"
    local base = Host.decoded[Host.files[path]]
    Host.at(1, function()
      local value = table.clone(base)
      value.workspaces = fixture("moved")
      value.writtenAt = Host.now
      value.revision = base.revision + 1
      Host.decoded["moved-feed"] = value
      Host.files[path] = "moved-feed"
    end)
    local seenAt = nil
    while seenAt == nil and Host.now < eventAt + 300 do
      Host.advance(1)
      local node = b:find("ws-21")
      if node and node.props.selected then seenAt = Host.now end
    end
    emit({ elapsed = if seenAt then seenAt - eventAt else -1 })
  `, { fixtures: { desktop: fixtures, publishMs, moved: movedRows } }).emitted;
  const healthyEventToWidgetStateMs = result.elapsed;
  assert.ok(healthyEventToWidgetStateMs > 50, `${healthyEventToWidgetStateMs} ms: the worst phase was exercised`);
  assert.equal(healthyEventToWidgetStateMs <= 100, true, `${healthyEventToWidgetStateMs} ms`);
});

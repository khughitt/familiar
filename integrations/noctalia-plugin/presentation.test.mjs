// The Noctalia plugin's pure presentation against the Node producers it restates: every
// production Luau module runs under the pinned Luau 0.743 runtime inside
// tests/fixtures/noctalia-host.luau, a mock of Noctalia's host. Fixtures are real:
// attention states from the production reducer and store writer, and `familiar attention
// status` output from the real CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  crashCount as nodeCrashCount, healthStatus as nodeHealthStatus,
} from '../../src/attention/store.js';
import { writeJsonAtomic } from '../../src/bus/store.js';
import { attentionByWorkspace } from '../niri/attention.js';
import { LUAU, requireLuau, runLuau } from '../../tests/helpers/luau.mjs';
import {
  STATE, SOCKET, T0, topologyAt, attentionScene, luau, out,
} from '../../tests/helpers/noctalia-contract.mjs';

const BIN = fileURLToPath(new URL('../../bin/familiar', import.meta.url));
const MANIFEST = fileURLToPath(new URL('./plugin.toml', import.meta.url));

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

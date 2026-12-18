// The Noctalia plugin's service, widget and Alerts panel working together in the mocked
// host: navigation, dismissal, the Niri fallback, health notices and named faults. Mocked
// host contracts do not prove Wayland layout, gestures or native latency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLuau } from '../../tests/helpers/luau.mjs';
import {
  STATE, SOCKET, T0, OUTPUTS, topologyAt, healthAt, attentionScene, desktop, PRELUDE, luau, out,
  steady,
} from '../../tests/helpers/noctalia-contract.mjs';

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

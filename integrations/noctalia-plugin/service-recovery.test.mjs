// The Noctalia plugin's cadence and latency, and its recovery when the host aborts or stops
// the service. Mocked host contracts do not prove native latency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeJsonAtomic } from '../../src/bus/store.js';
import { createLatestWriter } from '../niri/topology.js';
import { traceAttention } from '../../tests/helpers/attention.js';
import { runLuau } from '../../tests/helpers/luau.mjs';
import {
  STATE, T0, OUTPUTS, topologyAt, healthAt, attentionScene, desktop, PRELUDE, luau, out, steady,
} from '../../tests/helpers/noctalia-contract.mjs';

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

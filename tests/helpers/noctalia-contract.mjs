// The desktop scene the Noctalia contract tests share: attention states from the production
// reducer, workspace feeds from the coordinator's own reducer, and the Luau prelude that
// plays them into the mocked host (tests/fixtures/noctalia-host.luau).
import { reduceTopology } from '../../integrations/niri/topology.js';
import { createRegistry, nativeEvent, traceAttention } from './attention.js';
import { runLuau } from './luau.mjs';

export const HOME = '/home/tester';
export const STATE = `${HOME}/.local/state/familiar`;
export const BOOT = '11111111-1111-4111-8111-111111111111';
export const SOCKET = '/run/user/1000/niri.wayland-1.sock';
export const T0 = 1_000_000;
export const EPOCH = { bootId: BOOT, desktopSession: SOCKET };
export const bytesOf = (value) => `${JSON.stringify(value, null, 2)}\n`;

export const niriRow = (id, idx, output, extra = {}) => ({
  id, idx, name: null, output, is_urgent: false, is_active: false, is_focused: false, active_window_id: 1, ...extra,
});
// Output A (DP-1) is focused on 10; output B (HDMI-A-1) also has a workspace at index 2.
export const OUTPUTS = [
  niriRow(10, 1, 'DP-1', { is_active: true, is_focused: true }), niriRow(11, 2, 'DP-1', { name: 'code' }),
  niriRow(20, 1, 'HDMI-A-1', { is_active: true }), niriRow(21, 2, 'HDMI-A-1', { is_urgent: true }),
];
export const topologyAt = (writtenAt, rows = OUTPUTS, extra = {}) => ({
  ...reduceTopology(null, { WorkspacesChanged: { workspaces: rows } }, { now: writtenAt, instanceId: 'coordinator-1', epoch: EPOCH }),
  ...extra,
});
export const healthAt = (writtenAt, extra = {}) => ({ schema: 2, instanceId: 'coordinator-1', epoch: EPOCH, owner: { pid: 77, start: '1' }, writtenAt, stopped: false, crashedAt: [], ...extra });

// A live desktop: an approval from codex root `a` on output B's workspace 21, a Claude
// input on output A's 11, a Codex worker approval and a withheld completion on 11.
export function attentionScene() {
  const t = traceAttention({ start: T0 - 100_000 });
  const r = createRegistry({ now: () => t.now });
  t.observe([]);
  const send = (harness, native, ids) => {
    const event = nativeEvent(harness, native, ids);
    r.apply(event, { storedInput: ids.storedInput });
    t.observe(r.rows(), event);
  };
  send('codex', 'PermissionRequest', { session: 'a' });
  send('claude-code', 'Notification:idle_prompt', { storedInput: true, session: 'b' });
  send('codex', 'UserPromptSubmit', { session: 'c' });
  send('codex', 'SubagentStart', { session: 'c', worker: 'w1' });
  send('codex', 'PermissionRequest', { session: 'c', worker: 'w1' });
  send('codex', 'Stop', { session: 'c' });
  t.desktop({ focused: '10', origins: { 'codex:a': '21', 'claude-code:b': '11', 'codex:c': '11' } });
  return { t, send, r };
}

// Files, decoded literals and environment for one Luau run. `events` replace a file's
// bytes at a virtual time; every byte string gets its decoded literal.
export function desktop({ state, topology, health, events = [], env = {}, extraDecoded = [] }) {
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

export const PRELUDE = `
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
export const luau = (body, fixtures) => runLuau(`${PRELUDE}\n${body}`, { fixtures: { desktop: desktop(fixtures) } });
export const out = (result) => result.emitted;

// A steady, healthy desktop: feed refreshed every second, heartbeat every two.
export function steady(state, until = 30_000, rows = OUTPUTS) {
  const events = [];
  for (let at = T0 + 1000; at <= T0 + until; at += 1000) events.push({ at, file: 'niri-workspaces.json', value: topologyAt(at, rows) });
  for (let at = T0 + 2000; at <= T0 + until; at += 2000) events.push({ at, file: 'attention-health.json', value: healthAt(at) });
  return { state, topology: topologyAt(T0, rows), health: healthAt(T0), events };
}

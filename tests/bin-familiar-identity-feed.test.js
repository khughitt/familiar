import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { encodeRgba } from 'familiar-theme';
import { bin, isolatedEnv } from './helpers/familiar-cli.js';
import { writeTheme, writeProfile } from './helpers/themes.js';
import { identityColors } from '../src/theme/ramp.js';
import { slotForColor } from '../src/protocol/slot-hues.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fam-feed-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = isolatedEnv({ root });
  env.FAMILIAR_THEMES_DIR = join(root, 'themes');
  const theme = writeTheme(env.FAMILIAR_THEMES_DIR, 'fixture');
  const scheme = join(env.FAMILIAR_CONFIG_DIR, 'scheme.json');
  const config = join(env.FAMILIAR_CONFIG_DIR, 'config.yaml');
  const sessions = join(env.FAMILIAR_STATE_DIR, 'sessions.json');
  const registry = join(env.RELAY_STATE_DIR, 'agents.json');
  mkdirSync(env.RELAY_STATE_DIR, { mode: 0o700 });
  writeFileSync(config, 'theme: fixture\nmotion: off\nfamilies: {other: absent}\n');
  const setTone = mode => writeFileSync(scheme, JSON.stringify({ mode, satScale: 0.65 }));
  setTone('dark');
  const run = (...args) => spawnSync(process.execPath, [bin, 'identity-feed', ...args], {
    env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  const feed = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.equal(result.stderr, '');
    return JSON.parse(result.stdout);
  };
  return { theme, scheme, config, sessions, registry, setTone, run, feed };
}

function seed(f) {
  const cwd = '/private-project';
  const process = { platform: 'linux', host: 'host', bootId: randomUUID(), pid: 51, start: '20' };
  const registry = { schema: 2, generation: randomUUID(), revision: 1, agents: {} };
  const store = { schema: 1, registry: null, sessions: {}, ended: {} };
  const projectColor = '#ab8031';
  for (const id of ['z', 'b', 'a']) {
    const agentId = 'codex:' + id;
    const row = { id: agentId, harness: 'codex', sessionId: id, scope: 'session', process, cwd,
      remote: null, repoRoot: cwd, projectKey: 'private', project: 'private', state: 'working', updatedAt: 50 };
    registry.agents[agentId] = row;
    store.sessions[id] = { ...row, agentId, pid: 51, starttime: 20, seq: 1,
      basis: { agentId, cwd, process, generation: registry.generation }, repositoryRoot: cwd,
      projectColor: id === 'a' ? projectColor : null, role: null, family: id === 'z' ? 'other' : null };
  }
  const save = () => {
    writeFileSync(f.registry, JSON.stringify(registry), { mode: 0o600 });
    writeFileSync(f.sessions, JSON.stringify(store));
  };
  save();
  return { registry, store, save, projectColor };
}

test('a phone question reads one fresh card with original PNG bytes and client tone', t => {
  const f = fixture(t);
  const { registry, save, projectColor } = seed(f);
  const question = { from: { agentId: 'codex:a' } };
  const id = question.from.agentId;
  const point = (...args) => f.feed('--agent', id, ...args).agents[0];
  const inputs = [f.sessions, f.registry, f.scheme, f.config];
  const before = inputs.map(file => readFileSync(file));
  const list = f.feed('--pretty', '--tone', 'light');
  assert.deepEqual(Object.keys(list).sort(), ['agents', 'schema']);
  assert.equal(list.schema, 1);
  assert.deepEqual(list.agents.map(row => row.agentId), ['codex:a', 'codex:b', 'codex:z']);
  const [a, b, z] = list.agents;
  assert.deepEqual(Object.keys(a).sort(), ['agentId','identity','issue','motion','motionPolicy','state']);
  assert.deepEqual(Object.keys(a.identity).sort(), ['color','hue','label','member','theme']);
  assert.deepEqual(Object.keys(a.identity.color).sort(), ['backdrop','base','highlight','light','project','shadow']);
  const colors = mode => identityColors({ slot: slotForColor(projectColor), projectColor }, { mode, satScale: 0.65 });
  assert.deepEqual(a.identity.color, colors('light'));
  assert.equal(b.identity.color.project, b.identity.color.light);
  assert.equal(z.issue, 'identity-unavailable');
  assert.equal(f.feed('--agent', z.agentId).agents[0].portrait, null);
  const base = readFileSync(join(f.theme, 'sprites/pip/working.png')).toString('base64');
  assert.equal(point('--tone', 'light').portrait.data, base);
  const light = encodeRgba({ w: 1, h: 1, buf: Uint8Array.of(12, 34, 56, 255) });
  writeFileSync(join(f.theme, 'sprites/pip/working.light.png'), light);
  const fromLightPhone = point('--tone', 'light');
  assert.deepEqual(fromLightPhone.portrait, { form: 'sprite', mediaType: 'image/png', data: light.toString('base64') });
  assert.equal(point().portrait.data, base);
  assert.deepEqual(fromLightPhone.identity, a.identity);
  assert.deepEqual(point().identity.color, colors('dark'));
  assert.deepEqual(inputs.map(file => readFileSync(file)), before);
  registry.agents[id].state = 'needs-approval';
  save();
  const profile = writeProfile(f.theme, 'pip');
  // A portrait larger than the default subprocess stdout buffer survives the adapter.
  const bytes = encodeRgba({ w: 512, h: 512, buf: randomBytes(512 * 512 * 4) });
  writeFileSync(join(profile, 'needs-approval.png'), bytes);
  const current = point('--tone=light');
  assert.deepEqual(Object.keys(current).sort(), [...Object.keys(a), 'portrait'].sort());
  assert.deepEqual([current.state, current.motion, current.motionPolicy, current.issue], ['needs-approval','flash','off',null]);
  assert.deepEqual(current.portrait, { form: 'profile', mediaType: 'image/png', data: bytes.toString('base64') });
  f.setTone('light');
  assert.deepEqual(point().identity.color, colors('light'));
  assert.deepEqual(point('--tone=dark').identity.color, colors('dark'));
  rmSync(join(profile, 'needs-approval.png'));
  const broken = point();
  assert.equal(broken.portrait, null);
  assert.equal(broken.issue, 'portrait-unavailable');
  assert.deepEqual(broken.identity, a.identity);
  registry.agents[id].state = 'done'; // updatedAt is far past the done TTL.
  save();
  assert.equal(point().state, 'idle');
});

test('registry recreation and re-admission bind a card only to its current root', t => {
  const f = fixture(t);
  const empty = { schema: 1, agents: [] };
  assert.deepEqual(f.feed(), empty);
  assert.equal(existsSync(f.registry), false);
  const { registry, store, save } = seed(f);
  const id = 'codex:a';
  const point = () => f.feed('--agent', id);
  const old = registry.agents[id];
  delete registry.agents[id];
  save();
  assert.deepEqual(point(), empty);
  registry.agents[id] = old;
  registry.generation = randomUUID();
  save();
  assert.equal(point().agents[0].issue, 'identity-unavailable');
  store.sessions.a.basis.generation = registry.generation;
  save();
  assert.equal(point().agents[0].identity.label, 'Pip');
  assert.deepEqual(f.feed('--agent', 'a'), empty);
});

test('usage, config and whole-store failures have diagnostics and empty stdout, even on a miss', t => {
  const f = fixture(t);
  const fails = (...args) => {
    const result = f.run(...args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
  };
  for (const args of [['--tone'], ['--tone', 'blue'], ['--agent'], ['unexpected']]) fails(...args);
  const miss = () => fails('--agent', 'codex:gone', '--tone', 'light');
  rmSync(f.scheme);
  miss();
  writeFileSync(f.scheme, 'invalid');
  miss();
  f.setTone('dark');
  writeFileSync(f.sessions, 'invalid');
  miss();
  rmSync(f.sessions);
  writeFileSync(f.registry, '{}', { mode: 0o600 });
  miss();
  rmSync(f.registry);
  for (const config of ['motion: invalid', 'theme: 42', 'theme: [', 'settings', '- theme: fixture', 'null']) {
    writeFileSync(f.config, config);
    miss();
  }
});

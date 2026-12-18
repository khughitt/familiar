import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const bin = fileURLToPath(new URL('../bin/familiar-niri', import.meta.url));

test('familiar-niri rejects trailing arguments', () => {
  const result = spawnSync(process.execPath, [bin, 'sync', 'unexpected'], {
    encoding: 'utf8', env: { PATH: '' },
  });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'usage: familiar-niri <sync | watch>\n');
});

test('familiar-niri names a relative state override in one line, without a stack', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'familiar-niri-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const value of ['', 'state']) {
    const result = spawnSync(process.execPath, [bin, 'sync'], {
      cwd: dir, encoding: 'utf8', env: { PATH: '', HOME: dir, FAMILIAR_STATE_DIR: value },
    });
    assert.equal(result.status, 1, JSON.stringify(value));
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'familiar-niri: FAMILIAR_STATE_DIR must be an absolute path\n');
  }
});

test('the bridge resyncs on a sessions.json rename', { timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'familiar-niri-watch-'));
  const state = join(dir, 'state');
  const fakeBin = join(dir, 'bin');
  await mkdir(state); await mkdir(fakeBin);
  const ready = join(dir, 'ready');
  const config = join(dir, 'config');
  await mkdir(config);
  // DND on: this coordinator can never send a toast, and the real noctalia is never reached.
  await writeFile(join(fakeBin, 'noctalia'), `#!${process.execPath}
process.stdout.write('on\\n');
`, { mode: 0o755 });
  await writeFile(join(fakeBin, 'niri'), `#!${process.execPath}
import { writeFileSync } from 'node:fs';
if (process.argv.includes('windows')) {
  process.stdout.write(JSON.stringify([{ id: 7, pid: ${process.pid}, workspace_id: 2 }]));
} else {
  writeFileSync(${JSON.stringify(ready)}, 'ready');
  setInterval(() => {}, 1000);
}
`, { mode: 0o755 });
  const child = spawn(process.execPath, [bin, 'watch'], { detached: true,
    env: { HOME: dir, FAMILIAR_STATE_DIR: state, FAMILIAR_CONFIG_DIR: config, PATH: fakeBin },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = once(child, 'close');
  const stop = () => {
    try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  const onTerm = async () => { stop(); await closed; process.exit(143); };
  const onInt = async () => { stop(); await closed; process.exit(130); };
  process.once('exit', stop);
  process.once('SIGTERM', onTerm);
  process.once('SIGINT', onInt);
  t.after(async () => {
    stop();
    await closed;
    process.removeListener('exit', stop);
    process.removeListener('SIGTERM', onTerm);
    process.removeListener('SIGINT', onInt);
    await rm(dir, { recursive: true, force: true });
  });
  const waitFor = async (path, expected) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try { if (await readFile(path, 'utf8') === expected) return; } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      assert.equal(child.exitCode, null, stderr);
      await delay(20);
    }
    assert.fail(`timed out waiting for ${expected}: ${stderr}`);
  };
  await waitFor(ready, 'ready');
  await waitFor(join(state, 'niri-windows.json'), '{}\n');
  const session = { sessionId: 's1', harness: 'claude-code', agentId: 'claude-code:s1',
    basis: { generation: 'generation', agentId: 'claude-code:s1', cwd: '/repo', process: null },
    project: 'repo', projectKey: 'path:/repo', cwd: '/repo', remote: null,
    repoRoot: null, repositoryRoot: null, projectColor: null,
    pid: process.pid, starttime: 1, seq: 1, state: 'idle', updatedAt: 1 };
  await writeFile(join(state, 'new-sessions.json'), JSON.stringify({ schema: 1, registry: null,
    sessions: { s1: session }, ended: {} }));
  await rename(join(state, 'new-sessions.json'), join(state, 'sessions.json'));
  await waitFor(join(state, 'niri-windows.json'), '{\n  "s1": {\n    "windowId": 7,\n    "workspaceId": 2\n  }\n}\n');
});

test('sync writes the window map and makes one attention pass from a workspace query', { timeout: 20_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'familiar-niri-sync-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = join(dir, 'state');
  const fakeBin = join(dir, 'bin');
  await mkdir(state); await mkdir(fakeBin);
  await writeFile(join(fakeBin, 'noctalia'), `#!${process.execPath}
process.stdout.write('on\\n');
`, { mode: 0o755 });
  await writeFile(join(fakeBin, 'niri'), `#!${process.execPath}
const args = process.argv.slice(2).join(' ');
if (args === 'msg -j windows') process.stdout.write('[]');
else if (args === 'msg -j workspaces') process.stdout.write(JSON.stringify([{ id: 4, idx: 1, name: null, output: 'DP-1',
  is_urgent: false, is_active: true, is_focused: true, active_window_id: null }]));
else process.exit(9);
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, [bin, 'sync'], { encoding: 'utf8',
    env: { HOME: dir, FAMILIAR_STATE_DIR: state, FAMILIAR_CONFIG_DIR: join(dir, 'config'), PATH: fakeBin } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(join(state, 'niri-windows.json'), 'utf8'), '{}\n');
  const attention = JSON.parse(await readFile(join(state, 'attention.json'), 'utf8'));
  assert.deepEqual([attention.desktop.status, attention.desktop.dnd], ['known', 'on']);
  assert.deepEqual(attention.desktop.workspaces.map((row) => row.id), ['4']);
});

// Several themes are live at once, so the window tag comes from each intent record's own
// identity: sync lights the window from intent.json without reading config.yaml (here one
// loadConfig would refuse).
test('sync tags a window with the intent record\'s theme and member, reading no config', { timeout: 20_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'familiar-niri-tag-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = join(dir, 'state');
  const config = join(dir, 'config');
  const fakeBin = join(dir, 'bin');
  const sent = join(dir, 'sent.jsonl');
  await mkdir(state); await mkdir(config); await mkdir(fakeBin);
  await writeFile(join(config, 'config.yaml'), 'theme: cats\nmotion: sometimes\n');
  await writeFile(join(fakeBin, 'noctalia'), `#!${process.execPath}
process.stdout.write('on\\n');
`, { mode: 0o755 });
  await writeFile(join(fakeBin, 'niri'), `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const args = argv.join(' ');
if (args === 'msg -j windows') process.stdout.write(JSON.stringify([{ id: 7, pid: ${process.pid}, workspace_id: 4, signal: null }]));
else if (args === 'msg -j workspaces') process.stdout.write(JSON.stringify([{ id: 4, idx: 1, name: null, output: 'DP-1',
  is_urgent: false, is_active: true, is_focused: true, active_window_id: null }]));
else if (argv[1] === 'set-window-signal') appendFileSync(${JSON.stringify(sent)}, JSON.stringify(argv.slice(1)) + '\\n');
else process.exit(9);
`, { mode: 0o755 });
  const session = { sessionId: 's1', harness: 'claude-code', agentId: 'claude-code:s1',
    basis: { generation: 'generation', agentId: 'claude-code:s1', cwd: '/repo', process: null },
    project: 'repo', projectKey: 'path:/repo', cwd: '/repo', remote: null,
    repoRoot: null, repositoryRoot: null, projectColor: null,
    pid: process.pid, starttime: 1, seq: 1, state: 'needs-input', updatedAt: 1 };
  await writeFile(join(state, 'sessions.json'), JSON.stringify({ schema: 1, registry: null, sessions: { s1: session }, ended: {} }));
  await writeFile(join(state, 'intent.json'), JSON.stringify({ s1: { expiresAt: null, after: null, current: {
    sessionId: 's1', state: 'needs-input', urgency: 'demand', motion: 'pulse', motionPolicy: 'full',
    color: { base: '#e5a33c' }, identity: { theme: 'forest', member: 'ginger' },
  } } }));
  const result = spawnSync(process.execPath, [bin, 'sync'], { encoding: 'utf8',
    env: { HOME: dir, FAMILIAR_STATE_DIR: state, FAMILIAR_CONFIG_DIR: config, PATH: fakeBin } });
  assert.equal(result.status, 0, result.stderr);
  const [args] = (await readFile(sent, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(args.slice(args.indexOf('--tag')), ['--tag', 'forest/ginger']);
});

test('watch reconnects when niri event-stream exits with EOF and stays alive without crashing', { timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'familiar-niri-reconnect-'));
  const state = join(dir, 'state');
  const config = join(dir, 'config');
  const fakeBin = join(dir, 'bin');
  const counter = join(dir, 'streams.txt');
  await mkdir(state); await mkdir(config); await mkdir(fakeBin);
  await writeFile(join(fakeBin, 'noctalia'), `#!${process.execPath}
process.stdout.write('on\\n');
`, { mode: 0o755 });
  await writeFile(join(fakeBin, 'niri'), `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
if (process.argv.includes('windows')) {
  process.stdout.write('[]');
} else {
  appendFileSync(${JSON.stringify(counter)}, '1\\n');
  const n = readFileSync(${JSON.stringify(counter)}, 'utf8').trim().split('\\n').length;
  const ws = (id, focused) => ({ id, idx: id, name: null, output: 'DP-1', is_urgent: false,
    is_active: focused, is_focused: focused, active_window_id: null });
  if (n === 1) {
    process.stdout.write(JSON.stringify({ WorkspacesChanged: { workspaces: [ws(1, true), ws(2, false)] } }) + '\\n');
    setTimeout(() => process.exit(1), 50);
  } else {
    process.stdout.write(JSON.stringify({ WorkspacesChanged: { workspaces: [ws(1, false), ws(2, true)] } }) + '\\n');
    setInterval(() => {}, 1000);
  }
}
`, { mode: 0o755 });
  const child = spawn(process.execPath, [bin, 'watch'], { detached: true,
    env: { HOME: dir, FAMILIAR_STATE_DIR: state, FAMILIAR_CONFIG_DIR: config, PATH: fakeBin },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = once(child, 'close');
  const stop = () => {
    try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  t.after(async () => {
    stop();
    await closed;
    await rm(dir, { recursive: true, force: true });
  });
  const deadline = Date.now() + 5000;
  let feed = null;
  while (Date.now() < deadline) {
    assert.equal(child.exitCode, null, `coordinator exited unexpectedly: ${stderr}`);
    try {
      const parsed = JSON.parse(await readFile(join(state, 'niri-workspaces.json'), 'utf8'));
      if (parsed.connected && parsed.workspaces.find((w) => w.is_focused)?.id === '2') {
        feed = parsed;
        break;
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    await delay(25);
  }
  assert.ok(feed, `timed out waiting for reconnected feed: ${stderr}`);
  assert.equal(child.exitCode, null);
  assert.match(stderr, /reconnecting/);
  assert.match(stderr, /event stream reconnected/);
  const health = JSON.parse(await readFile(join(state, 'attention-health.json'), 'utf8'));
  assert.deepEqual(health.crashedAt, []);
  stop();
  const [code] = await closed;
  assert.equal(code, 0, stderr);
});

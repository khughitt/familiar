// The popup preview's launcher, run as a process against stub `qs` and `niri` commands:
// what it asks Quickshell to play, and that it starts nothing when it cannot say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { USAGE } from '../integrations/niri-desktop/preview.mjs';
import { writeTheme } from './helpers/themes.js';

const bin = fileURLToPath(new URL('../bin/familiar-popup-preview', import.meta.url));
const PREVIEW_QML = fileURLToPath(new URL('../integrations/niri-desktop/preview.qml', import.meta.url));

function scene(t, { qsExit = 0, niri = 'printf \'%s\' \'{"name":"DP-9"}\'' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-popup-preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (name) => join(dir, name);
  for (const name of ['stubs', 'home', 'config', 'state', 'themes']) mkdirSync(at(name));
  writeFileSync(join(at('config'), 'config.yaml'), 'theme: nook\n');
  writeFileSync(join(at('config'), 'scheme.json'), JSON.stringify({ mode: 'dark', satScale: 1 }));
  writeTheme(at('themes'), 'nook', { member: 'pip' });
  const stub = (name, body) => {
    writeFileSync(join(at('stubs'), name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(at('stubs'), name), 0o755);
  };
  stub('qs', `printf '%s\\n' "$@" > "${at('qs-args')}"\nprintf '%s' "$FAMILIAR_POPUP_PREVIEW" > "${at('qs-request')}"\n`
    + `printf '%s' "$WAYLAND_DISPLAY" > "${at('qs-display')}"\nexit ${qsExit}`);
  stub('niri', `printf '%s\\n' "$@" > "${at('niri-args')}"\n${niri}`);
  // Built key by key: nothing of the suite's own environment reaches the launcher.
  const env = {
    PATH: at('stubs'), HOME: at('home'), FAMILIAR_CONFIG_DIR: at('config'),
    FAMILIAR_STATE_DIR: at('state'), FAMILIAR_THEMES_DIR: at('themes'), WAYLAND_DISPLAY: 'wayland-test',
  };
  return {
    at,
    stub,
    env,
    run: (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env }),
    lines: (name) => readFileSync(at(name), 'utf8').trimEnd().split('\n'),
    request: () => JSON.parse(readFileSync(at('qs-request'), 'utf8')),
  };
}

test('it plays the chosen kinds on the focused output through the preview beside it', (t) => {
  const s = scene(t);
  const result = s.run('--member', 'pip', '--kind', 'error', '--kind', 'completion');
  assert.deepEqual([result.status, result.stderr], [0, '']);
  assert.deepEqual(s.lines('niri-args'), ['msg', '-j', 'focused-output']);
  assert.deepEqual(s.lines('qs-args'), ['--no-color', '-p', PREVIEW_QML]);
  const request = s.request();
  assert.deepEqual([request.output, request.loop], ['DP-9', false]);
  assert.deepEqual(request.moments.map((moment) => [moment.label, moment.kind, moment.motionPolicy, moment.style, moment.choreography]),
    [['error', 'error', 'full', 'plain', null], ['completion', 'completion', 'full', 'plain', null]]);
  for (const moment of request.moments) {
    assert.ok(isAbsolute(moment.sprite) && moment.sprite.startsWith(s.at('themes')) && existsSync(moment.sprite), moment.sprite);
  }
});

test('a named output is used as given, without asking niri', (t) => {
  const s = scene(t);
  const result = s.run('--member', 'pip', '--kind', 'error', '--output', 'HDMI-A-1', '--loop', '--choreography', 'peek', '--style', 'lively');
  assert.deepEqual([result.status, result.stderr], [0, '']);
  assert.equal(existsSync(s.at('niri-args')), false);
  const request = s.request();
  assert.deepEqual([request.output, request.loop, request.moments[0].choreography, request.moments[0].style], ['HDMI-A-1', true, 'peek', 'lively']);
});

test('the preview\'s exit status is the launcher\'s', (t) => {
  const s = scene(t, { qsExit: 1 });
  assert.equal(s.run('--member', 'pip', '--kind', 'error').status, 1);
});

test('a refused argument prints its reason and the usage, and starts nothing', (t) => {
  const s = scene(t);
  const result = s.run('--kind', 'error');
  assert.deepEqual([result.status, result.stdout, result.stderr],
    [1, '', `familiar-popup-preview: --member is required\n${USAGE}\n`]);
  assert.equal(existsSync(s.at('qs-args')), false);
  assert.equal(existsSync(s.at('niri-args')), false);
});

test('an unknown member or theme is one line, and starts nothing', (t) => {
  const s = scene(t);
  for (const args of [['--member', 'nobody'], ['--member', 'pip', '--theme', 'absent']]) {
    const result = s.run(...args, '--output', 'DP-1');
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /^familiar-popup-preview: .+\n$/);
    assert.equal(result.stderr.includes('\n    at '), false, 'no stack');
    assert.equal(existsSync(s.at('qs-args')), false);
  }
});

test('a focused output niri cannot name is one line, and starts nothing', (t) => {
  for (const niri of ['exit 1', 'printf \'%s\' \'{"name":""}\'', 'printf \'%s\' \'null\'', 'printf nonsense']) {
    const s = scene(t, { niri });
    const result = s.run('--member', 'pip');
    assert.equal(result.status, 1, niri);
    assert.match(result.stderr, /^familiar-popup-preview: focused output: .+\n$/, niri);
    assert.equal(existsSync(s.at('qs-args')), false, niri);
  }
});

test('a missing qs is one line', (t) => {
  const s = scene(t);
  rmSync(join(s.at('stubs'), 'qs'));
  const result = s.run('--member', 'pip', '--kind', 'error');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^familiar-popup-preview: qs: .+\n$/);
});

test('Quickshell starts with the launcher\'s own environment, which names its display', (t) => {
  const s = scene(t);
  assert.equal(s.run('--member', 'pip', '--kind', 'error').status, 0);
  assert.equal(readFileSync(s.at('qs-display'), 'utf8'), 'wayland-test');
});

test('a stop sent to the launcher ends the preview too', async (t) => {
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    const s = scene(t);
    // A preview that stays up until it is told to stop, and records what told it.
    writeFileSync(s.at('qs.js'), `const { writeFileSync } = require('node:fs');
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { writeFileSync(${JSON.stringify(s.at('qs-stopped'))}, signal); process.exit(0); });
setInterval(() => {}, 1000);
writeFileSync(${JSON.stringify(s.at('qs-ready'))}, String(process.pid));
`);
    s.stub('qs', `exec "${process.execPath}" "${s.at('qs.js')}"`);
    const child = spawn(process.execPath, [bin, '--member', 'pip', '--kind', 'error', '--loop'], { env: s.env, stdio: 'ignore' });
    // Whatever this case finds, it leaves neither process behind. The stub's pid is
    // read while its scene still stands: the scene is removed before this runs.
    let stubPid = 0;
    t.after(() => {
      child.kill('SIGKILL');
      if (stubPid > 0) try { process.kill(stubPid, 'SIGKILL'); } catch { /* already gone */ }
    });
    const closed = once(child, 'close').then(() => true);
    for (let waited = 0; stubPid === 0; waited += 20) {
      assert.ok(waited < 20000 && child.exitCode === null, 'the preview started');
      await sleep(20);
      if (existsSync(s.at('qs-ready'))) stubPid = Number(readFileSync(s.at('qs-ready'), 'utf8'));
    }
    child.kill(signal);
    assert.equal(await Promise.race([closed, sleep(10000, false, { ref: false })]), true, `${signal} ended the launcher`);
    assert.equal(readFileSync(s.at('qs-stopped'), 'utf8'), signal);
  }
});

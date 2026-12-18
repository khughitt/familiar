// familiar's declared command table equals its rows in tools/cli.toml, and the binary
// behaves as the CLI vocabulary requires (tools/cli.toml and tools/cli_surface.py).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMANDS } from '../src/commands.js';
import { spawnAll } from './helpers/spawn-all.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'familiar');
const key = (row) => JSON.stringify(row);
const normalize = (names) => [...names.filter((n) => n.startsWith('--')), ...names.filter((n) => !n.startsWith('--'))];

function liveRows() {
  const rows = new Set();
  for (const cmd of COMMANDS) {
    rows.add(key(['command', cmd.path, cmd.summary]));
    (cmd.args ?? []).forEach((a, i) => rows.add(key(['arg', cmd.path, i, a.name, a.value, a.values ?? [], a.required, a.variadic ?? false])));
    // `default`, `arity` and `required` are columns of the shared table that no option here declares.
    for (const o of /** @type {(import('../src/commands.js').CommandOption & {default?: string, arity?: string, required?: boolean})[]} */ (cmd.options ?? [])) {
      const flag = o.value === 'none';
      rows.add(key(['option', cmd.path, normalize(o.names), o.value, o.values ?? [], flag ? (o.default === 'true' ? 'true' : null) : (o.default ?? null), flag ? null : (o.arity ?? '1'), o.repeatable ?? false, o.required ?? false]));
    }
  }
  return rows;
}

function tableRows() {
  const text = execFileSync('python3', [path.join(ROOT, 'tools', 'cli_surface.py'), 'rows', 'familiar', path.join(ROOT, 'tools', 'cli.toml')], { encoding: 'utf8' });
  return new Set(text.trim().split('\n').map((line) => key(JSON.parse(line))));
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'familiar-cli-'));
const base = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_STATE_HOME: path.join(home, 'state') };
const run = (args, env = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...base, ...env } });

// An installed, active theme (src/bus/paths.js resolves familiar's config dir from
// HOME, not the XDG_* vars above) so every leaf command below has something real to
// report on -- the same committed placeholder pack tests/fixtures/theme-pack, and the
// same shadow-as-a-user-theme mechanism tests/cli-help.test.js and tests/theme-catalog.test.js
// .test.js already use.
const configDir = path.join(home, '.config', 'familiar');
const themeFixture = path.join(ROOT, 'tests', 'fixtures', 'theme-pack');
fs.mkdirSync(path.join(configDir, 'themes'), { recursive: true });
fs.cpSync(themeFixture, path.join(configDir, 'themes', 'fixture'), { recursive: true });
fs.writeFileSync(path.join(configDir, 'config.yaml'), 'theme: fixture\nmotion: full\n');
fs.writeFileSync(path.join(configDir, 'scheme.json'), JSON.stringify({ mode: 'dark', satScale: 1 }));

test('declared surface equals tools/cli.toml', () => {
  const live = liveRows(), table = tableRows();
  assert.deepEqual({ parserOnly: [...live].filter((r) => !table.has(r)), tableOnly: [...table].filter((r) => !live.has(r)) }, { parserOnly: [], tableOnly: [] });
});

test('help on root and every command, families and protocol commands included', async () => {
  const cmds = [{ path: [] }, ...COMMANDS];
  const argvs = cmds.flatMap((cmd) => [[...cmd.path, '--help'], [...cmd.path, '-h'], ...(cmd.path.length ? [['help', ...cmd.path]] : [])]);
  const results = await spawnAll(argvs.map((args) => ({ command: process.execPath, args: [BIN, ...args], env: base })));
  const ran = new Map(argvs.map((args, i) => [args.join('\0'), results[i]]));
  const of = (args) => ran.get(args.join('\0'));
  for (const cmd of cmds) {
    for (const flag of ['--help', '-h']) {
      const r = of([...cmd.path, flag]);
      assert.deepEqual({ path: cmd.path, flag, status: r.status, err: r.stderr, empty: r.stdout === '' }, { path: cmd.path, flag, status: 0, err: '', empty: false });
    }
    if (cmd.path.length) assert.equal(of(['help', ...cmd.path]).stdout, of([...cmd.path, '--help']).stdout);
  }
});

test('version', () => {
  for (const flag of ['--version', '-V']) { const r = run([flag]); assert.equal(r.status, 0); assert.match(r.stdout, /^familiar \d/); }
});

test('usage errors exit 2 with stderr only', () => {
  for (const args of [['bogus'], ['theme', 'bogus'], ['whoami', '--bogus'], ['theme', 'add'], ['help', 'bogus'], ['--json', 'theme', 'list', '--pretty']]) {
    const r = run(args);
    assert.deepEqual({ args, status: r.status, out: r.stdout }, { args, status: 2, out: '' });
    assert.ok(r.stderr.trim().split('\n').length <= 2, r.stderr);
  }
});

test('enum baselines cover every enum row', () => {
  /** @type {[string[], string, string[]][]} */
  const baselines = [
    [['scheme', 'set'], 'scheme', ['scheme', 'set', 'dark']],
    [['identity-feed'], '--tone', ['identity-feed', '--tone', 'light']],
  ];
  const table = [...tableRows()].map((r) => JSON.parse(r)).filter((r) => (r[0] === 'arg' && r[4] === 'enum') || (r[0] === 'option' && r[3] === 'enum')).map((r) => `${r[1].join(' ')} ${r[0] === 'arg' ? r[3] : r[2][0]}`).sort();
  assert.deepEqual(baselines.map(([p, b]) => `${p.join(' ')} ${b}`).sort(), table, 'every enum row needs a baseline');
  for (const [path, binding, argv] of baselines) {
    assert.equal(run(argv).status, 0, argv.join(' '));
    const bad = [...argv]; bad[argv.length - 1] = '__not_in_set__';
    const r = run(bad);
    assert.equal(r.status, 2); assert.ok(r.stderr.includes(binding) && r.stderr.includes('__not_in_set__'), r.stderr);
  }
});

test('global routing, output precedence, json failure', () => {
  for (const args of [['--json', 'theme', 'list'], ['theme', 'list', '--json']]) assert.equal(typeof JSON.parse(run(args).stdout), 'object', args.join(' '));
  for (const args of [['--pretty', 'theme', 'list'], ['theme', 'list', '--pretty'], ['theme', 'list']]) assert.throws(() => JSON.parse(run(args).stdout), args.join(' '));
  assert.equal(typeof JSON.parse(run(['theme', 'list'], { FAMILIAR_FORMAT: 'json' }).stdout), 'object');
  assert.throws(() => JSON.parse(run(['--pretty', 'theme', 'list'], { FAMILIAR_FORMAT: 'json' }).stdout));
  const r = run(['--json', 'theme', 'show', 'no-such-theme']);
  assert.equal(r.status, 1); assert.equal(r.stdout, '');
  const err = JSON.parse(r.stderr).error;
  assert.equal(typeof err.kind, 'string'); assert.equal(typeof err.detail, 'string');
});

test('color', () => {
  assert.equal(run(['--color', 'never', 'theme', 'list']).status, 0);
  assert.equal(run(['theme', 'list', '--color', 'never']).status, 0);
  assert.equal(run(['--color', 'sometimes', 'theme', 'list']).status, 2);
  assert.equal(run(['theme', 'list'], { FAMILIAR_COLOR: 'always' }).status, 0);
});

test('completion callback and scripts', () => {
  const candidates = (words, index) => run(['--', ...words], { FAMILIAR_COMPLETE: 'zsh', FAMILIAR_COMPLETE_INDEX: String(index) }).stdout.split('\n').filter(Boolean).map((l) => l.split('\t')[0]);
  assert.deepEqual(candidates(['familiar', 'identity-feed', '--tone', ''], 3), ['dark', 'light']);
  const root = candidates(['familiar', ''], 1);
  for (const cmd of COMMANDS) if (cmd.path.length === 1) assert.ok(root.includes(cmd.path[0]), cmd.path[0]);
  assert.ok(candidates(['familiar', 'theme', ''], 2).includes('preview'));
  assert.deepEqual(candidates(['familiar', 'attention', ''], 2).sort(), ['dismiss', 'popup', 'status']);
  assert.ok(candidates(['familiar', 'projects', '--'], 2).includes('--rows'));
  assert.deepEqual(candidates(['familiar', 'scheme', 'set', ''], 3).sort(), ['dark', 'light']);
  assert.deepEqual(candidates(['familiar', 'th'], 1), ['theme']);
  assert.deepEqual(candidates(['familiar', '--json', 'scheme', 'set', 'd'], 4), ['dark']);
  assert.deepEqual(candidates(['familiar', 'scheme', 'set', '--sat', '1.2', ''], 5).sort(), ['dark', 'light']);
  assert.deepEqual(candidates(['familiar', 'scheme', 'set', '--sat', ''], 4), []);
  const zsh = path.join(home, '_familiar'); fs.writeFileSync(zsh, run([], { FAMILIAR_COMPLETE: 'zsh' }).stdout);
  assert.equal(execFileSync('zsh', ['-f', '-c', `autoload -Uz compinit; compinit -D -u; source ${zsh}; print -r -- \${_comps[familiar]}`], { encoding: 'utf8' }).trim(), '_familiar');
  const bash = path.join(home, 'familiar.bash'); fs.writeFileSync(bash, run([], { FAMILIAR_COMPLETE: 'bash' }).stdout);
  execFileSync('bash', ['-c', `source ${bash}; complete -p familiar`]);
});

// A command is a family (a grouping row, never invoked -- it always resolves to
// help) when some other row's path has it as a proper prefix. Families and protocol
// rows are outside the output-mode contract: a family is always help, and a protocol
// command speaks its own protocol instead.
const isFamily = (cmd) => COMMANDS.some((d) => d.path.length > cmd.path.length
  && cmd.path.every((p, i) => d.path[i] === p));

test('output mode is honoured by every non-protocol, non-family command', () => {
  const scratch = () => fs.mkdtempSync(path.join(home, 'scratch-'));

  // A fresh theme source, distinct id, so `theme add` has something new to install
  // without colliding with the "fixture" theme every other invocation below reads.
  const addSource = scratch();
  fs.cpSync(themeFixture, addSource, { recursive: true });
  fs.writeFileSync(
    path.join(addSource, 'theme.yaml'),
    fs.readFileSync(path.join(addSource, 'theme.yaml'), 'utf8')
      .replace('id: fixture', 'id: fixture-added').replace('label: Fixture', 'label: Fixture Added'),
  );

  // One argv per leaf command that succeeds against the fixture set up above --
  // derived from the table below (every non-family, non-protocol row must have one),
  // not the other way around.
  const invocations = {
    whoami: () => ['whoami', scratch()],
    projects: () => ['projects', scratch()],
    'theme list': () => ['theme', 'list'],
    'theme add': () => ['theme', 'add', addSource],
    'theme remove': () => {
      fs.cpSync(themeFixture, path.join(configDir, 'themes', 'fixture-removed'), { recursive: true });
      return ['theme', 'remove', 'fixture-removed'];
    },
    'theme validate': () => ['theme', 'validate', themeFixture],
    'theme show': () => ['theme', 'show'],
    'theme preview': () => ['theme', 'preview', 'pip'],
    'theme sheet': () => ['theme', 'sheet', '--member', 'pip'],
    'scheme set': () => ['scheme', 'set', 'dark'],
    'install pets': () => ['install', 'pets', '--out', scratch()],
    'install opencode': () => ['install', 'opencode', '--config-dir', scratch()],
    reap: () => ['reap'],
    'niri focus': () => ['niri', 'focus', '21'],
  };
  // `niri focus` succeeds against a fake Niri socket in its own process (this test's
  // spawnSync blocks the event loop an in-process server would need).
  const niriDir = scratch();
  const socketPath = path.join(niriDir, 'niri.sock');
  const server = spawn(process.execPath, [path.join(ROOT, 'tests', 'fixtures', 'fake-niri-socket.mjs'), socketPath, path.join(niriDir, 'log')],
    { env: { PATH: process.env.PATH }, stdio: 'ignore' });
  for (let i = 0; i < 500 && !fs.existsSync(socketPath); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);

  const uncovered = [];
  for (const cmd of COMMANDS) {
    if (cmd.protocol || isFamily(cmd)) continue;
    const key = cmd.path.join(' ');
    const build = invocations[key];
    if (!build) { uncovered.push(key); continue; }
    const r = run(['--json', ...build()], { NIRI_SOCKET: socketPath });
    assert.equal(r.status, 0, `${key}: ${r.stderr}`);
    // A command that never has a result prints nothing, --json or not.
    if (cmd.output === 'none') assert.equal(r.stdout, '', `${key} printed output`);
    else assert.doesNotThrow(() => JSON.parse(r.stdout), `${key} did not print exactly one JSON value: ${JSON.stringify(r.stdout)}`);
  }
  server.kill('SIGTERM');
  // Every non-family, non-protocol row must be named above -- silently sampling a
  // subset would let a future command ship with no json branch unnoticed.
  assert.deepEqual(uncovered, []);
});

// setup claude-code|relay are protocol rows: the harness settings document is the
// whole point, so stdout is that JSON file whichever output mode is asked for.
test('setup prints the settings document in every mode', () => {
  for (const agent of ['claude-code', 'relay']) {
    const docs = [[], ['--json'], ['--pretty']].map((flags) => {
      const r = run([...flags, 'setup', agent]);
      assert.equal(r.status, 0, `${agent} ${flags}: ${r.stderr}`);
      return JSON.parse(r.stdout);
    });
    assert.deepEqual(docs[1], docs[0]);
    assert.deepEqual(docs[2], docs[0]);
  }
});

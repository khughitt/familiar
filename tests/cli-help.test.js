import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderHelp } from '../bin/familiar.js';
import { GRAPHICS_MARKERS, MULTIPLEXER_MARKERS } from '../src/render/term/capability.js';
import { decodeRgba, encodeRgba } from 'familiar-theme';
import { writeTheme } from './helpers/themes.js';
import { git, initRepo } from './fixtures/git-worktree.mjs';
import { scanCurrentSurfaces } from './helpers/current-docs.js';
import { spawnAll } from './helpers/spawn-all.js';

const bin = fileURLToPath(new URL('../bin/familiar', import.meta.url));
const ttyBin = fileURLToPath(new URL('fixtures/tty-familiar.mjs', import.meta.url));
const themeFixture = fileURLToPath(new URL('../tests/fixtures/theme-pack', import.meta.url));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'familiar-cli-help-'));
  const config = join(root, 'config');
  const state = join(root, 'state');
  const xdg = join(root, 'xdg');
  mkdirSync(config);
  mkdirSync(state);
  mkdirSync(xdg);
  writeFileSync(join(config, 'config.yaml'), 'motion: sideways\n');
  writeFileSync(join(config, 'scheme.json'), '{not json');
  writeFileSync(join(state, 'sentinel'), 'unchanged');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    config,
    state,
    xdg,
    env: {
      PATH: process.env.PATH, HOME: root,
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      FAMILIAR_CONFIG_DIR: config,
      FAMILIAR_STATE_DIR: state,
      XDG_CONFIG_HOME: xdg,
    },
  };
}

// Clear every capability marker when a test asks for a specific terminal shape.
const noGraphics = (base) => {
  const e = { ...base };
  for (const { name } of GRAPHICS_MARKERS) delete e[name];
  for (const name of MULTIPLEXER_MARKERS) delete e[name];
  e.TERM = 'xterm-256color';
  return e;
};
const kittyGraphics = (base) => ({ ...noGraphics(base), TERM: 'xterm-kitty' });

// NO_COLOR on top of an inherited FORCE_COLOR is a contradiction node itself reports:
// since 26 it warns on stderr that NO_COLOR is ignored, and a test that asserts an
// empty stderr fails in any shell exporting FORCE_COLOR. Drop the override first.
const noColor = (base) => {
  const e = { ...base, NO_COLOR: '1' };
  delete e.FORCE_COLOR;
  return e;
};

const run = (args, env) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env });
const runTty = (args, options) => spawnSync(process.execPath, [ttyBin, ...args], options);

function gitRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'familiar-whoami-'));
  const dir = join(root, 'widget');
  mkdirSync(dir);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initRepo(dir);
  git(dir, ['remote', 'add', 'origin', 'https://github.com/acme/widget.git']);
  return dir;
}

test('root and bare families print offline help with status zero', (t) => {
  const f = fixture(t);
  for (const args of [[], ['-h'], ['--help'], ['theme'], ['install'], ['scheme'], ['setup']]) {
    const result = run(args, f.env);
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /Usage:/);
  }

  const root = run([], f.env).stdout;
  for (const heading of ['Explore', 'Set up', 'Runtime']) {
    assert.equal(root.match(new RegExp(`^${heading}$`, 'gm'))?.length, 1);
  }
  for (const command of [
    'whoami [PATH]', 'projects [DIR...]', 'theme list', 'theme add SOURCE', 'theme remove ID', 'theme validate DIR', 'theme show [ID]', 'theme preview MEMBER', 'theme sheet',
    'scheme set dark|light', 'install pets', 'install opencode', 'setup claude-code', 'setup relay', 'observe', 'statusline', 'reap',
  ]) {
    assert.equal(root.split('\n').filter((line) => line.startsWith(`  ${command} `)).length, 1, command);
  }
  assert.deepEqual(readdirSync(f.state).sort(), ['sentinel']);
  assert.deepEqual(readdirSync(f.xdg).sort(), []);
});

const leaves = [
  ['whoami'], ['projects'], ['theme', 'list'], ['theme', 'add'], ['theme', 'remove'], ['theme', 'show'], ['theme', 'preview'],
  ['theme', 'sheet'], ['theme', 'validate'], ['scheme', 'set'], ['install', 'pets'],
  ['install', 'opencode'], ['setup', 'claude-code'], ['setup', 'relay'], ['observe'], ['statusline'], ['reap'],
];

test('every leaf owns -h and --help before config or work', async (t) => {
  const f = fixture(t);
  const runs = leaves.flatMap((leaf) => ['-h', '--help'].map((flag) => ({ leaf, flag })));
  const results = await spawnAll(runs.map(({ leaf, flag }) => ({ command: process.execPath, args: [bin, ...leaf, flag], env: f.env })));
  for (const [i, { leaf, flag }] of runs.entries()) {
    const result = results[i];
    assert.equal(result.status, 0, `${leaf.join(' ')} ${flag}: ${result.stderr}`);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, leaf.join(' ') === 'theme add' ? /^Usage$/m : /Usage:/);
  }
  assert.deepEqual(readdirSync(f.state).sort(), ['sentinel']);
  assert.deepEqual(readdirSync(f.xdg).sort(), []);
});

test('help color changes headings only and honours NO_COLOR', (t) => {
  const plain = renderHelp('root');
  const colored = renderHelp('root', { color: true });
  assert.match(colored, /\x1b\[/);
  assert.equal(colored.replace(/\x1b\[[0-9;]*m/g, ''), plain);

  const f = fixture(t);
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...f.env };
  delete env.NO_COLOR;
  // --color's own default is 'never' (the shared vocabulary's default for every
  // typed CLI); FAMILIAR_COLOR=auto opts back into the TTY/NO_COLOR sensing this
  // test is about.
  const interactive = spawnSync(process.execPath, [ttyBin, '--help'], {
    encoding: 'utf8', env: { ...env, FAMILIAR_COLOR: 'auto' },
  });
  assert.equal(interactive.status, 0, interactive.stderr);
  assert.match(interactive.stdout, /familiar — your coding agent gets a face/);
  assert.match(interactive.stdout, /\x1b\[/);

  const uncolored = spawnSync(process.execPath, [ttyBin, '--help'], {
    encoding: 'utf8', env: { ...noColor(env), FAMILIAR_COLOR: 'auto' },
  });
  assert.equal(uncolored.status, 0, uncolored.stderr);
  assert.match(uncolored.stdout, /familiar — your coding agent gets a face/);
  assert.doesNotMatch(uncolored.stdout, /\x1b\[/);
});

test('help honors explicit and configured color independently on pipes and terminals', (t) => {
  const { env } = fixture(t);
  /** @type {[string[], NodeJS.ProcessEnv, [boolean, boolean]][]} */
  const cases = [
    [[], {}, [false, false]],
    [[], { FAMILIAR_COLOR: 'always', NO_COLOR: '' }, [true, true]],
    [[], { FAMILIAR_COLOR: 'always', NO_COLOR: '0' }, [false, false]],
    [[], { FAMILIAR_COLOR: 'auto' }, [false, true]],
    [['--color=always'], { FAMILIAR_COLOR: 'never', NO_COLOR: '0' }, [true, true]],
    [['--color', 'never'], { FAMILIAR_COLOR: 'always' }, [false, false]],
    [['--color', 'auto'], { FAMILIAR_COLOR: 'always' }, [false, true]],
    [['--color=auto'], { FAMILIAR_COLOR: 'never', NO_COLOR: '' }, [false, true]],
    [['--color', 'auto'], { FAMILIAR_COLOR: 'always', NO_COLOR: '0' }, [false, false]],
    [['--color=auto'], { FAMILIAR_COLOR: 'always', NO_COLOR: '1' }, [false, false]],
  ];
  for (const [flags, settings, expected] of cases) {
    const argv = [...flags, '--help'];
    const effectiveEnv = { ...env, ...settings };
    const results = [run(argv, effectiveEnv), runTty(argv, { encoding: 'utf8', env: effectiveEnv })];
    for (const result of results) assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(results.map((result) => /\x1b\[/.test(result.stdout)), expected, JSON.stringify({ flags, settings }));
  }
});

test('misplaced help flags reach strict parsing and point to the leaf', (t) => {
  const f = fixture(t);
  const result = run(['theme', 'preview', '--state', '--help'], f.env);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /--state requires a value/i);
  assert.match(result.stderr, /familiar theme preview --help/);
  assert.deepEqual(readdirSync(f.state).sort(), ['sentinel']);
});

test('empty and flag-shaped inline option values fail before work', (t) => {
  const f = fixture(t);
  for (const [args, status, option, help] of /** @type {[string[], number, string, string][]} */ ([
    [['theme', 'preview', 'ginger', '--state=--help'], 2, '--state', 'theme preview'],
    [['install', 'pets', '--out='], 2, '--out', 'install pets'],
    [['statusline', '--with='], 0, '--with', 'statusline'],
  ])) {
    const result = run(args, f.env);
    assert.equal(result.status, status, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(`${option} requires a value`));
    assert.match(result.stderr, new RegExp(`familiar ${help} --help`));
  }
  assert.deepEqual(readdirSync(f.state).sort(), ['sentinel']);
});

test('unknown commands point to the nearest help scope', (t) => {
  const f = fixture(t);
  for (const args of [['themes'], ['preview', 'ginger'], ['contact'], ['pets']]) {
    const root = run(args, f.env);
    assert.equal(root.status, 2, args.join(' '));
    assert.match(root.stderr, /unknown command/i);
    assert.match(root.stderr, new RegExp(args[0]));
    assert.match(root.stderr, /familiar --help/);
  }

  for (const [args, help] of [[['theme', 'cats'], 'theme'], [['setup', 'cursor'], 'setup']]) {
    const family = run(args, f.env);
    assert.equal(family.status, 2);
    assert.match(family.stderr, new RegExp(`unknown ${args[0]} command.*${args[1]}`, 'i'));
    assert.match(family.stderr, new RegExp(`familiar ${help} --help`));
  }
});

test('whoami reports the resolver and proves selected assets', (t) => {
  const f = fixture(t);
  const repo = gitRepo(t);
  // The engine ships no art, so whoami is exercised against the committed
  // fixture pack, installed as a user theme (the same shadow mechanism a
  // real cats install uses).
  mkdirSync(join(f.config, 'themes'));
  writeTheme(join(f.config, 'themes'), 'fixture');
  writeFileSync(join(f.config, 'config.yaml'), 'theme: fixture\nmotion: full\n');
  writeFileSync(join(f.config, 'scheme.json'), JSON.stringify({ mode: 'dark', satScale: 1 }));

  const result = run(['whoami', repo], f.env);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^widget$/m);
  assert.match(result.stdout, /^  family\s+— · theme fixture \(default\)$/m);
  assert.match(result.stdout, /^  role\s+— · member .+ \(auto\)$/m);
  assert.match(result.stdout, /^  slot\s+\d+ · hue \d+°$/m);
  assert.match(result.stdout, /^  member\s+.+ \([a-z0-9-]+\)$/m);

  const member = result.stdout.match(/^  member\s+.+ \(([a-z0-9-]+)\)$/m)?.[1];
  assert.ok(member, result.stdout);
  const broken = join(f.config, 'themes', 'broken');
  writeTheme(join(f.config, 'themes'), 'broken');
  writeFileSync(join(f.config, 'config.yaml'), 'theme: broken\nmotion: full\n');
  const missing = join(broken, 'sprites', member, 'idle.png');
  unlinkSync(missing);

  const failed = run(['whoami', repo], f.env);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, new RegExp(member));
  assert.match(failed.stderr, /idle/);
  assert.match(failed.stderr, new RegExp(missing.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

function fixtureTheme(f) {
  mkdirSync(join(f.config, 'themes'));
  writeTheme(join(f.config, 'themes'), 'fixture');
  writeFileSync(join(f.config, 'config.yaml'), 'theme: fixture\nmotion: full\n');
  writeFileSync(join(f.config, 'scheme.json'), JSON.stringify({ mode: 'dark', satScale: 1 }));
}

test('projects prints one cell per directory and says who decided the slot', (t) => {
  const f = fixture(t);
  fixtureTheme(f);
  const pinned = gitRepo(t);                       // a path pin below claims slot 7
  const hashed = join(f.root, 'loose');            // no repo, no pin: the cwd is the key
  mkdirSync(hashed);
  writeFileSync(join(f.config, 'identities.yaml'), `identities:\n  - path: ${pinned}\n    slot: 7\n`);

  const result = run(['projects', hashed, pinned], f.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^  fixture — /m);
  // Sorted by label, one column off a TTY, blank line between cells.
  const cells = result.stdout.trim().split('\n\n').slice(1);
  assert.equal(cells.length, 2);
  assert.match(cells[0], /^  #[0-9a-f]{6}  loose\n      .+ · auto · auto$/);
  assert.match(cells[1], /^  #[0-9a-f]{6}  widget\n      .+ · auto · pin$/);

  // With no DIR the pin catalog's paths are the list.
  const pinsOnly = run(['projects'], f.env);
  assert.equal(pinsOnly.status, 0, pinsOnly.stderr);
  assert.match(pinsOnly.stdout, /widget/);
  assert.doesNotMatch(pinsOnly.stdout, /loose/);

  // A directory that is not there is an error, not a missing cell.
  const missing = run(['projects', join(f.root, 'nowhere')], f.env);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /nowhere/);

  // A file is skipped: `familiar projects ~/src/*` is the documented call, and a
  // glob matches whatever else lives beside the checkouts.
  writeFileSync(join(f.root, 'notes.md'), '');
  const globbed = run(['projects', hashed, join(f.root, 'notes.md')], f.env);
  assert.equal(globbed.status, 0, globbed.stderr);
  assert.equal(globbed.stderr, '');
  assert.match(globbed.stdout, /loose/);
  assert.doesNotMatch(globbed.stdout, /notes/);
});

test('whoami text names the project colour and its tasks project', (t) => {
  const f = fixture(t);
  fixtureTheme(f);
  f.env.FAKE_TASKS_OUTPUT = JSON.stringify({ results: [
    { input: 'x', kind: 'path', status: 'resolved', prefix: 'api', root: '/reg/api', color: '#317d01' },
  ], warnings: [] });
  const r = run(['whoami', gitRepo(t)], f.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^  slot\s+3 · hue 95°\n  colour\s+#317d01 · api$/m);
});

test('projects shows the project colour and its source', (t) => {
  const f = fixture(t);
  fixtureTheme(f);
  f.env.FAKE_TASKS_OUTPUT = JSON.stringify({ results: [
    { input: 'x', kind: 'path', status: 'resolved', prefix: 'api', root: '/reg/api', color: '#317d01' },
  ], warnings: [] });
  const r = run(['--color', 'never', 'projects', gitRepo(t)], f.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^  #317d01  widget\n      .+ · auto · colour$/m);
});

test('projects applies the same color precedence as help and preserves JSON bytes', (t) => {
  const f = fixture(t);
  fixtureTheme(f);
  const dir = join(f.root, 'example');
  mkdirSync(dir);
  const settings = { ...noGraphics(f.env), FAMILIAR_COLOR: 'always', NO_COLOR: '0' };
  const command = ['projects', dir];

  for (const flags of [[], ['--color', 'auto'], ['--color=always']]) {
    const expected = flags.includes('--color=always');
    const argv = [...command, ...flags];
    for (const result of [run(argv, settings), runTty(argv, { encoding: 'utf8', env: settings })]) {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(/\x1b\[38;2;/.test(result.stdout), expected, JSON.stringify(flags));
    }
  }

  const json = run(['--json', ...command], settings);
  const forced = run(['--json', '--color=always', ...command], settings);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(forced.stdout, json.stdout);
  assert.equal(forced.stderr, json.stderr);
});

test('projects fills the terminal width with columns', (t) => {
  const f = fixture(t);
  fixtureTheme(f);
  const dirs = ['aa', 'bb', 'cc'].map((name) => {
    const dir = join(f.root, name);
    mkdirSync(dir);
    return dir;
  });
  const text = noGraphics(noColor(f.env));
  const wide = runTty(['projects', ...dirs], { encoding: 'utf8', env: { ...text, TTY_COLUMNS: '200' } });
  assert.equal(wide.status, 0, wide.stderr);
  const [, names] = wide.stdout.split('\n\n');
  assert.match(names.split('\n')[0], /aa.*bb.*cc/);

  const narrow = runTty(['projects', ...dirs], { encoding: 'utf8', env: { ...text, TTY_COLUMNS: '20' } });
  assert.equal(narrow.status, 0, narrow.stderr);
  assert.equal(narrow.stdout.trim().split('\n\n').length, 4);
});

test('projects draws each sprite above its caption on a graphics terminal', (t) => {
  const f = fixture(t);
  fixtureTheme(f);
  const dirs = ['aa', 'bb', 'cc'].map((name) => {
    const dir = join(f.root, name);
    mkdirSync(dir);
    return dir;
  });
  const kitty = kittyGraphics({ ...noColor(f.env), TTY_COLUMNS: '200' });
  const result = runTty(['projects', ...dirs], { encoding: 'utf8', env: kitty });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');

  // One placement per cell, each in its own column box, the same rows as the theme.
  const controls = [...result.stdout.matchAll(/\x1b_G([^;]*);/g)].map((m) => m[1]);
  const first = controls.filter((c) => c.startsWith('a=T'));
  assert.equal(first.length, 3);
  for (const control of first) assert.match(control, /^a=T,f=100,q=2,c=\d+,r=\d+,C=1,m=[01]$/);
  const rows = Number(first[0].match(/r=(\d+)/)[1]);
  // The captions are the text grid, unchanged, under a box exactly `rows` tall.
  const text = result.stdout.replace(/\x1b_G[^\x1b]*\x1b\\/g, '').replace(/\x1b\[\d+C/g, '');
  const lines = text.split('\n');
  const caption = lines.findIndex((line) => /aa.*bb.*cc/.test(line));
  assert.ok(caption > rows, text);
  assert.equal(lines.slice(caption - rows, caption).join('').trim(), '', 'the sprite box is blank lines, rows of them');
  // ...and exactly rows: above the box is the header's trailing blank, then the header.
  assert.equal(lines[caption - rows - 1], '');
  assert.match(lines[caption - rows - 2], /^  fixture — /);

  // --rows is a view control, as it is for theme show.
  const short = runTty(['projects', '--rows', '2', ...dirs], { encoding: 'utf8', env: kitty });
  assert.equal(short.status, 0, short.stderr);
  assert.match(short.stdout, /r=2,/);
  const bad = runTty(['projects', '--rows', '0', ...dirs], { encoding: 'utf8', env: kitty });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--rows/);

  // --state picks the pose, validated against the theme contract's list.
  const working = runTty(['projects', '--state', 'working', ...dirs], { encoding: 'utf8', env: kitty });
  assert.equal(working.status, 0, working.stderr);
  // The fixture ships one PNG for every pose, so the wire cannot tell them apart
  // until one pose is made different: then the bytes on the wire must be that
  // file's, and idle's must still be idle's.
  const spriteDirs = readdirSync(join(f.config, 'themes', 'fixture', 'sprites'))
    .map((dir) => join(f.config, 'themes', 'fixture', 'sprites', dir));
  for (const dir of spriteDirs) {
    const frame = decodeRgba(readFileSync(join(dir, 'idle.png')));
    frame.buf[3] = frame.buf[3] === 0 ? 255 : 0;   // one pixel's alpha, flipped
    writeFileSync(join(dir, 'working.png'), encodeRgba(frame));
  }
  const payloadOf = (out) => [...out.matchAll(/\x1b_G[^;]*;([^\x1b]*)\x1b\\/g)].map((m) => m[1]).join('');
  const drawn = runTty(['projects', '--state', 'working', dirs[0]], { encoding: 'utf8', env: kitty });
  assert.equal(drawn.status, 0, drawn.stderr);
  assert.equal(payloadOf(drawn.stdout), readFileSync(join(spriteDirs[0], 'working.png')).toString('base64'));
  const idle = runTty(['projects', dirs[0]], { encoding: 'utf8', env: kitty });
  assert.equal(payloadOf(idle.stdout), readFileSync(join(spriteDirs[0], 'idle.png')).toString('base64'));
  const unknown = runTty(['projects', '--state', 'napping', ...dirs], { encoding: 'utf8', env: kitty });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown state "napping" — one of: idle, working/);

  // No graphics: the text grid and one line saying so.
  const plain = runTty(['projects', ...dirs], { encoding: 'utf8', env: noGraphics(kitty) });
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stdout, /\x1b_G/);
  assert.match(plain.stderr, /no graphics capability/);
});

test('current user and agent surfaces contain no retired CLI invocations', () => {
  assert.deepEqual(scanCurrentSurfaces(repoRoot, git(repoRoot, ['ls-files', '-z']).split('\0').filter(Boolean)), []);
});

test('root help names the attention controls and each has its own help', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'familiar-attention-help-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: root, FAMILIAR_CONFIG_DIR: join(root, 'config'), FAMILIAR_STATE_DIR: join(root, 'state') };
  const help = run(['--help'], env);
  assert.equal(help.status, 0, help.stderr);
  for (const line of [/niri focus ID +Focus a Niri workspace by its stable ID/, /attention status +Print the desktop attention view/, /attention dismiss ID\.\.\. +Dismiss attention/, /attention popup +Serve one familiar popup control request/]) {
    assert.match(help.stdout, line);
  }
  for (const leaf of ['status', 'dismiss', 'popup']) {
    const result = run(['attention', leaf, '--help'], env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`familiar attention ${leaf}`));
  }
  assert.equal(existsSync(join(root, 'state')), false);
});

function documentationFixture(t, references = []) {
  const root = mkdtempSync(join(tmpdir(), 'familiar-doc-scan-'));
  initRepo(root);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['src', 'bin', 'tests', 'docs']) mkdirSync(join(root, dir));
  for (const file of ['README.md', 'AGENTS.md', 'docs/install.md', 'docs/surfaces.md']) {
    writeFileSync(join(root, file), '# Current\n');
  }
  writeFileSync(join(root, 'identity.toml'), `[documents]\nstandard = 1\nreferences = ${JSON.stringify(references)}\n`);
  return {
    root,
    scan() {
      git(root, ['add', '.']);
      return scanCurrentSurfaces(root, git(root, ['ls-files', '-z']).split('\0').filter(Boolean));
    },
  };
}

const retiredExample = ['familiar', 'themes'].join(' ');

test('retired scan covers a new top-level reference', (t) => {
  const f = documentationFixture(t);
  writeFileSync(join(f.root, 'docs/configuration.md'), retiredExample + '\n');
  assert.deepEqual(f.scan(), [`docs/configuration.md:1: ${retiredExample}`]);
});

test('retired scan covers a declared nested reference', (t) => {
  const f = documentationFixture(t, ['docs/runbooks/desktop-attention.md']);
  mkdirSync(join(f.root, 'docs/runbooks'));
  writeFileSync(join(f.root, 'docs/runbooks/desktop-attention.md'), retiredExample + '\n');
  assert.deepEqual(f.scan(), [`docs/runbooks/desktop-attention.md:1: ${retiredExample}`]);
});

test('retired scan rejects a missing declared reference', (t) => {
  const f = documentationFixture(t, ['docs/runbooks/missing.md']);
  assert.deepEqual(f.scan(), ['docs/runbooks/missing.md: declared reference is missing or untracked']);
});

test('retired scan accepts clean declared references', (t) => {
  const f = documentationFixture(t, ['docs/runbooks/desktop-attention.md']);
  mkdirSync(join(f.root, 'docs/runbooks'));
  writeFileSync(join(f.root, 'docs/runbooks/desktop-attention.md'), 'familiar theme list\n');
  writeFileSync(join(f.root, 'docs/configuration.md'), 'familiar whoami\n');
  assert.deepEqual(f.scan(), []);
});

test('retired scan retains engine roots and split-away handling', (t) => {
  const f = documentationFixture(t);
  writeFileSync(join(f.root, 'src/entry.js'), retiredExample + '\n');
  assert.deepEqual(f.scan(), [`src/entry.js:1: ${retiredExample}`]);
});

test('retired scan rejects an escaping declared reference', (t) => {
  const f = documentationFixture(t, ['../escape.md']);
  assert.throws(() => f.scan(), /invalid declared reference/);
});

test('retired scan keeps historical and undeclared nested docs out of the reference set', (t) => {
  const f = documentationFixture(t);
  mkdirSync(join(f.root, 'docs/notes'));
  writeFileSync(join(f.root, 'docs/2026-01-01-old.md'), retiredExample + '\n');
  writeFileSync(join(f.root, 'docs/notes/current.md'), retiredExample + '\n');
  assert.deepEqual(f.scan(), []);
});

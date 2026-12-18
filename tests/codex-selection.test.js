// What `familiar whoami` reports about a repository's Codex pet: every state convergence can
// leave a repository in, read without writing anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { codexSelection } from '../src/install/codex-selection.js';
import { convergeCodexProject } from '../src/install/codex-converge.js';
import { codexHomePath, configText } from '../src/install/codex.js';
import { stampFor, STAMP_FILE } from '../src/install/pet-stamp.js';
import { SPRITESHEET_PATH, FRAME, petId } from '../src/render/codex/pets.js';
import { git, initRepo } from './fixtures/git-worktree.mjs';

const THEME = 'roles-fixture';
const HEADER = '# Managed by Familiar. Run `familiar install pets --sync-projects` to update.\n';

function temp(t, name) {
  const dir = mkdtempSync(join(tmpdir(), `familiar-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A Codex home whose pets are compiled as `install pets` leaves them: sheet, manifest, then a
// stamp naming the pair.
function petsWith(t, ...members) {
  const dir = temp(t, 'codex-home');
  for (const memberId of members) {
    const petDir = join(dir, 'pets', petId(THEME, memberId));
    mkdirSync(join(petDir, 'assets'), { recursive: true });
    writeFileSync(join(petDir, SPRITESHEET_PATH), 'png');
    writeFileSync(join(petDir, 'pet.json'), '{}');
    writeFileSync(join(petDir, STAMP_FILE), JSON.stringify(stampFor({
      themeId: THEME, memberId, frame: FRAME, motionPolicy: 'full', anchor: 'floor', sheet: Uint8Array.from([1]),
    })));
  }
  return dir;
}

const repo = (t) => initRepo(temp(t, 'selection'));

function withConfig(root, text) {
  mkdirSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex', 'config.toml'), text);
}

// Reading must leave the repository exactly as it was: no config, no exclude entry.
function snapshot(root) {
  const codex = join(root, '.codex');
  const files = (() => { try { return readdirSync(codex); } catch { return null; } })();
  return { files, exclude: readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8') };
}

const select = (root, codexHome, memberId = 'beta') =>
  codexSelection({ repoRoot: root, themeId: THEME, memberId, codexHome });

test('a config naming this pair is selected', (t) => {
  const root = repo(t);
  withConfig(root, configText({ themeId: THEME, memberId: 'beta' }));
  const before = snapshot(root);
  assert.deepEqual(select(root, petsWith(t, 'beta')), {
    state: 'selected', path: join(root, '.codex', 'config.toml'),
    pet: 'custom:familiar-roles-fixture--beta', current: 'custom:familiar-roles-fixture--beta', reason: null,
  });
  assert.deepEqual(snapshot(root), before);
});

test('a managed config naming another pet is stale, single-theme or per-theme', (t) => {
  const pets = petsWith(t, 'beta');
  for (const current of ['custom:familiar-persian', 'custom:familiar-roles-fixture--alpha']) {
    const root = repo(t);
    withConfig(root, `${HEADER}[tui]\npet = "${current}"\n`);
    const before = snapshot(root);
    const result = select(root, pets);
    assert.equal(result.state, 'stale', current);
    assert.equal(result.current, current);
    assert.equal(result.pet, 'custom:familiar-roles-fixture--beta');
    assert.equal(result.reason,
      'stale: run `familiar install pets --sync-projects` here, or the next Codex session rewrites it');
    assert.deepEqual(snapshot(root), before, 'nothing is rewritten by a read');
  }
});

test('a repository with no config has no selection', (t) => {
  const root = repo(t);
  const before = snapshot(root);
  const result = select(root, petsWith(t, 'beta'));
  assert.equal(result.state, 'absent');
  assert.equal(result.current, null);
  assert.equal(result.reason, 'no selection: run `familiar install pets --sync-projects` here');
  assert.deepEqual(snapshot(root), before);
});

test('an unmanaged config is refused with convergence\'s own words', (t) => {
  const root = repo(t);
  const target = join(root, '.codex', 'config.toml');
  withConfig(root, `${HEADER}[tui]\npet = "custom:familiar-persian"\nmodel = "o3"\n`);
  const result = select(root, petsWith(t, 'beta'));
  assert.equal(result.state, 'unmanaged');
  assert.equal(result.current, null);
  assert.equal(result.reason, `refusing unmanaged project config ${target}`);
});

test('a symlinked config is unmanaged too, and its target is never read', (t) => {
  const root = repo(t);
  const elsewhere = join(temp(t, 'elsewhere'), 'config.toml');
  writeFileSync(elsewhere, configText({ themeId: THEME, memberId: 'beta' }));
  mkdirSync(join(root, '.codex'));
  symlinkSync(elsewhere, join(root, '.codex', 'config.toml'));
  const result = select(root, petsWith(t, 'beta'));
  assert.equal(result.state, 'unmanaged');
  assert.equal(result.reason, `refusing symlinked project config ${join(root, '.codex', 'config.toml')}`);
});

test('a config Git tracks is the user\'s to set', (t) => {
  const root = repo(t);
  const target = join(root, '.codex', 'config.toml');
  withConfig(root, configText({ themeId: THEME, memberId: 'alpha' }));
  git(root, ['add', '-f', '.codex/config.toml']);
  const result = select(root, petsWith(t, 'beta'));
  assert.equal(result.state, 'tracked');
  assert.equal(result.reason, `project config is tracked by Git; set it yourself: ${target}`);
});

test('an uncompiled pet is reported first, whatever the config says', (t) => {
  const root = repo(t);
  withConfig(root, configText({ themeId: THEME, memberId: 'beta' }));
  const result = select(root, petsWith(t, 'alpha'));
  assert.equal(result.state, 'not-compiled');
  assert.equal(result.current, 'custom:familiar-roles-fixture--beta');
  assert.equal(result.reason, 'pet "familiar-roles-fixture--beta" is not installed — run `familiar install pets`');
});

// Convergence compares the text before it asks Git: a tracked config already naming this
// pet is unchanged to it, so it is selected here too, and a tracked symlink is a symlink.
test('a tracked config naming this pet is selected, and a tracked symlink is refused as one', (t) => {
  const root = repo(t);
  withConfig(root, configText({ themeId: THEME, memberId: 'beta' }));
  git(root, ['add', '-f', '.codex/config.toml']);
  assert.equal(select(root, petsWith(t, 'beta')).state, 'selected');

  const linked = repo(t);
  const elsewhere = join(temp(t, 'elsewhere'), 'config.toml');
  writeFileSync(elsewhere, 'hand written\n');
  mkdirSync(join(linked, '.codex'));
  symlinkSync(elsewhere, join(linked, '.codex', 'config.toml'));
  git(linked, ['add', '-f', '.codex/config.toml']);
  const result = select(linked, petsWith(t, 'beta'));
  assert.deepEqual([result.state, result.reason],
    ['unmanaged', `refusing symlinked project config ${join(linked, '.codex', 'config.toml')}`]);
});

// A repository rooted at the Codex home's parent has the user-wide config at its project
// path. The planner never writes it, so there is nothing to sync and nothing refused.
test('a repository whose project config is the user-wide one says so', (t) => {
  const root = repo(t);
  const home = join(root, '.codex');
  mkdirSync(home);
  const pets = petsWith(t, 'beta');
  renameSync(join(pets, 'pets'), join(home, 'pets'));
  const result = select(root, home);
  assert.deepEqual([result.state, result.reason], ['user-wide', 'its Codex config is the user-wide one']);
});

// What convergence says about the same file, so the two are compared rather than restated.
const converge = (root, codexHome) => convergeCodexProject({
  repoRoot: root, themeId: THEME, member: 'beta', catalog: { identities: [] }, themes: null,
  petsDir: join(codexHome, 'pets'),
});

// A repository whose `.codex` is the Codex home itself, with this pet compiled in it.
function homeRooted(t) {
  const root = repo(t);
  const home = join(root, '.codex');
  mkdirSync(home);
  renameSync(join(petsWith(t, 'beta'), 'pets'), join(home, 'pets'));
  return { root, home };
}

// The user-wide skip is the planner's, which convergence reaches after the refusals and the
// exact-selection check.
test('a symlinked or already correct user-wide config reads as convergence reads it', async (t) => {
  const linked = homeRooted(t);
  const elsewhere = join(temp(t, 'elsewhere'), 'config.toml');
  writeFileSync(elsewhere, 'model = "o3"\n');
  symlinkSync(elsewhere, join(linked.home, 'config.toml'));
  const refused = select(linked.root, linked.home);
  assert.deepEqual([refused.state, refused.reason],
    ['unmanaged', `refusing symlinked project config ${join(linked.home, 'config.toml')}`]);
  const convergence = await converge(linked.root, linked.home);
  assert.deepEqual([convergence.outcome, convergence.reason], ['error', refused.reason]);

  const exact = homeRooted(t);
  withConfig(exact.root, configText({ themeId: THEME, memberId: 'beta' }));
  assert.equal(select(exact.root, exact.home).state, 'selected');
  assert.equal((await converge(exact.root, exact.home)).outcome, 'unchanged');
});

// The planner refuses to migrate a `.codex` marker Git tracks, so the advice to sync would fail.
test('a tracked empty .codex marker is refused in convergence\'s words, not absent', async (t) => {
  const root = repo(t);
  writeFileSync(join(root, '.codex'), '');
  git(root, ['add', '-f', '.codex']);
  const pets = petsWith(t, 'beta');
  const result = select(root, pets);
  assert.deepEqual([result.state, result.reason],
    ['tracked', `Codex config path is not a directory: ${join(root, '.codex')}`]);
  const convergence = await converge(root, pets);
  assert.deepEqual([convergence.outcome, convergence.reason], ['error', result.reason]);
});

// Git tracks the config, whose directory the working tree has since replaced with the marker:
// the planner asks about the config first.
test('a tracked config behind an empty .codex marker is named as convergence names it', async (t) => {
  const root = repo(t);
  withConfig(root, configText({ themeId: THEME, memberId: 'alpha' }));
  git(root, ['add', '-f', '.codex/config.toml']);
  rmSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex'), '');
  const pets = petsWith(t, 'beta');
  const result = select(root, pets);
  assert.deepEqual([result.state, result.reason],
    ['tracked', `project config is tracked by Git; set it yourself: ${join(root, '.codex', 'config.toml')}`]);
  const convergence = await converge(root, pets);
  assert.equal(convergence.outcome, 'actionable');
  assert.ok(convergence.reason.startsWith(result.reason), convergence.reason);
});

// An unreadable file is a fault of the machine, not a state of the selection: convergence
// returns it, since it runs inside a hook, and a foreground command throws it.
test('an unreadable config is an error outcome to convergence and a throw to whoami',
  { skip: process.getuid?.() === 0 && 'root reads any file' }, async (t) => {
    const root = repo(t);
    const target = join(root, '.codex', 'config.toml');
    withConfig(root, 'model = "o3"\n');
    chmodSync(target, 0);
    const pets = petsWith(t, 'beta');
    assert.throws(() => select(root, pets), { code: 'EACCES' });
    const convergence = await converge(root, pets);
    assert.equal(convergence.outcome, 'error');
    assert.ok(convergence.reason.startsWith(`${target}: EACCES`), convergence.reason);
  });

// The planner, whoami and the pets directory compare and join this path, so it is one value.
test('the Codex home is CODEX_HOME made absolute, or ~/.codex', () => {
  assert.equal(codexHomePath({ CODEX_HOME: 'relative/home' }), resolve('relative/home'));
  assert.equal(codexHomePath({ CODEX_HOME: '/srv/codex' }), '/srv/codex');
  assert.equal(codexHomePath({}), join(homedir(), '.codex'));
});

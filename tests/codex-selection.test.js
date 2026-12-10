// What `familiar whoami` reports about a repository's Codex pet: every state convergence can
// leave a repository in, read without writing anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexSelection } from '../src/install/codex-selection.js';
import { configText } from '../src/install/codex.js';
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

// A compiled pet as `install pets` leaves it: sheet, manifest, then a stamp naming the pair.
function petsWith(t, ...members) {
  const dir = temp(t, 'pets');
  for (const memberId of members) {
    const petDir = join(dir, petId(THEME, memberId));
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

const select = (root, petsDir, memberId = 'beta') =>
  codexSelection({ repoRoot: root, themeId: THEME, memberId, petsDir });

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

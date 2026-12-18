import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadThemePack } from 'familiar-theme';
import { convergeCodexProject } from '../src/install/codex-converge.js';
import { addWorktree, git, initRepo, seedRepo } from './fixtures/git-worktree.mjs';
import { stampFor, STAMP_FILE } from '../src/install/pet-stamp.js';
import { SPRITESHEET_PATH, FRAME, petId } from '../src/render/codex/pets.js';
import { preloadedThemes } from './helpers/themes.js';

const THEME = await loadThemePack(
  fileURLToPath(new URL('./fixtures/theme-roles', import.meta.url)));
const THEMES = preloadedThemes({ [THEME.id]: THEME });

function petsFor(t) {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-pets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [memberId, member] of THEME.members) {
    const petDir = join(dir, petId(THEME.id, memberId));
    mkdirSync(join(petDir, 'assets'), { recursive: true });
    writeFileSync(join(petDir, SPRITESHEET_PATH), 'png');
    writeFileSync(join(petDir, 'pet.json'), '{}');
    writeFileSync(join(petDir, STAMP_FILE), JSON.stringify(stampFor({
      themeId: THEME.id, memberId, frame: FRAME, motionPolicy: 'full',
      anchor: member.anchor ?? 'floor', sheet: Uint8Array.from([1]),
    })));
  }
  return dir;
}

// `git rev-parse --show-toplevel` reports the PHYSICAL path, so resolve the root
// the way the transaction would have.
function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-converge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = initRepo(dir);
  git(root, ['remote', 'add', 'origin', 'git@github.com:example/converge.git']);
  return root;
}

const run = (root, petsDir, member, catalog = { identities: [] }, themeId = THEME.id) =>
  convergeCodexProject({ repoRoot: root, themeId, member, catalog, themes: THEMES, petsDir });

const readConfig = (root) => readFileSync(join(root, '.codex', 'config.toml'), 'utf8');



test('a repository with no config gets one, and the exclude entry with it', async (t) => {
  const root = repo(t);
  const result = await run(root, petsFor(t), 'beta');
  assert.equal(result.outcome, 'converged');
  assert.match(readConfig(root), /pet = "custom:familiar-roles-fixture--beta"/);
  assert.match(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8'), /\.codex\/config\.toml/);
});

test('an already-correct config is unchanged, and spawns no git', async (t) => {
  const root = repo(t);
  const petsDir = petsFor(t);
  await run(root, petsDir, 'beta');
  const before = readConfig(root);

  // The no-op path must not reach the planner. Break `git` on PATH for the
  // duration: if convergence spawns one, this fails loudly.
  const bin = mkdtempSync(join(tmpdir(), 'familiar-nogit-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const priorPath = process.env.PATH;
  process.env.PATH = bin;
  t.after(() => { process.env.PATH = priorPath; });

  const again = await run(root, petsDir, 'beta');
  assert.equal(again.outcome, 'unchanged');
  assert.equal(again.changed, false);
  assert.equal(readConfig(root), before);
});

test('the member the caller supplied is the member written — not a re-resolved one', async (t) => {
  const root = repo(t);            // unpinned; the hook resolved beta first
  const petsDir = petsFor(t);
  await run(root, petsDir, 'beta');
  const second = await run(root, petsDir, 'alpha');
  assert.equal(second.outcome, 'converged');
  assert.equal(second.member, 'alpha');
  assert.match(readConfig(root), /pet = "custom:familiar-roles-fixture--alpha"/);
});

test('a matching config whose pet is missing reports, rather than saying unchanged', async (t) => {
  const root = repo(t);
  await run(root, petsFor(t), 'beta');
  const before = readConfig(root);

  const empty = mkdtempSync(join(tmpdir(), 'familiar-pets-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  const result = await run(root, empty, 'beta');

  assert.equal(result.outcome, 'actionable');
  assert.match(result.reason, /not installed/);
  assert.equal(readConfig(root), before, 'a correct file is still not rewritten');
});

test('an unmanaged config is left alone and reported as actionable', async (t) => {
  const root = repo(t);
  mkdirSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex', 'config.toml'), '[tui]\npet = "mine"\n');
  const result = await run(root, petsFor(t), 'beta');
  assert.equal(result.outcome, 'actionable');
  assert.match(result.reason, /unmanaged/);
  assert.equal(readConfig(root), '[tui]\npet = "mine"\n');
});

test('a member whose assets are missing is NOT selected — a broken selection is worse than a stale one', async (t) => {
  const root = repo(t);
  const empty = mkdtempSync(join(tmpdir(), 'familiar-pets-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  const result = await run(root, empty, 'beta');
  assert.equal(result.outcome, 'actionable');
  assert.match(result.reason, /not installed/);
  assert.match(result.reason, /familiar install pets/);
  assert.equal(existsSync(join(root, '.codex', 'config.toml')), false);
});

test('a FIFO at the config path is refused without opening it', async (t) => {
  const root = repo(t);
  mkdirSync(join(root, '.codex'), { recursive: true });
  if (spawnSync('mkfifo', [join(root, '.codex', 'config.toml')], {
    env: { PATH: process.env.PATH, HOME: root },
  }).status !== 0) return;

  // If this returns at all, the implementation did not read the FIFO.
  const result = await run(root, petsFor(t), 'beta');
  assert.equal(result.outcome, 'error');
  assert.match(result.reason, /not a regular file/);
});

test('the empty .codex marker is migrated, not reported as an error', async (t) => {
  const root = repo(t);
  writeFileSync(join(root, '.codex'), '');     // the zero-byte marker the planner migrates
  const result = await run(root, petsFor(t), 'beta');
  assert.equal(result.outcome, 'converged');
  assert.match(readConfig(root), /pet = "custom:familiar-roles-fixture--beta"/);
});

test('a session with no repository root is a quiet no-op', async (t) => {
  const result = await run(null, petsFor(t), 'beta');
  assert.equal(result.outcome, 'quiet');
  assert.equal(result.changed, false);
});



// The hook hands convergence the member it already resolved for this worktree. Convergence
// writes that member into the worktree's own config; it does not re-resolve, even when the
// catalog holds an inherited pin that would choose differently.
test('worktree convergence writes the supplied member into that worktree only', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'familiar-converge-tree-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = seedRepo(join(dir, 'api'));
  const tree = addWorktree(main, join(dir, 'fix-api'));
  const catalog = { identities: [{ path: main, slot: 0 }] };
  const result = await run(tree, petsFor(t), 'beta', catalog);
  assert.equal(result.outcome, 'converged');
  assert.match(readConfig(tree), /custom:familiar-roles-fixture--beta/);
  assert.equal(existsSync(join(main, '.codex', 'config.toml')), false);
});

// A pre-upgrade managed file names `custom:familiar-<member>`. Familiar wrote it, byte for
// byte, so convergence rewrites it to the session's (theme, member) like any managed file.
test('a v1 managed config is rewritten to the session\'s pair', async (t) => {
  const root = repo(t);
  const v1 = '# Managed by Familiar. Run `familiar install pets --sync-projects` to update.\n'
    + '[tui]\npet = "custom:familiar-alpha"\n';
  mkdirSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex', 'config.toml'), v1);
  const result = await run(root, petsFor(t), 'beta');
  assert.equal(result.outcome, 'converged');
  assert.match(readConfig(root), /^# Managed by Familiar\..*\n\[tui\]\npet = "custom:familiar-roles-fixture--beta"\n$/);
  assert.match(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8'), /\.codex\/config\.toml/);
});

// One line more than Familiar ever wrote makes it the user's file: still refused, untouched.
test('a v1 config the user extended is refused as unmanaged and left unchanged', async (t) => {
  const root = repo(t);
  const edited = '# Managed by Familiar. Run `familiar install pets --sync-projects` to update.\n'
    + '[tui]\npet = "custom:familiar-alpha"\nanimations = false\n';
  mkdirSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex', 'config.toml'), edited);
  const result = await run(root, petsFor(t), 'beta');
  assert.equal(result.outcome, 'actionable');
  assert.equal(result.reason, `refusing unmanaged project config ${join(root, '.codex', 'config.toml')}`);
  assert.equal(readConfig(root), edited);
});

// Review Focus 5: the gate checks this session's (theme, member), so a pet compiled
// under the same member id for another theme does not pass for this one.
test('the gate keys on the session\'s theme, not the member id alone', async (t) => {
  const root = repo(t);
  const result = await run(root, petsFor(t), 'beta', { identities: [] }, 'forest');
  assert.equal(result.outcome, 'actionable');
  assert.match(result.reason, /^pet "familiar-forest--beta" is not installed/);
  assert.equal(existsSync(join(root, '.codex', 'config.toml')), false);
});

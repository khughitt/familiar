import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, loadTone, themeDirFor, themeFor, themeIdsOf } from '../src/config.js';
import { themeSet } from '../src/observe/context.js';

const paths = {
  configPath: '/cfg/config.yaml',
  schemePath: '/cfg/scheme.json',
  themesDir: '/repo/themes',
  userThemesDir: '/cfg/themes',
};

const POPUP_DEFAULT = { enabled: false, kinds: ['error', 'needs-approval'], style: 'plain' };

// A real config dir on disk, for the tests below that inject NOTHING.
function realPaths() {
  const configDir = mkdtempSync(join(tmpdir(), 'familiar-cfg-'));
  const themesDir = mkdtempSync(join(tmpdir(), 'familiar-shipped-'));
  return {
    configDir,
    configPath: join(configDir, 'config.yaml'),
    schemePath: join(configDir, 'scheme.json'),
    themesDir,
    userThemesDir: join(configDir, 'themes'),
    themeReceiptsDir: join(configDir, 'theme-receipts'),
  };
}

test('config names the active theme', async () => {
  const readFile = async () => 'theme: cats\n';
  assert.deepEqual(await loadConfig({ paths, readFile }), { themeId: 'cats', families: {}, motionPolicy: 'full', popup: POPUP_DEFAULT });
});

test('a missing config defaults to the cats theme — the one that ships', async () => {
  const readFile = async () => { throw Object.assign(new Error(''), { code: 'ENOENT' }); };
  assert.deepEqual(await loadConfig({ paths, readFile }), { themeId: 'cats', families: {}, motionPolicy: 'full', popup: POPUP_DEFAULT });
});

test('each motion policy round-trips from config', async () => {
  for (const motionPolicy of ['full', 'reduced', 'off']) {
    const readFile = async () => `motion: ${motionPolicy}\n`;
    assert.deepEqual(
      await loadConfig({ paths, readFile }),
      { themeId: 'cats', families: {}, motionPolicy, popup: POPUP_DEFAULT },
    );
  }
});

test('an unknown motion policy is rejected with the valid choices', async () => {
  const readFile = async () => 'motion: wobble\n';
  await assert.rejects(
    loadConfig({ paths, readFile }),
    /config\.yaml: motion.*full.*reduced.*off/,
  );
});

test('popup defaults to off, with errors and approvals as the kinds it would play', async () => {
  const readFile = async () => 'theme: cats\n';
  assert.deepEqual((await loadConfig({ paths, readFile })).popup, POPUP_DEFAULT);
});

test('popup enabled with its kinds round-trips from config', async () => {
  const readFile = async () => 'popup:\n  enabled: true\n  kinds: [completion, needs-input]\n';
  assert.deepEqual((await loadConfig({ paths, readFile })).popup, { enabled: true, kinds: ['completion', 'needs-input'], style: 'plain' });
});

test('a popup block that names kinds but not enabled stays off', async () => {
  const readFile = async () => 'popup:\n  kinds: [error]\n';
  assert.deepEqual((await loadConfig({ paths, readFile })).popup, { enabled: false, kinds: ['error'], style: 'plain' });
});

test('popup enabled without kinds plays the default kinds', async () => {
  const readFile = async () => 'popup:\n  enabled: true\n';
  assert.deepEqual((await loadConfig({ paths, readFile })).popup, { enabled: true, kinds: ['error', 'needs-approval'], style: 'plain' });
});

test('an empty popup kinds list is kept: enabled, playing nothing', async () => {
  const readFile = async () => 'popup:\n  enabled: true\n  kinds: []\n';
  assert.deepEqual((await loadConfig({ paths, readFile })).popup, { enabled: true, kinds: [], style: 'plain' });
});

test('popup.style chooses the popup\'s motion, and plain is the default', async () => {
  const readFile = async () => 'popup:\n  enabled: true\n  style: lively\n';
  assert.deepEqual((await loadConfig({ paths, readFile })).popup, { enabled: true, kinds: ['error', 'needs-approval'], style: 'lively' });
  assert.equal((await loadConfig({ paths, readFile: async () => 'popup:\n  style: plain\n' })).popup.style, 'plain');
});

test('a malformed popup block is a config error naming the field', async () => {
  /** @type {[string, RegExp][]} */
  const cases = [
    ['popup: true\n', /config\.yaml: popup must be a map/],
    ['popup:\n  enabled: yes please\n', /config\.yaml: popup\.enabled must be true or false/],
    ['popup:\n  kinds: error\n', /config\.yaml: popup\.kinds must be a list/],
    ['popup:\n  kinds: [error, falling]\n', /config\.yaml: popup\.kinds.*"falling".*needs-input, needs-approval, error, completion/],
    ['popup:\n  kinds: [error, error]\n', /config\.yaml: popup\.kinds names "error" twice/],
    ['popup:\n  enable: true\n', /config\.yaml: popup has unknown key "enable" \(expected enabled, kinds, style\)/],
    ['popup:\n  style: bouncy\n', /config\.yaml: popup\.style must be plain or lively \(found "bouncy"\)/],
    ['popup:\n  style:\n', /config\.yaml: popup\.style must be plain or lively \(found null\)/],
    ['popup:\n  style: [lively]\n', /config\.yaml: popup\.style must be plain or lively/],
    // An emptied key (every list item commented out) is not the default.
    ['popup:\n  enabled: true\n  kinds:\n  #  - error\n', /config\.yaml: popup\.kinds must be a list/],
    ['popup:\n  enabled:\n', /config\.yaml: popup\.enabled must be true or false \(found null\)/],
  ];
  for (const [text, message] of cases) {
    await assert.rejects(loadConfig({ paths, readFile: async () => text }), message, text);
  }
});

// KILLS: any broken production `readFile` default — a stub returning `''`, the
// wrong path, a swallowed error. Every other loadConfig test injects `readFile`,
// so none of them reads a byte off disk.
//
// THE THEME ID MUST NOT BE THE DEFAULT ONE, and that is the whole test. `parse('')
// ?? {}` is `{}`, `data.theme ?? DEFAULT_THEME` is then `cats` — exactly what a
// working read of a `theme: cats` config would also return. A test written on the
// default id cannot tell a working read from a read that returns nothing, so a
// user who writes `theme: dogs` would silently get `cats`: a silent fallback, in a
// project whose rule is fail early.
test('the DEFAULT readFile() reads the real config.yaml — no injection', async () => {
  const real = realPaths();
  writeFileSync(real.configPath, 'theme: dogs\n');
  assert.deepEqual(await loadConfig({ paths: real }), { themeId: 'dogs', families: {}, motionPolicy: 'full', popup: POPUP_DEFAULT });
});

test('a user theme shadows a shipped one of the same name', () => {
  // Otherwise ~/.config/familiar/themes/<id> is a directory that silently does
  // nothing, and the "themes are user-authorable" claim is decoration.
  assert.equal(themeDirFor(paths, 'cats', { exists: (p) => p === '/repo/themes/cats' }), '/repo/themes/cats');
  assert.equal(
    themeDirFor(paths, 'cats', { exists: (p) => p === '/cfg/themes/cats' }),
    '/cfg/themes/cats'
  );
});

// KILLS: `{ exists = () => false }` AND `{ exists = () => true }`. Every other
// call site in this file injects `exists`, so the PRODUCTION default is invisible
// to all of them — and a wrong default silently disables user-theme shadowing,
// which src/config.js:23-25 calls "the whole of themes are user-authorable".
//
// BOTH HALVES ARE LOAD-BEARING, and neither alone is enough: with `() => false`
// the shipped half still passes (no user dir exists in a stock test environment,
// so the right answer comes back for the wrong reason), and with `() => true` the
// user half still passes. Only the pair pins the default to the real filesystem.
test('the DEFAULT exists() reads the real filesystem — no injection', () => {
  const real = realPaths();
  mkdirSync(join(real.userThemesDir, 'dogs'), { recursive: true });
  mkdirSync(join(real.themesDir, 'cats'));

  // it exists on disk -> the USER's dir shadows the shipped one
  assert.equal(themeDirFor(real, 'dogs'), join(real.userThemesDir, 'dogs'));
  // it does not -> the SHIPPED dir, and no error
  assert.equal(themeDirFor(real, 'cats'), join(real.themesDir, 'cats'));
});

for (const [label, source] of /** @type {[string, {kind: string, url?: string, path?: string, commit?: string} | null][]} */ ([
  ['absent', null],
  ['HTTPS', { kind: 'https', url: 'https://example.org/cats.git', commit: 'a'.repeat(40) }],
  ['local', { kind: 'local', path: '/packs/my cats' }],
  ['home-relative', { kind: 'local', path: '~/packs/my cats' }],
  ['invalid', { kind: 'local', path: 'relative' }],
])) {
  test(`missing theme resolution reports recovery: ${label} receipt`, async () => {
    const real = realPaths();
    const receipt = join(real.themeReceiptsDir, 'cats.json');
    if (source) {
      mkdirSync(real.themeReceiptsDir);
      writeFileSync(receipt, JSON.stringify({ id: 'cats', source, installedAt: '2026-10-17T12:00:00Z' }));
    }
    const themes = themeSet({ paths: real, config: { themeId: 'cats', families: {} } });
    await themes.load(['cats']);
    assert.throws(() => themes.packFor('cats'), (/** @type {Error} */ error) => {
      assert.match(error.message, /theme "cats".*not installed/);
      assert.match(error.message, /familiar theme add/);
      assert.doesNotMatch(error.message, /[\r\n]|ENOENT/);
      if (source) {
        assert.ok(error.message.includes(receipt));
        assert.match(error.message, /remove.*receipt|remove.*cats\.json/);
        if (label === 'invalid') assert.match(error.message, /invalid receipt.*absolute or ~\/ path/);
        else {
          assert.ok(error.message.includes(source.url ?? source.path));
          if (source.commit) assert.ok(error.message.includes(source.commit));
        }
      } else assert.match(error.message, /familiar theme list/);
      return true;
    });
  });
}

test('a theme id that escapes the themes directory is rejected, not joined', () => {
  // themeDirFor('../../../../etc') resolved to /etc — join() collapses "..", so
  // an id from the user's config.yaml chose a directory outside the themes dir
  // entirely. Self-inflicted, but a path join must never leave the directory it
  // names, whoever typed the input.
  assert.throws(
    () => themeDirFor(paths, '../../../../etc', { exists: () => false }),
    /config\.yaml: theme "\.\.\/\.\.\/\.\.\/\.\.\/etc" is invalid/
  );
  // ...and the escape is not merely blocked at the shadowing check: it is
  // rejected before either candidate path is built.
  assert.throws(
    () => themeDirFor(paths, '../../../../etc', { exists: () => true }),
    /config\.yaml: theme "\.\.\/\.\.\/\.\.\/\.\.\/etc" is invalid/
  );
});

test('the scheme tone is an INPUT — the core never asks a bar what the scheme is', async () => {
  const readFile = async () => '{"mode":"light","satScale":0.9}';
  assert.deepEqual(await loadTone({ paths, readFile }), { mode: 'light', satScale: 0.9 });
});

test('a missing scheme.json names the portable command that writes it', async () => {
  // NOT "run familiar-noctalia": src/ may not know a bar exists (the seam test
  // greps for the name). The portable binary can always write this itself, which
  // is what makes the core runnable on a bare terminal with no bar at all.
  const readFile = async () => { throw Object.assign(new Error(''), { code: 'ENOENT' }); };
  await assert.rejects(loadTone({ paths, readFile }), /familiar scheme set dark/);
});

test('a malformed scheme is an error, not a silent dark default', async () => {
  const readFile = async () => '{"mode":"sepia","satScale":1}';
  await assert.rejects(loadTone({ paths, readFile }), /SchemeTone\.mode/);
});

const FAMILIES = 'theme: cats\nfamilies:\n  guild: cats\n  verifiably: plant-nooks\n';
const load = (text) => loadConfig({ paths, readFile: async () => text });

test('families map a family to its theme and load frozen', async () => {
  const config = await load(FAMILIES);
  assert.deepEqual(config.families, { guild: 'cats', verifiably: 'plant-nooks' });
  assert.ok(Object.isFrozen(config.families));
});

test('families must be a map of family to theme id', async () => {
  await assert.rejects(load('families: [a]\n'), /config\.yaml: families must be a map of family to theme id/);
  await assert.rejects(load('families: cats\n'), /config\.yaml: families must be a map of family to theme id/);
});

test('an invalid family name or theme id is rejected', async () => {
  await assert.rejects(load('families:\n  Guild: cats\n'), /family "Guild" is invalid/);
  await assert.rejects(load('families:\n  guild: ../x\n'), /"\.\.\/x" is invalid/);
  await assert.rejects(load('families:\n  guild: 5\n'), /families\.guild/);
});

test('themeFor: a named family uses its theme, anything else the default', async () => {
  const config = await load(FAMILIES);
  assert.deepEqual(themeFor(config, 'verifiably'), { theme: 'plant-nooks', themeSource: 'family' });
  assert.deepEqual(themeFor(config, 'other'), { theme: 'cats', themeSource: 'default' });
  assert.deepEqual(themeFor(config, null), { theme: 'cats', themeSource: 'default' });
});

test('themeIdsOf lists the default then each family theme, distinct', async () => {
  assert.deepEqual(themeIdsOf(await load(FAMILIES)), ['cats', 'plant-nooks']);
  assert.deepEqual(themeIdsOf(await load('theme: dogs\n')), ['dogs']);
});

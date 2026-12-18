import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync, existsSync, readFileSync, realpathSync,
  readdirSync, readlinkSync, renameSync, rmSync, statSync, truncateSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { devNull, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import {
  acquireSource, buildCloneEnv, classifySource, cloneSource, collapseStderr, copySource,
  DEFAULT_GROWTH_LIMIT_BYTES,
} from '../src/theme/acquire.js';
import { copyRegularFile } from '../src/theme/copy-regular-file.js';
import { LIMITS, STATES, validateThemePack } from 'familiar-theme';
import { DESCRIPTOR, writePack, writeProfileSet } from './helpers/fixture.js';

const destDir = () => mkdtempSync(join(tmpdir(), 'dest-'));
const acquireModule = new URL('../src/theme/acquire.js', import.meta.url).href;
const fileCopyModule = new URL('../src/theme/copy-regular-file.js', import.meta.url).href;
const requiresDarwin = process.platform !== 'darwin' ? 'requires Darwin' : false;
const requiresLinuxProc = process.platform !== 'linux'
  ? 'requires Linux /proc fd traversal' : false;

function makeDeepTree(root, depth) {
  let dir = root;
  for (let i = 0; i < depth; i++) {
    dir = join(dir, `level-${i}`);
    mkdirSync(dir);
  }
  return dir;
}

function hasOpenDirectory(target) {
  return readdirSync('/proc/self/fd').some((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`) === target;
    } catch {
      return false;
    }
  });
}

function hasOpenChildDirectory(target) {
  return readdirSync('/proc/self/fd').some((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`).startsWith(`${target}/queued-`);
    } catch {
      return false;
    }
  });
}

async function copyAfterQueuedSwap(t, kind) {
  const src = writePack();
  const member = join(src, 'sprites', 'solo');
  const victim = join(member, 'aa-victim');
  const held = join(member, 'held-victim');
  const outside = mkdtempSync(join(tmpdir(), 'outside-swap-'));
  const replacement = kind === 'directory' ? join(outside, 'replacement') : outside;
  mkdirSync(victim);
  if (replacement !== outside) mkdirSync(replacement);
  writeFileSync(join(victim, 'safe.txt'), 'safe');
  writeFileSync(join(replacement, 'secret.txt'), 'must not be copied');
  const dest = destDir();
  const sourceReal = realpathSync(src);
  let copySettled = false;
  let swappedBeforeTraversal = false;
  let swappedBeforeSettlement = false;
  t.after(() => {
    rmSync(src, { recursive: true });
    rmSync(outside, { recursive: true });
    rmSync(dest, { recursive: true });
  });

  let failure;
  try {
    await copySource(src, dest, {
      afterDirectoryRead(task) {
        if (task.openPath !== join(sourceReal, 'sprites', 'solo')
          || !existsSync(join(dest, 'sprites', 'solo', 'aa-victim'))) return;
        swappedBeforeTraversal = !existsSync(join(dest, 'sprites', 'solo', 'aa-victim', 'safe.txt'));
        swappedBeforeSettlement = !copySettled;
        renameSync(victim, held);
        if (kind === 'directory') renameSync(replacement, victim);
        else symlinkSync(outside, victim, 'dir');
      },
    });
  } catch (error) {
    failure = error;
  } finally {
    copySettled = true;
  }
  return { dest, failure, swappedBeforeSettlement, swappedBeforeTraversal };
}

test('an https URL classifies as a clone source', () => {
  assert.deepEqual(classifySource('https://example.test/themes/cats'),
    { kind: 'https', url: 'https://example.test/themes/cats' });
});

test('credentials in the URL are rejected before anything runs', () => {
  assert.throws(() => classifySource('https://user:token@example.test/r'), /credential/);
  assert.throws(() => classifySource('https://token@example.test/r'), /credential/);
});

test('an invalid https source gets the named source instruction', () => {
  assert.throws(() => classifySource('https://%'), /HTTPS URLs or local directories/);
});

test('non-https transports are rejected by the stated rule', () => {
  for (const raw of ['http://example.test/r', 'ssh://example.test/r',
    'git://example.test/r', 'file:///tmp/r', 'git@example.test:r.git']) {
    assert.throws(() => classifySource(raw), /HTTPS URLs or local directories/, raw);
  }
});

test('scheme and scp-style transports are rejected before filesystem work', () => {
  for (const raw of ['file:/tmp/theme', 'ssh:host:path', 'mailto:x',
    'user@example.test:repo.git']) {
    assert.throws(() => classifySource(raw, {
      stat: () => { throw new Error('stat should not run'); },
    }), /HTTPS URLs or local directories/, raw);
  }
});

test('an existing directory classifies as a local source, absolute', () => {
  const dir = mkdtempSync(join(tmpdir(), 'src-'));
  assert.deepEqual(classifySource(dir), { kind: 'local', path: resolve(dir) });
});

test('a ~/ source expands against the home directory', () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  mkdirSync(join(home, 'packs'));
  assert.deepEqual(classifySource('~/packs', { homedir: home }),
    { kind: 'local', path: join(home, 'packs') });
});

test('a missing local path is a named error', () => {
  assert.throws(() => classifySource('/no/such/dir/exists'), /no directory at/);
});

test('a file is not a directory source', () => {
  const dir = mkdtempSync(join(tmpdir(), 'src-'));
  const file = join(dir, 'theme.tar.gz');
  writeFileSync(file, 'x');
  assert.throws(() => classifySource(file), /not a directory/);
});

test('stderr collapses to one sanitized line', () => {
  const raw = "Cloning into 'x'...\nremote: \x1b[31mnope\x1b[0m\r\nfatal: repository not found\n";
  const line = collapseStderr(raw);
  assert.equal(line.includes('\n'), false);
  assert.equal(line.includes('\r'), false);
  assert.match(line, /Cloning into 'x'\.\.\.; remote: nope; fatal: repository not found/);
});

test('bare CR, backspace, and BEL cannot rewrite the message', () => {
  const line = collapseStderr('progress 1%\rprogress 100%\bdone\x07!');
  assert.equal(/[\p{Cc}]/u.test(line), false);
  assert.match(line, /progress 1%; progress 100%/);
});

test('a pack copies byte-for-byte, excluding any .git', async () => {
  const src = writePack();
  mkdirSync(join(src, '.git'));
  writeFileSync(join(src, '.git', 'config'), 'x');
  mkdirSync(join(src, 'sprites', 'solo', '.git'));
  writeFileSync(join(src, 'sprites', 'solo', '.git', 'HEAD'), 'x');
  const dest = destDir();
  await copySource(src, dest);
  assert.equal(existsSync(join(dest, '.git')), false);
  assert.equal(existsSync(join(dest, 'sprites', 'solo', '.git')), false);
  assert.deepEqual(readFileSync(join(dest, 'theme.yaml')),
    readFileSync(join(src, 'theme.yaml')));
  assert.deepEqual(readFileSync(join(dest, 'sprites', 'solo', 'idle.png')),
    readFileSync(join(src, 'sprites', 'solo', 'idle.png')));
});

test('Darwin copies a stable local pack through its pathname walker',
  { skip: requiresDarwin }, async (t) => {
    const source = writePack();
    const dest = destDir();
    t.after(() => {
      rmSync(source, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    });
    await copySource(source, dest);
    assert.equal(readFileSync(join(dest, 'theme.yaml'), 'utf8'),
      readFileSync(join(source, 'theme.yaml'), 'utf8'));
  });

test('Darwin rejects a queued parent whose pathname identity changes',
  { skip: requiresDarwin }, async (t) => {
    const source = writePack();
    const held = `${source}-held`;
    const dest = destDir();
    t.after(() => {
      rmSync(source, { recursive: true, force: true });
      rmSync(held, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    });
    await assert.rejects(
      copySource(source, dest, {
        afterDirectoryRead(task) {
          if (task.openPath !== realpathSync(source)) return;
          renameSync(source, held);
          mkdirSync(source);
        },
      }),
      (/** @type {NodeJS.ErrnoException} */ error) => error.code === 'THEME_ENTRY_CHANGED'
    );
  });

test('the injected Darwin walker rejects a queued parent pathname swap', async (t) => {
  const source = writePack();
  const held = `${source}-held`;
  const dest = destDir();
  t.after(() => {
    rmSync(source, { recursive: true, force: true });
    rmSync(held, { recursive: true, force: true });
    rmSync(dest, { recursive: true, force: true });
  });
  await assert.rejects(
    copySource(source, dest, {
      platform: 'darwin',
      afterDirectoryRead(task) {
        if (task.openPath !== realpathSync(source)) return;
        renameSync(source, held);
        mkdirSync(source);
      },
    }),
    (/** @type {NodeJS.ErrnoException} */ error) => error.code === 'THEME_ENTRY_CHANGED'
  );
});

test('copy rejects an unsupported traversal platform', async (t) => {
  const source = writePack();
  const dest = destDir();
  t.after(() => {
    rmSync(source, { recursive: true, force: true });
    rmSync(dest, { recursive: true, force: true });
  });
  await assert.rejects(copySource(source, dest, { platform: 'freebsd' }),
    /unsupported platform "freebsd"/);
});

test('a symlink in the source fails acquisition by path, undereferenced', async () => {
  const src = writePack();
  symlinkSync('/etc/hostname', join(src, 'sprites', 'solo', 'link.png'));
  await assert.rejects(copySource(src, destDir()), /link\.png/);
});

test('a FIFO fails acquisition by path', async () => {
  const src = writePack();
  execFileSync('mkfifo', [join(src, 'sprites', 'solo', 'pipe')]);
  await assert.rejects(copySource(src, destDir()), /pipe/);
});

test('a FIFO at the regular-file open boundary is rejected without blocking', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fifo-open-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const fifo = join(dir, 'swapped-file');
  const out = join(dir, 'out');
  execFileSync('mkfifo', [fifo]);
  const script = `
const { copyRegularFile } = await import(${JSON.stringify(fileCopyModule)});
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(new Error('test timeout')), 50);
try {
  await copyRegularFile(process.argv[1], process.argv[1], process.argv[2], controller.signal);
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
} finally {
  clearTimeout(timer);
}
`;
  const result = spawnSync(process.execPath,
    ['--input-type=module', '--eval', script, fifo, out],
    { encoding: 'utf8', timeout: 1000 });
  assert.equal(result.signal, null, 'regular-file open blocked on the FIFO');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /swapped-file.*regular file or directory/);
});

test('a regular file replaced between lstat and open is rejected by identity', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'file-identity-'));
  const path = join(dir, 'source');
  const out = join(dir, 'out');
  writeFileSync(path, 'source');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const expected = lstatSync(path);
  await assert.rejects(
    copyRegularFile(path, path, out, undefined,
      { dev: expected.dev, ino: expected.ino },
      { open: async () => /** @type {any} */ ({
        stat: async () => ({
          dev: expected.dev, ino: expected.ino + 1, isFile: () => true,
        }),
        close: async () => {},
      }) }),
    (/** @type {NodeJS.ErrnoException} */ error) => error.code === 'THEME_ENTRY_CHANGED'
  );
});

test('a Unix socket fails acquisition by path', async () => {
  const src = writePack();
  const sock = join(src, 'sprites', 'solo', 's');
  const server = createNetServer();
  await new Promise((ready) => server.listen(sock, () => ready()));
  try {
    await assert.rejects(copySource(src, destDir()), /\/s is not a regular file or directory/);
  } finally {
    await new Promise((closed) => server.close(closed));
  }
});

test('a destination beneath the source is rejected before the walk', async () => {
  const src = writePack();
  const dest = join(src, 'nested', 'dest');
  mkdirSync(dest, { recursive: true });
  await assert.rejects(copySource(src, dest), /inside the source/);
});

test('an aborted signal stops the copy with its reason', async () => {
  const src = writePack();
  const controller = new AbortController();
  controller.abort(new Error('bound tripped'));
  await assert.rejects(copySource(src, destDir(), { signal: controller.signal }),
    /bound tripped/);
});

test('a queued directory swapped for a symlink is never followed', async (t) => {
  const { dest, failure, swappedBeforeSettlement, swappedBeforeTraversal }
    = await copyAfterQueuedSwap(t, 'symlink');
  assert.equal(swappedBeforeTraversal, true, 'swap occurred after victim traversal');
  assert.equal(swappedBeforeSettlement, true, 'swap occurred after copy settled');
  assert.match(failure?.message ?? '', /aa-victim.*changed during acquisition.*retry/);
  assert.equal(existsSync(join(dest, 'sprites', 'solo', 'aa-victim', 'secret.txt')), false);
});

test('a contract-valid deep pack copies and acquires under a reduced fd limit', async (t) => {
  const src = writePack();
  const deepRoot = join(src, 'sprites', 'solo', 'extra');
  mkdirSync(deepRoot);
  const leafDir = makeDeepTree(deepRoot, 80);
  const leaf = join(leafDir, 'deep.txt');
  writeFileSync(leaf, 'deep');
  await validateThemePack(src);
  const destinations = [];
  t.after(() => {
    rmSync(src, { recursive: true });
    for (const dest of destinations) rmSync(dest, { recursive: true });
  });
  const script = `
const { acquireSource, copySource } = await import(${JSON.stringify(acquireModule)});
try {
  if (process.argv[1] === 'copy') await copySource(process.argv[2], process.argv[3]);
  else await acquireSource({ kind: 'local', path: process.argv[2] }, process.argv[3],
    { pollMs: 60_000 });
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
`;
  for (const mode of ['copy', 'acquire']) {
    const dest = destDir();
    destinations.push(dest);
    const result = spawnSync('bash', [
      '-c', 'ulimit -n 48; exec "$@"', 'bash', process.execPath,
      '--input-type=module', '--eval', script, mode, src, dest,
    ], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.signal, null, `${mode} hung under the reduced fd limit`);
    assert.equal(result.status, 0, `${mode}: ${result.stderr}`);
    const base = mode === 'acquire' ? join(dest, 'pack') : dest;
    assert.equal(readFileSync(join(base, relative(src, leaf)), 'utf8'), 'deep');
  }
});

test('a queued directory replaced by another directory is rejected by identity', async (t) => {
  const { dest, failure, swappedBeforeSettlement, swappedBeforeTraversal }
    = await copyAfterQueuedSwap(t, 'directory');
  assert.equal(swappedBeforeTraversal, true, 'replacement occurred after victim traversal');
  assert.equal(swappedBeforeSettlement, true, 'replacement occurred after copy settled');
  assert.match(failure?.message ?? '', /aa-victim.*changed during acquisition.*retry/);
  assert.equal(existsSync(join(dest, 'sprites', 'solo', 'aa-victim', 'secret.txt')), false);
});

test('isolation env wins over anything the caller injects', () => {
  const env = buildCloneEnv({ caFile: '/fixture/ca.pem' }, {
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_ASKPASS: '/evil/askpass',
    GIT_CONFIG_GLOBAL: '/evil/gitconfig',
    GIT_CONFIG_SYSTEM: '/evil/system-config',
    GIT_TERMINAL_PROMPT: '1',
    GIT_SSL_CAINFO: '/evil/ca.pem',
    SSH_ASKPASS: '/evil/ssh-askpass',
  });
  assert.equal(env.GIT_ALLOW_PROTOCOL, 'https');
  assert.equal(env.GIT_CONFIG_GLOBAL, devNull);
  assert.equal(env.GIT_CONFIG_SYSTEM, devNull);
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.GIT_ASKPASS, '');
  assert.equal(env.SSH_ASKPASS, '');
  assert.equal(env.GIT_SSL_CAINFO, '/fixture/ca.pem');
});

test('uncontrolled Git environment is stripped when no CA file is supplied', () => {
  const env = buildCloneEnv({}, {
    PATH: '/fixture/bin',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.sslVerify',
    GIT_CONFIG_VALUE_0: 'false',
    GIT_SSL_CAINFO: '/evil/ca.pem',
    GIT_SSL_NO_VERIFY: '1',
  });
  assert.equal(env.PATH, '/fixture/bin');
  for (const key of [
    'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0',
    'GIT_SSL_CAINFO', 'GIT_SSL_NO_VERIFY',
  ]) assert.equal(key in env, false, key);
});

test('the default growth limit derives from the contract limit', () => {
  assert.equal(DEFAULT_GROWTH_LIMIT_BYTES, 4 * LIMITS.MAX_TOTAL_BYTES);
});

test('the post-acquisition size check rejects a fast local copy past the bound', async () => {
  const src = writePack();
  const dest = destDir();
  await assert.rejects(
    acquireSource({ kind: 'local', path: src }, dest,
      { growthLimitBytes: 16, pollMs: 60_000 }),
    /grew past the 16-byte bound \(\d+ bytes fetched\)/
  );
});

test('a completed local acquisition returns local provenance and its pack directory', async () => {
  const src = writePack();
  const dest = destDir();
  const { provenance, packDir } = await acquireSource({ kind: 'local', path: src }, dest);
  // The path as named, not its realpath: the receipt keeps the user's own form.
  assert.deepEqual(provenance, { kind: 'local', path: src });
  assert.equal(packDir, join(dest, 'pack'));
  assert.equal(existsSync(join(packDir, 'theme.yaml')), true);
});

test('a zero-millisecond acquisition cannot outrun the absolute deadline', async () => {
  const src = writePack();
  await assert.rejects(
    acquireSource({ kind: 'local', path: src }, destDir(),
      { timeoutMs: 0, pollMs: 60_000 }),
    /exceeded the 0 ms wall clock/
  );
});

test('the wall clock interrupts local topology traversal before it finishes', async () => {
  const src = writePack();
  for (let i = 0; i < 500; i++) mkdirSync(join(src, 'sprites', 'solo', `entry-${i}`));
  const dest = destDir();
  await assert.rejects(
    acquireSource({ kind: 'local', path: src }, dest,
      { timeoutMs: 0, pollMs: 60_000 }),
    /exceeded the 0 ms wall clock/
  );
  const member = join(dest, 'pack', 'sprites', 'solo');
  assert.ok(!existsSync(member) || readdirSync(member).length < 500);
});

test('Git diagnostics are bounded and disclose truncation', async (t) => {
  const bin = mkdtempSync(join(tmpdir(), 'fake-git-'));
  const fakeGit = join(bin, 'git');
  writeFileSync(fakeGit, `#!/usr/bin/env node
process.stdout.write('o'.repeat(256 * 1024));
process.stderr.write('remote: ' + 'e'.repeat(256 * 1024));
process.exitCode = 1;
`);
  chmodSync(fakeGit, 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  t.after(() => { process.env.PATH = originalPath; });

  let caught;
  try {
    await cloneSource('https://example.test/repo', destDir());
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.match(caught.message, /output truncated/);
  assert.ok(caught.message.length < 70_000, `diagnostic was ${caught.message.length} chars`);
});

test('the final growth scan fails closed on an unreadable directory', async (t) => {
  const src = writePack();
  const dest = destDir();
  const blocked = join(dest, 'blocked');
  mkdirSync(blocked);
  chmodSync(blocked, 0);
  t.after(() => {
    chmodSync(blocked, 0o700);
    rmSync(src, { recursive: true });
    rmSync(dest, { recursive: true });
  });
  await assert.rejects(
    acquireSource({ kind: 'local', path: src }, dest, { pollMs: 60_000 }),
    /could not measure staging growth.*blocked/
  );
});

test('an interval scan error aborts acquisition instead of throwing out of band', async (t) => {
  const src = writePack();
  const bulk = join(src, 'sprites', 'solo', 'bulk.bin');
  writeFileSync(bulk, '');
  truncateSync(bulk, 64 * 1024 * 1024);
  const dest = destDir();
  const blocked = join(dest, 'blocked');
  mkdirSync(blocked);
  chmodSync(blocked, 0);
  t.after(() => {
    chmodSync(blocked, 0o700);
    rmSync(src, { recursive: true });
    rmSync(dest, { recursive: true });
  });
  await assert.rejects(
    acquireSource({ kind: 'local', path: src }, dest, { pollMs: 1 }),
    /could not measure staging growth.*blocked/
  );
});

test('acquisition failure aborts and awaits an active queued growth scan',
  { skip: requiresLinuxProc, timeout: 5000 }, async (t) => {
  const bin = mkdtempSync(join(tmpdir(), 'fake-git-'));
  const control = mkdtempSync(join(tmpdir(), 'git-control-'));
  const fakeGit = join(bin, 'git');
  const release = join(control, 'fail');
  const dest = destDir();
  writeFileSync(fakeGit, `#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { watch } from 'node:fs/promises';
import { dirname } from 'node:path';
const release = process.env.FAMILIAR_TEST_RELEASE;
if (!existsSync(release)) {
  for await (const event of watch(dirname(release))) {
    if (existsSync(release)) break;
  }
}
process.stderr.write('fixture failure\\n');
process.exitCode = 1;
`);
  chmodSync(fakeGit, 0o755);
  const queued = Array.from({ length: 2000 }, (_, i) => join(dest, `queued-${i}`));
  for (const dir of queued) {
    mkdirSync(dir);
    utimesSync(dir, new Date(0), new Date());
  }
  const visited = () => queued.filter((dir) => statSync(dir).atimeMs !== 0).length;
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.FAMILIAR_TEST_RELEASE = release;
  t.after(() => {
    process.env.PATH = originalPath;
    delete process.env.FAMILIAR_TEST_RELEASE;
    rmSync(bin, { recursive: true });
    rmSync(control, { recursive: true });
    rmSync(dest, { recursive: true });
  });

  let settled = false;
  const acquisition = acquireSource(
    { kind: 'https', url: 'https://example.test/theme' }, dest,
    { pollMs: 0, timeoutMs: 2000 }
  );
  acquisition.then(() => { settled = true; }, () => { settled = true; });
  while (!hasOpenChildDirectory(dest)) {
    assert.equal(settled, false, 'acquisition settled before a queued directory opened');
    await new Promise((resume) => setImmediate(resume));
  }
  assert.equal(settled, false, 'scan was not active before clone failure');
  writeFileSync(release, 'fail');
  await assert.rejects(acquisition, /clone failed: fixture failure/);
  assert.equal(hasOpenDirectory(dest), false, 'growth scan directory remained open');
  assert.equal(hasOpenChildDirectory(dest), false, 'queued scan directory remained open');
  assert.ok(visited() < queued.length, 'aborted scan drained every queued directory');
});

const treeOf = (root) => {
  const out = [];
  const walk = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel === '' ? entry.name : `${rel}/${entry.name}`;
      out.push(entry.isDirectory() ? `${r}/` : r);
      if (entry.isDirectory()) walk(join(dir, entry.name), r);
    }
  };
  walk(root, '');
  return out;
};

function clutteredCheckout() {
  const src = writePack();
  symlinkSync('../../elsewhere/.worktrees', join(src, '.worktrees'));
  mkdirSync(join(src, '.superpowers'));
  symlinkSync('/etc/hostname', join(src, '.superpowers', 'link'));
  writeFileSync(join(src, 'README.md'), 'readme');
  mkdirSync(join(src, 'docs'));
  writeFileSync(join(src, 'docs', 'a.md'), 'doc');
  writeFileSync(join(src, 'sprites', 'README.md'), 'sibling of a member');
  execFileSync('mkfifo', [join(src, 'pipe')]);
  writeFileSync(join(src, 'LICENSE'), 'MIT');
  writeFileSync(join(src, 'LICENSE-assets'), 'CC-BY-4.0');
  mkdirSync(join(src, 'LICENSES'));
  writeFileSync(join(src, 'LICENSES', 'MIT.txt'), 'MIT');
  return src;
}

const CONTENT_TREE = [
  'LICENSE', 'LICENSE-assets', 'LICENSES/', 'LICENSES/MIT.txt',
  'sprites/', 'sprites/solo/', 'sprites/solo/done.png', 'sprites/solo/error.png',
  'sprites/solo/idle.png', 'sprites/solo/needs-approval.png', 'sprites/solo/needs-input.png',
  'sprites/solo/working.png', 'theme.yaml',
];

test('a cluttered working checkout copies exactly its pack content', async (t) => {
  const src = clutteredCheckout();
  const dest = destDir();
  t.after(() => { rmSync(src, { recursive: true }); rmSync(dest, { recursive: true }); });
  await copySource(src, dest);
  assert.deepEqual(treeOf(dest), CONTENT_TREE);
  assert.deepEqual(readFileSync(join(dest, 'theme.yaml')), readFileSync(join(src, 'theme.yaml')));
});

test('a source without theme.yaml is a named refusal', async (t) => {
  const src = writePack();
  rmSync(join(src, 'theme.yaml'));
  t.after(() => rmSync(src, { recursive: true }));
  await assert.rejects(copySource(src, destDir()), /theme add: .* has no theme\.yaml/);
});

test('an oversized descriptor is refused before it is parsed', async (t) => {
  const src = writePack({ descriptor: `${DESCRIPTOR}#${'x'.repeat(LIMITS.MAX_DESCRIPTOR_BYTES)}\n` });
  t.after(() => rmSync(src, { recursive: true }));
  await assert.rejects(copySource(src, destDir()), /theme\.yaml is \d+ bytes .*MAX_DESCRIPTOR_BYTES/);
});

test('a descriptor that grows while it is copied is refused by size before it is read', async (t) => {
  const src = writePack();
  const dest = destDir();
  t.after(() => { rmSync(src, { recursive: true }); rmSync(dest, { recursive: true }); });
  // The source passes the pre-copy size check; the staged copy then grows past
  // 2 GiB (sparse). Reading it into memory first would fail with Node's
  // ERR_FS_FILE_TOO_LARGE instead of the named bound, so the message proves the
  // size was checked before any read.
  const growing = async (from, display, out, signal, expected) => {
    await copyRegularFile(from, display, out, signal, expected);
    if (out === join(realpathSync(dest), 'theme.yaml')) truncateSync(out, 3 * 1024 ** 3);
  };
  await assert.rejects(copySource(src, dest, { copyFile: growing }),
    /theme\.yaml is 3221225472 bytes .*MAX_DESCRIPTOR_BYTES/);
});

test('selected entries keep every defense: descriptor, licence and ancestor symlinks', async (t) => {
  const cases = {
    'theme.yaml': (src) => {
      writeFileSync(join(src, 'real.yaml'), readFileSync(join(src, 'theme.yaml')));
      rmSync(join(src, 'theme.yaml'));
      symlinkSync('real.yaml', join(src, 'theme.yaml'));
    },
    LICENSE: (src) => symlinkSync('/etc/hostname', join(src, 'LICENSE')),
    'LICENSES/MIT.txt': (src) => {
      mkdirSync(join(src, 'LICENSES'));
      symlinkSync('/etc/hostname', join(src, 'LICENSES', 'MIT.txt'));
    },
    sprites: (src) => {
      renameSync(join(src, 'sprites'), join(src, 'real-sprites'));
      symlinkSync('real-sprites', join(src, 'sprites'));
    },
  };
  for (const [name, plant] of Object.entries(cases)) {
    const src = writePack();
    t.after(() => rmSync(src, { recursive: true }));
    plant(src);
    await assert.rejects(copySource(src, destDir()),
      new RegExp(`${name.replaceAll('.', '\\.')} is not a regular file or directory`), name);
  }
});

test('a regular file on an asset-root path is refused as not a directory', async (t) => {
  const src = writePack({ descriptor: DESCRIPTOR.replace('asset-root: sprites/solo', 'asset-root: art/sprites/solo') });
  writeFileSync(join(src, 'art'), 'not a directory');
  t.after(() => rmSync(src, { recursive: true }));
  await assert.rejects(copySource(src, destDir()),
    /theme add: .*\/art lies on a member's asset-root but is not a directory/);
});

test('copySource copies a member profile/ subdirectory byte-for-byte on linux and darwin walkers', async (t) => {
  const src = writePack();
  writeProfileSet(src);
  writeFileSync(join(src, 'README.md'), 'outside');
  /** @type {NodeJS.Platform[]} */
  const platforms = process.platform === 'linux' ? ['linux', 'darwin'] : [process.platform];
  const dests = [];
  t.after(() => {
    rmSync(src, { recursive: true, force: true });
    for (const dest of dests) rmSync(dest, { recursive: true, force: true });
  });
  for (const platform of platforms) {
    const dest = destDir();
    dests.push(dest);
    await copySource(src, dest, { platform });
    assert.equal(existsSync(join(dest, 'README.md')), false);
    for (const state of STATES) {
      assert.deepEqual(
        readFileSync(join(dest, 'sprites', 'solo', 'profile', `${state}.png`)),
        readFileSync(join(src, 'sprites', 'solo', 'profile', `${state}.png`)),
        `${platform}: profile/${state}.png`,
      );
    }
  }
});

test('a symlink at or inside a member profile/ directory is refused', async (t) => {
  const cases = {
    'sprites/solo/profile': (src) => {
      symlinkSync('/etc', join(src, 'sprites', 'solo', 'profile'));
    },
    'sprites/solo/profile/idle.png': (src) => {
      writeProfileSet(src);
      rmSync(join(src, 'sprites', 'solo', 'profile', 'idle.png'));
      symlinkSync('/etc/hostname', join(src, 'sprites', 'solo', 'profile', 'idle.png'));
    },
  };
  for (const [name, plant] of Object.entries(cases)) {
    const src = writePack();
    t.after(() => rmSync(src, { recursive: true, force: true }));
    plant(src);
    await assert.rejects(copySource(src, destDir()),
      new RegExp(`${name.replaceAll('.', '\\.')} is not a regular file or directory`), name);
  }
});

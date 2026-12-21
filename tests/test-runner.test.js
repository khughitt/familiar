import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSocketRoom, focusedTestFiles, pidNamespaceOf, reporterArgs, runSuite, testFiles, testInventory, withSuiteLease,
} from '../scripts/test-runner.mjs';
import { fixtureGitEnv, seedRepo } from './fixtures/git-worktree.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

test('inventory finds this test and nested observer test', () => {
  const inventory = testInventory(REPO);
  assert.ok(inventory.includes('tests/test-runner.test.js'));
  assert.ok(inventory.includes('tests/observe/run.test.js'));
  assert.equal(inventory.includes('tests/observe-run.test.js'), false);
});

test('focused selection accepts both partitions and integrations in caller order', () => {
  assert.deepEqual(focusedTestFiles(REPO, [
    './tests/test-runner.test.js', join(REPO, 'tests/tmux-pty.slow.test.js'),
    'integrations/niri-desktop/logic.test.mjs',
  ]), ['tests/test-runner.test.js', 'tests/tmux-pty.slow.test.js',
    'integrations/niri-desktop/logic.test.mjs']);
});

test('focused selection refuses empty, options, directories, unknown, duplicate and outside paths', () => {
  for (const args of [[], ['--test'], ['tests'], ['tests/missing.test.js'],
    ['tests/test-runner.test.js', './tests/test-runner.test.js'],
    ['../tests/test-runner.test.js'], ['/tests/test-runner.test.js']]) {
    assert.throws(() => focusedTestFiles(REPO, args), /test|file|select|argument/i);
  }
});

test('focused selection leaves fast and slow inventory membership unchanged', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'selection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tests/observe'), { recursive: true });
  mkdirSync(join(root, 'tests/attention/nested'), { recursive: true });
  mkdirSync(join(root, 'tests/fixtures/sample'), { recursive: true });
  mkdirSync(join(root, 'tests/dir.test.js'), { recursive: true });
  mkdirSync(join(root, 'integrations/example'), { recursive: true });
  for (const file of [
    'tests/a.test.js', 'tests/b.slow.test.js',
    'tests/observe/run.test.js', 'tests/attention/nested/e2e.slow.test.js',
    'tests/observe/helper.js', 'tests/fixtures/fake.test.js', 'tests/fixtures/sample/deep.test.js',
    'integrations/example/c.test.mjs', 'integrations/example/d.slow.test.mjs',
  ]) {
    writeFileSync(join(root, file), '');
  }
  assert.deepEqual(testFiles(root, 'fast'), [
    'tests/a.test.js', 'tests/observe/run.test.js', 'integrations/example/c.test.mjs',
  ]);
  assert.deepEqual(testFiles(root, 'slow'), [
    'tests/attention/nested/e2e.slow.test.js', 'tests/b.slow.test.js',
    'integrations/example/d.slow.test.mjs',
  ]);
  assert.deepEqual(focusedTestFiles(root, [
    'integrations/example/d.slow.test.mjs', './tests/observe/run.test.js',
    join(root, 'tests/attention/nested/e2e.slow.test.js'), 'tests/a.test.js',
  ]), [
    'integrations/example/d.slow.test.mjs', 'tests/observe/run.test.js',
    'tests/attention/nested/e2e.slow.test.js', 'tests/a.test.js',
  ]);
  for (const bad of [
    ['tests/observe'], ['tests/dir.test.js'], ['tests/fixtures/fake.test.js'],
    ['tests/fixtures/sample/deep.test.js'], ['tests/observe/helper.js'],
    ['tests/observe/run.test.js', './tests/observe/../observe/run.test.js'],
  ]) {
    assert.throws(() => focusedTestFiles(root, bad), /test|file|duplicate/i, JSON.stringify(bad));
  }
});

test('nested discovery ignores symlinked directories and symlinked test files', async (t) => {
  const { symlinkSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'selection-symlink-'));
  const outside = mkdtempSync(join(tmpdir(), 'selection-outside-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  mkdirSync(join(root, 'tests/observe'), { recursive: true });
  mkdirSync(join(root, 'integrations'), { recursive: true });
  writeFileSync(join(root, 'tests/observe/run.test.js'), '');
  writeFileSync(join(outside, 'escaped.test.js'), '');
  symlinkSync(outside, join(root, 'tests/linked-dir'));
  symlinkSync(join(outside, 'escaped.test.js'), join(root, 'tests/observe/linked.test.js'));
  symlinkSync(join(root, 'tests'), join(root, 'tests/observe/loop'));

  assert.deepEqual(testInventory(root), ['tests/observe/run.test.js']);
  assert.throws(() => focusedTestFiles(root, ['tests/observe/linked.test.js']), /not a discovered test file/);
  assert.throws(() => focusedTestFiles(root, ['tests/linked-dir/escaped.test.js']), /not a discovered test file/);
});

test('focused CLI refuses overlong TMPDIR before scratch or suite lease acquisition', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'selection-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const temp = join(home, 'long'.repeat(30));
  mkdirSync(temp);
  const result = spawnSync('just', ['test-one', 'tests/test-runner.test.js'], {
    cwd: REPO, encoding: 'utf8', timeout: 10_000,
    env: { ...fixtureGitEnv(home), USER: 'fixture', TMPDIR: temp,
      TT_LOG: join(home, 'runs.jsonl'), FAKE_TASKS_OUTPUT: '{"project":null}' },
  });
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /too long.*Unix-socket fixtures/);
  assert.doesNotMatch(result.stdout + result.stderr, /another suite|could not acquire suite lease/);
  assert.deepEqual(readdirSync(temp), []);
});

test('suite workers keep in-process installer Git calls inside their fixtures under hook redirection', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'familiar-suite-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const unrelated = seedRepo(join(root, 'unrelated'));
  const before = readFileSync(join(unrelated, '.git', 'info', 'exclude'), 'utf8');
  const previous = process.env;
  // Only fake hook values reach the RED child; no host environment is copied.
  process.env = {
    ...fixtureGitEnv(root), TMPDIR: root,
    GIT_DIR: join(unrelated, '.git'), GIT_WORK_TREE: unrelated,
    GIT_INDEX_FILE: join(unrelated, '.git', 'index'),
  };
  let code;
  let stdout = '';
  let stderr = '';
  try {
    code = await runSuite(['tests/fixtures/codex-git-isolation.mjs'], {
      tmpdir: () => root, reap: () => {}, suiteLease: async (fn) => fn(),
      spawn: (command, args, options) => {
        // Capture the nested worker's summary so tools/tt does not add it to the outer run.
        const child = spawn(command, args, {
          ...options, stdio: ['ignore', 'pipe', 'pipe', /** @type {'pipe'} */ (options.stdio[3])],
        });
        child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
        child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
        return child;
      },
    });
  } finally {
    process.env = previous;
  }
  assert.equal(code, 0, stderr + stdout || 'the installer must resolve and write its own fixture');
  assert.match(stdout, /^ℹ tests 1$/m);
  assert.equal(stderr, '');
  assert.equal(existsSync(join(unrelated, '.codex')), false);
  assert.equal(readFileSync(join(unrelated, '.git', 'info', 'exclude'), 'utf8'), before);
});

test('Darwin suite lease holds the existing file lock around its callback', async () => {
  const calls = [];
  const startTimeOf = () => 10;
  const lockHolderAlive = () => true;
  const value = await withSuiteLease(async () => 'ran', {
    platform: 'darwin',
    tmpdir: () => '/private/tmp',
    uid: () => 501,
    withLock: async (path, fn, options) => {
      calls.push({ path, options });
      return fn();
    },
    processOps: { startTimeOf, lockHolderAlive },
    lockOptions: { retries: 7, staleMs: 1 },
  });

  assert.equal(value, 'ran');
  assert.equal(calls[0].path, '/private/tmp/familiar-test-suite-501.lock');
  assert.equal(calls[0].options.retries, 7);
  assert.equal(calls[0].options.staleMs, Infinity);
  assert.equal(calls[0].options.startTimeOf, startTimeOf);
  assert.equal(calls[0].options.isAlive, lockHolderAlive);
});

test('Darwin suite lease reports acquisition failure without claiming a live suite', async () => {
  const acquisition = new Error('lock retry budget exhausted');
  await assert.rejects(
    withSuiteLease(async () => {}, {
      platform: 'darwin',
      withLock: async () => { throw acquisition; },
      processOps: { startTimeOf: () => 10, lockHolderAlive: () => true },
    }),
    (/** @type {Error} */ error) => {
      assert.equal(error.message, 'test runner: could not acquire suite lease');
      assert.equal(error.cause, acquisition);
      assert.doesNotMatch(error.message, /another suite|live/i);
      return true;
    }
  );
});

test('Darwin suite lease propagates callback errors unchanged', async () => {
  const callbackError = new Error('callback failed');
  await assert.rejects(
    withSuiteLease(async () => { throw callbackError; }, {
      platform: 'darwin',
      withLock: async (_path, fn) => fn(),
      processOps: { startTimeOf: () => 10, lockHolderAlive: () => true },
    }),
    (error) => error === callbackError
  );
});

test('Darwin suite lease reclaims a dead lock behind a crashed stale guard', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-suite-lease-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'familiar-test-suite-501.lock');
  writeFileSync(lockPath, '2147483647:10:dead');
  writeFileSync(`${lockPath}.reclaim`, '');
  const old = new Date(Date.now() - 6_000);
  utimesSync(`${lockPath}.reclaim`, old, old);

  let ran = false;
  await withSuiteLease(async () => { ran = true; }, {
    platform: 'darwin',
    tmpdir: () => dir,
    uid: () => 501,
    processOps: { startTimeOf: () => 10, lockHolderAlive: () => false },
  });

  assert.equal(ran, true);
});

test('Darwin suite lease refuses a held live lock with a generic error', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-suite-lease-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'familiar-test-suite-501.lock');
  writeFileSync(lockPath, `${process.pid}:10:held`);

  await assert.rejects(
    withSuiteLease(async () => {}, {
      platform: 'darwin',
      tmpdir: () => dir,
      uid: () => 501,
      processOps: { startTimeOf: () => 10, lockHolderAlive: () => true },
      lockOptions: { retries: 1, delayMs: 0 },
    }),
    { message: 'test runner: could not acquire suite lease' }
  );
});

test('a temporary root too long for the socket fixtures is refused with the remedy', () => {
  const realpath = (path) => path;
  // macOS's per-user TMPDIR, as the CI runner has it: 113-byte fixture sockets.
  const perUser = '/private/var/folders/y6/nj790rtn62lfktb1sh__79hc0000gn/T';
  assert.throws(
    () => assertSocketRoom(perUser, { platform: 'darwin', realpath }),
    (/** @type {Error} */ error) => error.message.includes(perUser) && error.message.includes('on darwin')
      && /suite root 78 bytes, at most 47/.test(error.message) && /set TMPDIR to a shorter directory/.test(error.message)
  );
  assertSocketRoom('/private/tmp', { platform: 'darwin', realpath });
  assertSocketRoom('/Volumes/ci/work/_temp', { platform: 'darwin', realpath });
  assertSocketRoom('/tmp', { platform: 'linux', realpath });
  assert.throws(() => assertSocketRoom(`/tmp/${'d'.repeat(30)}`, { platform: 'linux', realpath }), /at most 51/);
  // The canonical path is what binds, so a short symlink to a long directory is refused.
  assert.throws(() => assertSocketRoom('/tmp', { platform: 'darwin', realpath: () => perUser }), /suite root 78 bytes/);
  assert.throws(() => assertSocketRoom('/tmp', { platform: 'win32', realpath }), /unsupported platform "win32"/);
});

test('owner scope is explicit on every supported platform', () => {
  assert.equal(pidNamespaceOf({
    platform: 'linux',
    readlink: (path) => path === '/proc/self/ns/pid' ? 'pid:[42]' : null,
  }), 'pid:[42]');
  assert.equal(pidNamespaceOf({ platform: 'darwin' }), 'darwin-host');
  assert.throws(
    () => pidNamespaceOf({ platform: 'win32' }),
    /test runner: unsupported platform "win32"/
  );
});

test('runSuite reads a newly spawned worker identity outside the invocation snapshot', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-suite-runner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const childPid = 4242;
  const startCalls = [];
  const freshCalls = [];
  const processOps = {
    startTimeOf(pid) {
      startCalls.push(pid);
      return pid === process.pid ? 100 : null;
    },
    freshStartTimeOf(pid) {
      freshCalls.push(pid);
      return pid === childPid ? 200 : null;
    },
    isAlive: () => true,
    lockHolderAlive: () => true,
  };
  const writes = [];
  const child = /** @type {any} */ (new EventEmitter());
  child.pid = childPid;
  child.kill = () => {};
  child.stdio = [null, null, null, {
    end() { queueMicrotask(() => child.emit('close', 0)); },
  }];
  const processEvents = new EventEmitter();
  /** @type {string[]} */
  let workerArgs;

  const code = await runSuite(['tests/fake.test.js'], {
    tmpdir: () => dir,
    reap: () => {},
    processOps,
    pidNamespace: () => 'darwin-host',
    processEvents,
    env: { PATH: '/usr/bin:/bin' },
    spawn: (_command, args) => {
      workerArgs = args;
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
    writeFile(path, bytes, options) {
      writes.push({ path, bytes });
      writeFileSync(path, bytes, options);
    },
    suiteLease: async (fn, deps) => {
      assert.equal(deps.processOps, processOps);
      return fn();
    },
  });

  const workerOwner = JSON.parse(String(
    writes.find(({ path }) => path.endsWith('.familiar-suite-owner.json.next')).bytes
  ));
  assert.equal(code, 0);
  assert.deepEqual(workerArgs.slice(-5), [process.execPath, '--test', ...reporterArgs({}), 'tests/fake.test.js']);
  assert.deepEqual(startCalls, [process.pid]);
  assert.deepEqual(freshCalls, [childPid]);
  assert.deepEqual(workerOwner, {
    version: 2,
    kind: 'familiar-test-suite',
    pidNamespace: 'darwin-host',
    worker: { pid: childPid, starttime: 200 },
  });
});

test('the worker reports quietly, and writes JUnit only where tools/tt offers a directory', () => {
  const quiet = reporterArgs({});
  assert.equal(quiet.length, 2);
  assert.match(quiet[0], /^--test-reporter=\/.+\/scripts\/quiet-reporter\.mjs$/);
  assert.equal(quiet[1], '--test-reporter-destination=stdout');
  assert.deepEqual(reporterArgs({ TT_JUNIT_DIR: '/tmp/tt-junit-x' }, 4242), [
    ...quiet, '--test-reporter=junit', '--test-reporter-destination=/tmp/tt-junit-x/node-familiar-4242.xml',
  ]);
  // Each runner writes its own file: `just test` runs two partitions under one TT_JUNIT_DIR.
  assert.notEqual(reporterArgs({ TT_JUNIT_DIR: '/d' }, 1).at(-1), reporterArgs({ TT_JUNIT_DIR: '/d' }, 2).at(-1));
});

test('runSuite terminates and settles a spawned worker when fresh identity lookup throws', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'familiar-suite-runner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const identityError = new Error('targeted process read failed');
  let handshakeDestroyed = false;
  let killed = false;
  let settled = false;
  const child = /** @type {any} */ (new EventEmitter());
  child.pid = 4242;
  child.kill = (signal) => {
    assert.equal(signal, 'SIGTERM');
    killed = true;
    queueMicrotask(() => child.emit('close', null));
  };
  child.stdio = [null, null, null, {
    destroy() { handshakeDestroyed = true; },
  }];
  child.once('close', () => { settled = true; });

  await assert.rejects(
    runSuite(['tests/fake.test.js'], {
      tmpdir: () => dir,
      reap: () => {},
      processOps: {
        startTimeOf: () => 100,
        freshStartTimeOf: () => { throw identityError; },
        isAlive: () => true,
        lockHolderAlive: () => true,
      },
      pidNamespace: () => 'darwin-host',
      processEvents: new EventEmitter(),
      spawn: () => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
      suiteLease: async (fn) => fn(),
    }),
    (error) => error === identityError
  );

  assert.equal(handshakeDestroyed, true);
  assert.equal(killed, true);
  assert.equal(settled, true);
});

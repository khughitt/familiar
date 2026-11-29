#!/usr/bin/env node
import {
  lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withLock } from '../src/bus/lock.js';
import { defaultProcessOps } from '../src/bus/proc.js';

const FAKE_TASKS = fileURLToPath(new URL('../tests/fixtures/fake-tasks', import.meta.url));
const QUIET_REPORTER = fileURLToPath(new URL('quiet-reporter.mjs', import.meta.url));
const OWNER = '.familiar-suite-owner.json';
const OWNER_KIND = 'familiar-test-suite';
const SUITE_LEASE = '\0familiar-test-suite';
const STAGING_PREFIX = '.familiar-suite-';
// The longest Unix-socket pathname each platform's sockaddr_un holds, less its NUL.
// Beyond it Node on macOS truncates rather than failing, so a fixture's bind can land
// on its own directory and report EADDRINUSE.
const SOCKET_PATH_MAX = { linux: 107, darwin: 103 };
// What the suite's socket fixtures need beneath the suite root: the deepest today is
// familiar-cli-XXXXXX/scratch-XXXXXX/niri.sock (45 bytes), with room to spare.
const SOCKET_FIXTURE_ROOM = 56;

// The quiet reporter omits passing tests by default. The macOS gate needs their names.
// Under tools/tt, which offers an empty
// TT_JUNIT_DIR, the worker also writes JUnit there so tt records the run's slowest tests.
// The file is named for this runner: `just test` runs two partitions under one tt run, and
// node's junit reporter truncates its destination. tt reads the runner from the `node-` stem.
export function reporterArgs(env = process.env, runner = process.pid) {
  const reporter = env.FAMILIAR_TEST_SHOW_PASSES === '1' ? 'spec' : QUIET_REPORTER;
  const args = [`--test-reporter=${reporter}`, '--test-reporter-destination=stdout'];
  if (env.TT_JUNIT_DIR) {
    args.push('--test-reporter=junit',
      `--test-reporter-destination=${join(env.TT_JUNIT_DIR, `node-familiar-${runner}.xml`)}`);
  }
  return args;
}

const ownerBytes = (pidNamespace, pid, starttime) => Buffer.from(`${JSON.stringify({
  version: 2,
  kind: OWNER_KIND,
  pidNamespace,
  worker: { pid, starttime },
}, null, 2)}\n`);

export function pidNamespaceOf({
  platform = process.platform,
  readlink = readlinkSync,
} = {}) {
  if (platform === 'linux') return readlink('/proc/self/ns/pid');
  if (platform === 'darwin') return 'darwin-host';
  throw new Error(`test runner: unsupported platform ${JSON.stringify(platform)}`);
}

export function acquireSocketLease(name = SUITE_LEASE, { create = createServer } = {}) {
  return new Promise((resolveLease, rejectLease) => {
    const lease = create();
    const onError = (error) => rejectLease(error.code === 'EADDRINUSE'
      ? new Error('test runner: another suite is already running')
      : new Error(`test runner: cannot acquire suite lease: ${error.message}`));
    lease.once('error', onError);
    lease.listen(name, () => {
      lease.off('error', onError);
      resolveLease(lease);
    });
  });
}

const releaseSocketLease = (lease) => new Promise((resolveClose, rejectClose) => {
  lease.close((error) => error ? rejectClose(error) : resolveClose());
});

export async function withSuiteLease(fn, {
  platform = process.platform,
  tmpdir: getTmpdir = tmpdir,
  uid = process.getuid,
  withLock: lock = withLock,
  processOps = defaultProcessOps,
  create = createServer,
  lockOptions = {},
} = {}) {
  if (platform === 'linux') {
    const lease = await acquireSocketLease(SUITE_LEASE, { create });
    try {
      return await fn();
    } finally {
      await releaseSocketLease(lease);
    }
  }
  if (platform === 'darwin') {
    const path = join(getTmpdir(), `familiar-test-suite-${uid()}.lock`);
    let entered = false;
    try {
      return await lock(path, async () => {
        entered = true;
        return fn();
      }, {
        ...lockOptions,
        staleMs: Infinity,
        startTimeOf: processOps.startTimeOf,
        isAlive: processOps.lockHolderAlive,
      });
    } catch (error) {
      if (entered) throw error;
      throw new Error('test runner: could not acquire suite lease', { cause: error });
    }
  }
  throw new Error(`test runner: unsupported platform ${JSON.stringify(platform)}`);
}

// Refuses a temporary root too long for the suite's socket fixtures before anything is
// written, naming the remedy. macOS's per-user TMPDIR under /private/var/folders is one.
export function assertSocketRoom(tempRoot, {
  platform = process.platform, realpath = realpathSync,
} = {}) {
  const max = SOCKET_PATH_MAX[platform];
  if (max === undefined) throw new Error(`test runner: unsupported platform ${JSON.stringify(platform)}`);
  const canonicalTmp = realpath(tempRoot);
  const bytes = Buffer.byteLength(join(canonicalTmp, `${STAGING_PREFIX.slice(1)}XXXXXX`));
  if (bytes > max - SOCKET_FIXTURE_ROOM) {
    throw new Error(`test runner: temporary directory ${canonicalTmp} is too long for the suite's`
      + ` Unix-socket fixtures on ${platform} (suite root ${bytes} bytes, at most`
      + ` ${max - SOCKET_FIXTURE_ROOM}); set TMPDIR to a shorter directory, such as /tmp`);
  }
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join('\0') === keys.slice().sort().join('\0');
}

function ownerIdentity(path, { lstat, realpath, readFile }) {
  const owner = join(path, OWNER);
  let stat;
  try {
    stat = lstat(owner);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`test runner: cannot inspect owner ${owner}: ${error.message}`);
  }
  if (!stat.isFile() || stat.nlink !== 1 || realpath(owner) !== owner) {
    throw new Error(`test runner: unsafe owner ${owner}`);
  }
  let record;
  try {
    record = JSON.parse(readFile(owner, 'utf8'));
  } catch (error) {
    throw new Error(`test runner: malformed owner ${owner}: ${error.message}`);
  }
  if (!exactKeys(record, ['version', 'kind', 'pidNamespace', 'worker'])
      || record.version !== 2 || record.kind !== OWNER_KIND
      || typeof record.pidNamespace !== 'string' || record.pidNamespace === ''
      || !exactKeys(record.worker, ['pid', 'starttime'])
      || !Number.isInteger(record.worker.pid) || record.worker.pid <= 0
      || !Number.isInteger(record.worker.starttime) || record.worker.starttime < 0) {
    throw new Error(`test runner: invalid owner ${owner}`);
  }
  return record;
}

export function reapSuiteRoots(tempRoot, {
  readdir = readdirSync, lstat = lstatSync, realpath = realpathSync,
  readFile = readFileSync, rm = rmSync, isAlive: alive = defaultProcessOps.isAlive,
  pidNamespace = pidNamespaceOf,
} = {}) {
  const canonicalTemp = realpath(tempRoot);
  const currentNamespace = pidNamespace();
  for (const entry of readdir(canonicalTemp, { withFileTypes: true })) {
    const staging = entry.name.startsWith(STAGING_PREFIX);
    if (!staging && !entry.name.startsWith('familiar-suite-')) continue;
    const path = join(canonicalTemp, entry.name);
    if (!entry.isDirectory()) {
      if (entry.isSymbolicLink()) throw new Error(`test runner: unsafe suite root ${path}`);
      continue;
    }
    if (realpath(path) !== path) throw new Error(`test runner: unsafe suite root ${path}`);
    if (staging) {
      rm(path, { recursive: true, force: true });
      continue;
    }
    const owner = ownerIdentity(path, { lstat, realpath, readFile });
    if (owner && owner.pidNamespace === currentNamespace
        && !alive(owner.worker.pid, { starttime: owner.worker.starttime })) {
      rm(path, { recursive: true, force: true });
    }
  }
}

export function testInventory(root = process.cwd()) {
  const files = readdirSync(join(root, 'tests'))
    .filter((name) => name.endsWith('.test.js')).sort()
    .map((name) => `tests/${name}`);
  for (const integration of readdirSync(join(root, 'integrations'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    files.push(...readdirSync(join(root, 'integrations', integration))
      .filter((name) => name.endsWith('.test.mjs')).sort()
      .map((name) => `integrations/${integration}/${name}`));
  }
  return files;
}

export function testFiles(root = process.cwd(), mode = 'fast') {
  if (!['fast', 'slow'].includes(mode)) throw new Error(`unknown test mode: ${mode}`);
  return testInventory(root).filter((name) =>
    mode === 'slow' ? name.endsWith('.slow.test.js') || name.endsWith('.slow.test.mjs')
      : !name.endsWith('.slow.test.js') && !name.endsWith('.slow.test.mjs'));
}

export function focusedTestFiles(root, args) {
  if (args.length === 0) throw new Error('select at least one test file');
  const inventory = new Set(testInventory(root));
  const selected = new Set();
  for (const arg of args) {
    const file = relative(resolve(root), resolve(root, arg));
    if (arg.startsWith('-') || !inventory.has(file)) {
      throw new Error(`not a discovered test file: ${arg}`);
    }
    if (selected.has(file)) throw new Error(`duplicate test file: ${arg}`);
    selected.add(file);
  }
  return [...selected];
}

export async function runSuite(files, {
  tmpdir: getTmpdir = tmpdir, mkdtemp = mkdtempSync, spawn: spawnChild = spawn,
  rm = rmSync, realpath = realpathSync, rename = renameSync, reap = reapSuiteRoots,
  processOps = defaultProcessOps, writeFile = writeFileSync, processEvents = process,
  readdir = readdirSync, lstat = lstatSync, readFile = readFileSync,
  pidNamespace = pidNamespaceOf, pid = process.pid, suiteLease = withSuiteLease,
  env = process.env,
} = {}) {
  if (files.length === 0) throw new Error('no test files selected');
  return suiteLease(async () => {
    const handlers = new Map();
    let staging;
    let scratch;
    try {
      const canonicalTmp = realpath(getTmpdir());
      reap(canonicalTmp, {
        readdir, lstat, realpath, readFile, rm,
        isAlive: processOps.isAlive, pidNamespace,
      });
      const namespace = pidNamespace();
      const parentStarttime = processOps.startTimeOf(pid);
      if (!Number.isInteger(parentStarttime)) {
        throw new Error(`test runner: cannot identify runner ${pid}`);
      }
      staging = mkdtemp(join(canonicalTmp, STAGING_PREFIX));
      writeFile(join(staging, OWNER), ownerBytes(namespace, pid, parentStarttime), { flag: 'wx' });
      scratch = join(canonicalTmp, basename(staging).slice(1));
      rename(staging, scratch);
      staging = undefined;

      const child = spawnChild('/bin/sh', [
        '-c', 'read -r ready <&3 || exit 1; exec 3<&-; exec "$@"', 'familiar-test-worker',
        process.execPath, '--test', ...reporterArgs(env, pid), ...files,
      ], {
        stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
        // Imported subjects spawn subprocesses too; contain the whole worker.
        env: {
          PATH: `${FAKE_TASKS}:${env.PATH ?? ''}`, HOME: scratch, TMPDIR: scratch,
          GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
          GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
        },
      });
      const spawned = new Promise((resolveSpawn, rejectSpawn) => {
        child.once('spawn', resolveSpawn);
        child.once('error', rejectSpawn);
      });
      const closed = new Promise((resolveClose, rejectClose) => {
        child.once('error', rejectClose);
        child.once('close', (code) => resolveClose(code ?? 1));
      });
      closed.catch(() => {});
      await spawned;
      try {
        const starttime = processOps.freshStartTimeOf(child.pid);
        if (!Number.isInteger(starttime)) {
          throw new Error(`test runner: cannot identify worker ${child.pid}`);
        }
        const nextOwner = join(scratch, `${OWNER}.next`);
        writeFile(nextOwner, ownerBytes(namespace, child.pid, starttime), { flag: 'wx' });
        rename(nextOwner, join(scratch, OWNER));
        for (const signal of ['SIGINT', 'SIGTERM']) {
          const handler = () => child.kill(signal);
          handlers.set(signal, handler);
          processEvents.on(signal, handler);
        }
        child.stdio[3].end('ready\n');
      } catch (error) {
        try { child.stdio[3].destroy(); } catch {}
        try { child.kill('SIGTERM'); } catch {}
        await closed.catch(() => {});
        throw error;
      }
      return await closed;
    } finally {
      for (const [signal, handler] of handlers) processEvents.off(signal, handler);
      if (scratch) rm(scratch, { recursive: true, force: true });
      if (staging) rm(staging, { recursive: true, force: true });
    }
  }, { processOps });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [mode = 'fast', ...extra] = process.argv.slice(2);
  if (mode !== 'one' && extra.length) {
    throw new Error('usage: test-runner.mjs [fast | slow | one <file>...]');
  }
  const files = mode === 'one' ? focusedTestFiles(process.cwd(), extra) : testFiles(process.cwd(), mode);
  assertSocketRoom(tmpdir());
  process.exitCode = await runSuite(files);
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { installedDirectory, shellQuote, setupDocument } from '../../src/install/setup.js';
import { adapterFor, validateSubscribers, budgetFor, checkBudget } from 'relay';

const bin = realpathSync(new URL('../../bin/familiar', import.meta.url));
test('shellQuote preserves spaces and single quotes', () => {
  assert.equal(shellQuote("/tmp/Familiar's Build/bin/familiar"), "'/tmp/Familiar'\\''s Build/bin/familiar'");
});
test('Claude setup contains only the status line', () => {
  assert.deepEqual(setupDocument('claude-code', bin), { statusLine: {
    type: 'command', command: `${shellQuote(bin)} statusline`, refreshInterval: 5,
  } });
});
test('relay setup lists where familiar is installed and its node, then the system directories, once each', () => {
  const list = (options) => setupDocument('relay', bin, options).searchPath;
  assert.deepEqual(list({ installedDir: '/i/bin', nodePath: '/n/bin/node' }), ['/i/bin', '/n/bin', '/usr/local/bin', '/usr/bin', '/bin']);
  assert.deepEqual(list({ installedDir: '/usr/bin', nodePath: '/usr/bin/node' }), ['/usr/bin', '/usr/local/bin', '/bin']);
  assert.deepEqual(list().slice(0, 2), [dirname(bin), dirname(process.execPath)]);
  const document = setupDocument('relay', bin);
  assert.equal(document.schema, 3);
  assert.deepEqual(validateSubscribers(document).searchPath, document.searchPath);
});
test('familiar is installed where a PATH directory other than its checkout holds a link to the launcher', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'familiar-installed-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = (name) => { mkdirSync(join(root, name)); return join(root, name); };
  const launcher = join(dir('checkout'), 'familiar'), other = join(dir('other-checkout'), 'familiar');
  for (const file of [launcher, other]) writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
  const installed = dir('installed'), later = dir('later'), elsewhere = dir('elsewhere');
  for (const at of [installed, later]) symlinkSync(launcher, join(at, 'familiar'));
  symlinkSync(other, join(elsewhere, 'familiar'));
  symlinkSync(dirname(launcher), join(root, 'alias'));
  const found = (...entries) => installedDirectory(launcher, entries.join(':'));
  assert.equal(found('/usr/bin', join(root, 'absent'), installed, later), installed);
  // Not the checkout itself or an alias of it, not another familiar, not an entry relay would refuse.
  for (const entry of [dirname(launcher), join(root, 'alias'), elsewhere, `${installed}/`, relative(process.cwd(), installed), '', '/usr/bin']) {
    assert.equal(found(entry), dirname(launcher), entry);
    assert.equal(found(entry, later), later, entry);
  }
  assert.equal(installedDirectory(launcher, undefined), dirname(launcher));
});
test('setup observers fit the relay installer budgets', () => {
  const document = setupDocument('relay', bin);
  const config = validateSubscribers(document);
  for (const observer of config.subscribers) {
    assert.equal(observer.registry, 'snapshot');
    assert.deepEqual(observer.argv, ['familiar', 'observe']);
  }
  for (const harness of ['claude-code', 'codex']) {
    for (const [nativeEvent, { kind }] of Object.entries(adapterFor(harness).hookEvents)) {
      const outerMs = nativeEvent === 'SessionEnd' ? (harness === 'claude-code' ? 60000 : 3000) : undefined;
      const observers = checkBudget(config, budgetFor({ harness, nativeEvent, outerMs }), { harness, kind, nativeEvent });
      if ((harness === 'codex' && nativeEvent === 'SessionEnd')
        || ['after-tool', 'tool-error', 'model-change', 'compact-start', 'compact-end'].includes(kind)
        || (harness === 'claude-code' && ['child-start', 'child-stop'].includes(kind))) {
        assert.deepEqual(observers, [], `${harness} ${nativeEvent}`);
      } else {
        assert.equal(observers.length, 1, `${harness} ${nativeEvent}`);
      }
    }
  }
  assert.deepEqual(checkBudget(config, budgetFor({ outerMs: 30000 }), { kind: 'reconcile' }).map(({ name }) => name), ['familiar']);
  assert.deepEqual(config.subscribers[0].privateFields, [{ nativeEvent: 'Stop', fields: ['backgroundTasks'] }]);
});
test('relay setup includes the agy observer, and it fits every agy event budget', () => {
  const document = setupDocument('relay', bin);
  assert.deepEqual(document.subscribers.filter(({ harnesses }) => harnesses.includes('agy')).map(({ name }) => name), ['familiar-agy']);
  const agy = document.subscribers.find(({ name }) => name === 'familiar-agy');
  assert.deepEqual(agy, {
    name: 'familiar-agy', role: 'observer', registry: 'snapshot', harnesses: ['agy'],
    kinds: ['session-start', 'before-tool', 'turn-end'], argv: ['familiar', 'observe'], timeoutMs: 2000,
  });
  // Every agy event relay maps reaches familiar, and nothing familiar asks for is unmapped.
  const mapped = Object.values(adapterFor('agy').events).map(({ kind }) => kind);
  assert.deepEqual([...agy.kinds].sort(), [...mapped].sort());
  const config = validateSubscribers(document);
  for (const [nativeEvent, { kind }] of Object.entries(adapterFor('agy').events)) {
    const harness = 'agy';
    assert.deepEqual(checkBudget(config, budgetFor({ harness, nativeEvent }), { harness, kind }).map(({ name }) => name), ['familiar-agy'], nativeEvent);
  }
  // The limits docs/install.md gives for agy's before-tool hook.
  const beforeTool = (document, outerMs) => checkBudget(validateSubscribers(document),
    budgetFor({ harness: 'agy', nativeEvent: 'PreToolUse', outerMs }), { harness: 'agy', kind: 'before-tool' }).length;
  const guarded = (timeoutMs) => ({ ...document, subscribers: [...document.subscribers,
    { name: 'guard', role: 'guard', harnesses: ['agy'], kinds: ['before-tool'], argv: ['guard'], timeoutMs }] });
  assert.throws(() => beforeTool(document, 10222), /fit inside 10222 ms/);
  assert.equal(beforeTool(document, 10223), 1);
  assert.equal(beforeTool(guarded(7750)), 2);
  assert.throws(() => beforeTool(guarded(7751)), /fit inside 30000 ms/);
});

test('relay setup includes the pi observer, and it is the largest that fits every pi event budget', () => {
  const document = setupDocument('relay', bin);
  assert.deepEqual(document.subscribers.filter(({ harnesses }) => harnesses.includes('pi')), [{
    name: 'familiar-pi', role: 'observer', registry: 'snapshot', harnesses: ['pi'],
    kinds: ['session-start', 'activity', 'idle', 'turn-end', 'turn-error', 'session-end'],
    argv: ['familiar', 'observe'], timeoutMs: 584,
  }]);
  const harness = 'pi';
  const observers = (document, nativeEvent) => checkBudget(validateSubscribers(document),
    budgetFor({ harness, nativeEvent }), { harness, kind: adapterFor(harness).events[nativeEvent].kind }).map(({ name }) => name);
  const slower = { ...document, subscribers: document.subscribers.map((observer) => (
    observer.name === 'familiar-pi' ? { ...observer, timeoutMs: observer.timeoutMs + 1 } : observer)) };
  // Every pi event relay maps reaches familiar, once.
  for (const nativeEvent of Object.keys(adapterFor(harness).events)) {
    assert.deepEqual(observers(document, nativeEvent), ['familiar-pi'], nativeEvent);
    assert.throws(() => observers(slower, nativeEvent), /fit inside 5000 ms/, nativeEvent);
  }
});

test('codex and unknown setup targets are rejected', () => {
  for (const target of ['codex', 'cursor']) assert.throws(() => setupDocument(target, bin), /unknown setup target/);
});

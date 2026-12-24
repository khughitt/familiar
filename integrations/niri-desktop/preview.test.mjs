import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { EPISODE_KINDS } from '../../src/attention/kinds.js';
import { USAGE, parsePreviewArgs, previewRequest } from './preview.mjs';

/**
 * What these tests use of preview.js. It is a QML library, so the type check cannot read it.
 *
 * @typedef {object} PreviewLibrary
 * @property {(text: unknown) => {request: any, error: string | null}} parseRequest
 */

/** @returns {PreviewLibrary} */
function loadLibrary() {
  const path = fileURLToPath(new URL('./preview.js', import.meta.url));
  const source = readFileSync(path, 'utf8').replace(/^\s*\.pragma\s+library\s*$/m, '');
  const context = /** @type {any} */ ({});
  vm.runInNewContext(source, context);
  return context;
}

const P = loadLibrary();
const plain = (value) => JSON.parse(JSON.stringify(value));
const here = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');
const ASSETS = Object.fromEntries(['idle', 'working', 'needs-input', 'needs-approval', 'error', 'done']
  .map((pose) => [pose, { terminal: `/art/${pose}.png`, rows: 4 }]));
const resolved = (output) => ({ output, theme: 'cats', assets: ASSETS });

test('the arguments name a member and default to every kind at full motion', () => {
  assert.deepEqual(parsePreviewArgs(['--member', 'ginger']), {
    member: 'ginger', theme: null, kinds: ['error', 'needs-approval', 'needs-input', 'completion'],
    choreographies: [], motion: 'full', style: 'plain', output: null, loop: false,
  });
  assert.deepEqual(parsePreviewArgs(['--member', 'fern', '--theme', 'houseplants', '--kind', 'completion', '--kind', 'error',
    '--choreography', 'peek', '--choreography', 'fade', '--motion', 'reduced', '--style', 'lively', '--output', 'DP-1', '--loop']), {
    member: 'fern', theme: 'houseplants', kinds: ['completion', 'error'],
    choreographies: ['peek', 'fade'], motion: 'reduced', style: 'lively', output: 'DP-1', loop: true,
  });
  // The default covers each kind the popup can play, once.
  assert.deepEqual([...parsePreviewArgs(['--member', 'ginger']).kinds].sort(), [...EPISODE_KINDS].sort());
});

test('the arguments are refused with one reason', () => {
  const cases = [
    [[], '--member is required'],
    [['--member', 'ginger', 'extra'], 'unexpected argument "extra"'],
    [['--member', 'ginger', '--kind', 'idle'], '--kind must be one of needs-input, needs-approval, error, completion'],
    [['--member', 'ginger', '--kind', 'error', '--kind', 'error'], '--kind error is given twice'],
    [['--member', 'ginger', '--choreography', 'peek', '--choreography', 'peek'], '--choreography peek is given twice'],
    [['--member', 'ginger', '--choreography'], '--choreography needs a value'],
    [['--member', 'ginger', '--motion', 'off'], '--motion must be full or reduced'],
    [['--member', 'ginger', '--style', 'bouncy'], '--style must be plain or lively'],
    [['--member', 'ginger', '--style', 'plain', '--style', 'lively'], '--style is given twice'],
    [['--member', 'ginger', '--member', 'tuxedo'], '--member is given twice'],
    [['--member', 'ginger', '--output', ''], '--output needs a value'],
    [['--member'], '--member needs a value'],
    [['--member', 'ginger', '--speed', '2'], 'unknown option "--speed"'],
    [['--member', 'ginger', '--loop=yes'], '--loop takes no value'],
  ];
  for (const [argv, reason] of cases) assert.throws(() => parsePreviewArgs(argv), { message: reason }, argv.join(' '));
});

test('usage names every option the parser takes', () => {
  const [synopsis, described] = [USAGE.slice(0, USAGE.indexOf('\n\n')), USAGE.slice(USAGE.lastIndexOf('\n\n'))];
  for (const option of ['--member', '--theme', '--kind', '--choreography', '--motion', '--style', '--output', '--loop']) {
    assert.ok(synopsis.includes(option), `synopsis: ${option}`);
    assert.match(described, new RegExp(`^  ${option}\\b`, 'm'), `description: ${option}`);
  }
});

test('a request holds one moment per kind, in order, with that kind\'s own art', () => {
  const options = parsePreviewArgs(['--member', 'ginger', '--kind', 'completion', '--kind', 'error']);
  assert.deepEqual(previewRequest(options, resolved('DP-1')), {
    output: 'DP-1', loop: false, moments: [
      { label: 'completion', sprite: '/art/done.png', kind: 'completion', motionPolicy: 'full', style: 'plain', choreography: null },
      { label: 'error', sprite: '/art/error.png', kind: 'error', motionPolicy: 'full', style: 'plain', choreography: null },
    ],
  });
});

test('a named choreography plays for every kind, labelled with both', () => {
  const options = parsePreviewArgs(['--member', 'ginger', '--kind', 'needs-approval', '--choreography', 'fall-and-land',
    '--motion', 'reduced', '--loop']);
  assert.deepEqual(previewRequest(options, resolved('HDMI-A-1')), {
    output: 'HDMI-A-1', loop: true, moments: [{
      label: 'needs-approval as fall-and-land', sprite: '/art/needs-approval.png',
      kind: 'needs-approval', motionPolicy: 'reduced', style: 'plain', choreography: 'fall-and-land',
    }],
  });
});

test('missing art stops the request, never another pose\'s image', () => {
  const options = parsePreviewArgs(['--member', 'ginger', '--kind', 'needs-input', '--kind', 'completion']);
  for (const done of [undefined, {}, { terminal: null }]) {
    assert.throws(() => previewRequest(options, { output: 'DP-1', theme: 'cats', assets: { ...ASSETS, done } }),
      { message: 'member "ginger" of theme "cats" has no done art' });
  }
});

test('the style asked for is every moment\'s, and plain when none is', () => {
  const styles = (...argv) => previewRequest(parsePreviewArgs(['--member', 'ginger', ...argv]), resolved('DP-1'))
    .moments.map((moment) => moment.style);
  assert.deepEqual(styles('--style', 'lively'), ['lively', 'lively', 'lively', 'lively']);
  assert.deepEqual(styles('--kind', 'error'), ['plain']);
});

test('several named choreographies play for each kind in turn, so one pose is compared back to back', () => {
  const options = parsePreviewArgs(['--member', 'ginger', '--kind', 'error', '--kind', 'completion',
    '--choreography', 'peek', '--choreography', 'fade']);
  assert.deepEqual(previewRequest(options, resolved('DP-1')).moments.map((moment) => [moment.label, moment.sprite, moment.choreography]), [
    ['error as peek', '/art/error.png', 'peek'], ['error as fade', '/art/error.png', 'fade'],
    ['completion as peek', '/art/done.png', 'peek'], ['completion as fade', '/art/done.png', 'fade'],
  ]);
});

test('the shell accepts exactly what the launcher writes', () => {
  for (const argv of [['--member', 'ginger'], ['--member', 'ginger', '--choreography', 'peek', '--loop', '--motion', 'reduced'],
    ['--member', 'ginger', '--kind', 'error', '--choreography', 'peek', '--choreography', 'fade'],
    ['--member', 'ginger', '--style', 'lively']]) {
    const request = previewRequest(parsePreviewArgs(argv), resolved('DP-1'));
    assert.deepEqual(plain(P.parseRequest(JSON.stringify(request))), { request, error: null });
  }
});

test('the shell refuses a missing or malformed request', () => {
  const moment = { label: 'error', sprite: '/art/error.png', kind: 'error', motionPolicy: 'full', style: 'plain', choreography: null };
  const request = { output: 'DP-1', loop: false, moments: [moment] };
  const refusal = (value) => P.parseRequest(typeof value === 'string' || value === null ? value : JSON.stringify(value)).error;
  assert.equal(refusal(null), 'FAMILIAR_POPUP_PREVIEW is not set: run bin/familiar-popup-preview');
  assert.equal(refusal(''), 'FAMILIAR_POPUP_PREVIEW is not set: run bin/familiar-popup-preview');
  assert.equal(refusal('{'), 'preview request: invalid json');
  const cases = [
    [[request], 'expected output, loop and moments'],
    [{ ...request, extra: 1 }, 'expected output, loop and moments'],
    [{ ...request, output: '' }, 'output must be a name'],
    [{ ...request, loop: 'no' }, 'loop must be true or false'],
    [{ ...request, moments: [] }, 'moments must be a non-empty list'],
    [{ ...request, moments: [null] }, 'moment 1 must hold label, sprite, kind, motionPolicy, style and choreography'],
    [{ ...request, moments: [moment, { ...moment, sprite: undefined }] }, 'moment 2 must hold label, sprite, kind, motionPolicy, style and choreography'],
    [{ ...request, moments: [{ ...moment, sprite: 'art/error.png' }] }, 'moment 1 needs an absolute sprite path'],
    [{ ...request, moments: [{ ...moment, label: '' }] }, 'moment 1 needs a label, a kind, a motion policy and a style'],
    [{ ...request, moments: [{ ...moment, kind: 3 }] }, 'moment 1 needs a label, a kind, a motion policy and a style'],
    [{ ...request, moments: [{ ...moment, style: '' }] }, 'moment 1 needs a label, a kind, a motion policy and a style'],
    [{ ...request, moments: [{ ...moment, choreography: '' }] }, 'moment 1 names an empty choreography'],
  ];
  for (const [value, reason] of cases) assert.equal(refusal(value), `preview request: ${reason}`);
});

// The QML runs only under Quickshell; its wiring is held here statically, as shell.qml's is.
test('the preview plays through the popup\'s overlay and reads no attention state', () => {
  const qml = here('./preview.qml');
  assert.match(qml, /Overlay \{\s+id: overlay/);
  assert.match(qml, /Preview\.parseRequest\(Quickshell\.env\("FAMILIAR_POPUP_PREVIEW"\)\)/);
  // A moment without a named choreography plays its kind's own, by its policy and style.
  assert.ok(qml.includes('Choreography.choreographyFor(moment.kind, moment.motionPolicy, moment.style)'));
  for (const absent of ['attention', 'Process {', 'FileView', 'familiar"']) assert.equal(qml.includes(absent), false, absent);
  // Each moment has the table's budget, since the stage itself never times out.
  const play = qml.slice(qml.indexOf('function playNext()'), qml.indexOf('Overlay {'));
  const budgeted = play.indexOf('watchdog.interval = budget.ms');
  assert.ok(budgeted !== -1 && budgeted < play.indexOf('watchdog.restart()'), 'the budget is set before the watchdog starts');
  assert.ok(play.indexOf('watchdog.restart()') < play.indexOf('overlay.stage.play('), 'the watchdog runs before the moment starts');
  assert.match(qml, /Qt\.exit\(1\)/);
  assert.match(qml, /Qt\.exit\(0\)/);
});

test('the preview moves on when a moment finishes, stops at the first that fails, and ends unless it loops', () => {
  const qml = here('./preview.qml');
  // A finished moment stops its watchdog and, after the pause, plays the next.
  assert.match(qml, /function onFinished\(\) \{\s+watchdog\.stop\(\);\s+pause\.start\(\);\s+\}/);
  assert.match(qml, /Timer \{\s+id: pause\s+interval: \d+\s+onTriggered: root\.playNext\(\)\s+\}/);
  // A failed one is refused at once, by its label, not left for the watchdog.
  assert.ok(qml.includes('function onFailed(message) { root.refuse(root.request.moments[root.position].label + ": " + message); }'));
  assert.match(qml, /function refuse\(message\) \{\s+watchdog\.stop\(\);\s+pause\.stop\(\);\s+overlay\.stage\.stop\(\);\s+say\(message\);\s+Qt\.exit\(1\);\s+\}/);
  // Past the last moment the preview exits 0, and only a looping request starts over.
  assert.match(qml, /if \(position >= request\.moments\.length\) \{\s+if \(!request\.loop\) \{\s+Qt\.exit\(0\);\s+return;\s+\}\s+position = 0;\s+\}/);
});

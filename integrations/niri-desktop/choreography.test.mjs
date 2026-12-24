import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { EPISODE_KINDS } from '../../src/attention/kinds.js';

/**
 * What these tests use of choreography.js. It is a QML library, so the type check cannot read it.
 *
 * @typedef {{pose: {height: number, x: number, y: number, rotation: number, opacity: number}}
 *   | {ms: number, tweens: {property: string, to: number, easing: string}[]}
 *   | {hold: number}} PlannedStep
 * @typedef {object} Choreography
 * @property {Record<string, object[]>} CHOREOGRAPHIES
 * @property {(kind: string, motionPolicy: string) => {name: string | null, error: string | null}} choreographyFor
 * @property {(name: string) => {ms: number | null, error: string | null}} durationOf
 * @property {(name: string) => {ms: number | null, error: string | null}} budgetFor
 * @property {(name: string, stage: object) => {steps: PlannedStep[] | null, error: string | null}} plan
 * @property {(label: string, steps: any, stage: object) => {steps: PlannedStep[] | null, error: string | null}} planSteps
 */

/** @returns {Choreography} */
function loadChoreography() {
  const path = fileURLToPath(new URL('./choreography.js', import.meta.url));
  const source = readFileSync(path, 'utf8').replace(/^\s*\.pragma\s+library\s*$/m, '');
  const context = /** @type {any} */ ({});
  vm.runInNewContext(source, context);
  return context;
}

const C = loadChoreography();
const plain = (value) => JSON.parse(JSON.stringify(value));

// An ultrawide output and the cats' ginger error sprite.
const ASPECT = 440 / 516;
const STAGE = { width: 3440, height: 1440, aspect: ASPECT };
const LARGE = 1296;
const SMALL = 648;
const centred = (height) => (3440 - height * ASPECT) / 2;
const steps = (name, stage = STAGE) => {
  const planned = C.plan(name, stage);
  assert.equal(planned.error, null);
  return plain(planned.steps);
};

const slidePeek = (hold) => [
  { pose: { height: SMALL, x: centred(SMALL), y: 1440, rotation: 0, opacity: 1 } },
  { ms: 250, tweens: [{ property: 'y', to: 1440 - SMALL * 0.70, easing: 'OutCubic' }] },
  { hold },
  { ms: 250, tweens: [{ property: 'y', to: 1440, easing: 'InCubic' }] },
];
const fadePeek = (hold) => [
  { pose: { height: SMALL, x: centred(SMALL), y: 1440 - SMALL * 0.70, rotation: 0, opacity: 0 } },
  { ms: 200, tweens: [{ property: 'opacity', to: 1, easing: 'InOutQuad' }] },
  { hold },
  { ms: 200, tweens: [{ property: 'opacity', to: 0, easing: 'InOutQuad' }] },
];

test('every kind selects a choreography that plans, under each policy that draws', () => {
  for (const policy of ['full', 'reduced']) {
    for (const kind of EPISODE_KINDS) {
      const chosen = C.choreographyFor(kind, policy);
      assert.equal(chosen.error, null, `${kind} under ${policy}`);
      assert.equal(C.plan(chosen.name, STAGE).error, null, chosen.name);
    }
  }
  assert.deepEqual(
    EPISODE_KINDS.map((kind) => [C.choreographyFor(kind, 'full').name, C.choreographyFor(kind, 'reduced').name]),
    [['peek', 'fade'], ['peek', 'fade'], ['fall-and-peek', 'fade-twice'], ['peek', 'fade']]);
});

test('selection refuses a policy that draws nothing and an unknown kind', () => {
  assert.deepEqual(plain(C.choreographyFor('error', 'off')),
    { name: null, error: 'no choreography for kind "error" under motion "off"' });
  assert.deepEqual(plain(C.choreographyFor('idle', 'full')),
    { name: null, error: 'no choreography for kind "idle" under motion "full"' });
  // An inherited property is not an entry of the table.
  assert.notEqual(C.choreographyFor('toString', 'full').error, null);
  assert.notEqual(C.choreographyFor('error', 'constructor').error, null);
});

test('a request or a finished turn slides up to a peek, holds and leaves', () => {
  assert.deepEqual(steps('peek'), slidePeek(700));
});

test('an error falls tilted through the stage, then peeks', () => {
  assert.deepEqual(steps('fall-and-peek'), [
    { pose: { height: LARGE, x: centred(LARGE), y: -LARGE, rotation: 8, opacity: 1 } },
    { ms: 1100, tweens: [{ property: 'y', to: 1440, easing: 'InQuad' }] },
    { hold: 180 },
    ...slidePeek(450),
  ]);
});

test('reduced motion fades in place', () => {
  assert.deepEqual(steps('fade'), fadePeek(700));
  assert.deepEqual(steps('fade-twice'), [
    { pose: { height: LARGE, x: centred(LARGE), y: (1440 - LARGE) / 2, rotation: 0, opacity: 0 } },
    { ms: 200, tweens: [{ property: 'opacity', to: 1, easing: 'InOutQuad' }] },
    { hold: 700 },
    { ms: 200, tweens: [{ property: 'opacity', to: 0, easing: 'InOutQuad' }] },
    ...fadePeek(450),
  ]);
});

test('no reduced choreography moves, turns or resizes the sprite while it shows', () => {
  for (const kind of EPISODE_KINDS) {
    const name = C.choreographyFor(kind, 'reduced').name;
    for (const step of steps(name)) {
      if ('tweens' in step) assert.deepEqual(step.tweens.map((tween) => tween.property), ['opacity'], name);
      if ('pose' in step) assert.deepEqual([step.pose.rotation, step.pose.opacity], [0, 0], name);
    }
  }
});

test('the sprite is sized by the narrower of the stage height and width', () => {
  const portrait = { width: 1080, height: 1920, aspect: ASPECT };
  const [first] = steps('fall-and-peek', portrait);
  assert.ok('pose' in first);
  assert.equal(first.pose.height, 1080 * 0.55);
  assert.equal(first.pose.x, (1080 - 1080 * 0.55 * ASPECT) / 2);
});

test('a choreography lasts the sum of its steps, and its budget adds the startup margin', () => {
  assert.deepEqual(Object.keys(C.CHOREOGRAPHIES).sort().map((name) => [name, C.durationOf(name).ms]), [
    ['fade', 1100], ['fade-twice', 1950], ['fall-and-peek', 2230], ['peek', 1200],
  ]);
  // The longest keeps the lifecycle budget it had before budgets were derived.
  assert.deepEqual(plain(C.budgetFor('fall-and-peek')), { ms: 6000, error: null });
  assert.deepEqual(plain(C.budgetFor('peek')), { ms: 4970, error: null });
});

test('an unknown choreography is refused by name, never replaced', () => {
  const error = 'choreography "tumble": unknown';
  assert.deepEqual(plain(C.plan('tumble', STAGE)), { steps: null, error });
  assert.deepEqual(plain(C.durationOf('tumble')), { ms: null, error });
  assert.deepEqual(plain(C.budgetFor('tumble')), { ms: null, error });
  assert.notEqual(C.plan('toString', STAGE).error, null);
});

test('a stage without a size or a sprite without an aspect is refused', () => {
  for (const stage of [{ width: 0, height: 1440, aspect: 1 }, { width: 3440, height: -1, aspect: 1 },
    { width: 3440, height: 1440, aspect: 0 }, { width: 3440, height: 1440, aspect: NaN },
    { width: 3440, height: 1440 }, null]) {
    assert.deepEqual(plain(C.plan('peek', stage)),
      { steps: null, error: 'choreography "peek": the stage needs a positive width, height and sprite aspect' });
  }
});

test('a malformed step is refused with its position', () => {
  const pose = { pose: { size: 'small', y: 'below', rotation: 0, opacity: 1 } };
  const move = { effect: 'move', to: 'peek', easing: 'OutCubic' };
  const refusal = (list) => C.planSteps('draft', list, STAGE).error;
  const cases = [
    [[], 'must begin with a pose'],
    [[{ hold: 100 }], 'must begin with a pose'],
    ['peek', 'must begin with a pose'],
    [[pose, { hold: 100, ms: 100 }], 'step 2 must be a pose, a hold, or effects with ms'],
    [[pose, null], 'step 2 must be a pose, a hold, or effects with ms'],
    [[pose, { effects: [move] }], 'step 2 must be a pose, a hold, or effects with ms'],
    [[pose, { hold: 0 }], 'step 2 holds for an invalid duration'],
    [[pose, { hold: 1.5 }], 'step 2 holds for an invalid duration'],
    [[pose, { ms: 0, effects: [move] }], 'step 2 runs for an invalid duration'],
    [[pose, { ms: 100, effects: [] }], 'step 2 has no effects'],
    [[pose, { ms: 100, effects: [{ ...move, effect: 'spin' }] }], 'step 2 has an unknown effect "spin"'],
    [[pose, { ms: 100, effects: [{ ...move, effect: 'toString' }] }], 'step 2 has an unknown effect "toString"'],
    [[pose, { ms: 100, effects: [{ ...move, easing: 'OutElastic' }] }], 'step 2 has an unknown easing "OutElastic"'],
    [[pose, { ms: 100, effects: [{ ...move, to: 'ceiling' }] }], 'step 2 moves to an unknown anchor "ceiling"'],
    [[pose, { ms: 100, effects: [{ ...move, to: 40 }] }], 'step 2 moves to an unknown anchor "40"'],
    [[pose, { ms: 100, effects: [{ effect: 'fade', to: 2, easing: 'InOutQuad' }] }], 'step 2 fades to an opacity outside 0 to 1'],
    [[pose, { ms: 100, effects: [{ effect: 'fade', to: 'peek', easing: 'InOutQuad' }] }], 'step 2 fades to an opacity outside 0 to 1'],
    [[pose, { ms: 100, effects: [move, { ...move, to: 'below' }] }], 'step 2 has two effects on "y"'],
    [[pose, { ms: 100, effects: [{ ...move, speed: 2 }] }], 'step 2 has an effect with unexpected fields'],
    [[{ pose: { ...pose.pose, size: 'huge' } }], 'step 1 poses at an unknown size "huge"'],
    [[{ pose: { ...pose.pose, y: 'ceiling' } }], 'step 1 poses at an unknown anchor "ceiling"'],
    [[{ pose: { ...pose.pose, rotation: '8' } }], 'step 1 poses with an invalid rotation'],
    [[{ pose: { ...pose.pose, opacity: -0.1 } }], 'step 1 poses with an opacity outside 0 to 1'],
    [[{ pose: { size: 'small', y: 'below', rotation: 0 } }], 'step 1 must pose size, y, rotation and opacity, and nothing else'],
    [[{ pose: { ...pose.pose, x: 3 } }], 'step 1 must pose size, y, rotation and opacity, and nothing else'],
  ];
  for (const [list, message] of cases) assert.equal(refusal(list), `choreography "draft": ${message}`);
});

test('effects in one step run together, and an anchor follows the latest pose', () => {
  const planned = C.planSteps('draft', [
    { pose: { size: 'large', y: 'above', rotation: 8, opacity: 0 } },
    { ms: 300, effects: [{ effect: 'move', to: 'middle', easing: 'InQuad' }, { effect: 'fade', to: 1, easing: 'InOutQuad' }] },
    { pose: { size: 'small', y: 'below', rotation: 0, opacity: 1 } },
    { ms: 100, effects: [{ effect: 'move', to: 'above', easing: 'OutCubic' }] },
  ], STAGE);
  assert.equal(planned.error, null);
  assert.deepEqual(plain(planned.steps[1]), { ms: 300, tweens: [
    { property: 'y', to: (1440 - LARGE) / 2, easing: 'InQuad' },
    { property: 'opacity', to: 1, easing: 'InOutQuad' },
  ] });
  assert.deepEqual(plain(planned.steps[3].tweens), [{ property: 'y', to: -SMALL, easing: 'OutCubic' }]);
});

test('the table is not altered by planning', () => {
  const before = JSON.stringify(C.CHOREOGRAPHIES);
  for (const name of Object.keys(C.CHOREOGRAPHIES)) C.plan(name, STAGE);
  assert.equal(JSON.stringify(C.CHOREOGRAPHIES), before);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { EPISODE_KINDS, POPUP_STYLES } from '../../src/attention/kinds.js';

/**
 * What these tests use of choreography.js. It is a QML library, so the type check cannot read it.
 *
 * @typedef {{pose: {height: number, x: number, y: number, rotation: number, opacity: number, squash: number, sway: number}}
 *   | {ms: number, tweens: {property: string, to: number, easing: string}[]}
 *   | {hold: number}} PlannedStep
 * @typedef {object} Choreography
 * @property {Record<string, object[]>} CHOREOGRAPHIES
 * @property {Record<string, object>} SELECTION
 * @property {(kind: string, motionPolicy: string, style: string) => {name: string | null, error: string | null}} choreographyFor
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

const PEEK_Y = 1440 - SMALL * 0.70;
// config.yaml's popup.style names one of these; the table must hold exactly them.
const STYLES = POPUP_STYLES;
const slidePeek = (hold) => [
  { pose: { height: SMALL, x: centred(SMALL), y: 1440, rotation: 0, opacity: 1, squash: 0, sway: 0 } },
  { ms: 250, tweens: [{ property: 'y', to: PEEK_Y, easing: 'OutCubic' }] },
  { hold },
  { ms: 250, tweens: [{ property: 'y', to: 1440, easing: 'InCubic' }] },
];
const fadePeek = (hold) => [
  { pose: { height: SMALL, x: centred(SMALL), y: PEEK_Y, rotation: 0, opacity: 0, squash: 0, sway: 0 } },
  { ms: 200, tweens: [{ property: 'opacity', to: 1, easing: 'InOutQuad' }] },
  { hold },
  { ms: 200, tweens: [{ property: 'opacity', to: 0, easing: 'InOutQuad' }] },
];

test('every kind selects a choreography that plans, in each style under each policy that draws', () => {
  for (const style of STYLES) {
    for (const policy of ['full', 'reduced']) {
      for (const kind of EPISODE_KINDS) {
        const chosen = C.choreographyFor(kind, policy, style);
        assert.equal(chosen.error, null, `${kind} under ${policy}, ${style}`);
        assert.equal(C.plan(chosen.name, STAGE).error, null, chosen.name);
      }
    }
  }
  assert.deepEqual(Object.keys(C.SELECTION), [...POPUP_STYLES]);
  const selected = (style) => EPISODE_KINDS.map((kind) =>
    [C.choreographyFor(kind, 'full', style).name, C.choreographyFor(kind, 'reduced', style).name]);
  // The plain style is the popup's motion as it was before styles existed.
  assert.deepEqual(selected('plain'), [['peek', 'fade'], ['peek', 'fade'], ['fall-and-peek', 'fade-twice'], ['peek', 'fade']]);
  // Reduced motion is the same in every style: it fades in place.
  assert.deepEqual(selected('lively'),
    [['peek-and-sway', 'fade'], ['peek-and-sway', 'fade'], ['fall-and-land', 'fade-twice'], ['peek-and-sway', 'fade']]);
});

test('the table allows no easing that no choreography uses', () => {
  const used = new Set();
  for (const steps of Object.values(plain(C.CHOREOGRAPHIES))) {
    for (const step of steps) for (const effect of step.effects ?? []) used.add(effect.easing);
  }
  assert.deepEqual(Object.keys(plain(C.EASINGS)).sort(), [...used].sort());
});

test('selection refuses a policy that draws nothing, an unknown kind and an unknown style', () => {
  assert.deepEqual(plain(C.choreographyFor('error', 'off', 'plain')),
    { name: null, error: 'no choreography for kind "error" under motion "off"' });
  assert.deepEqual(plain(C.choreographyFor('idle', 'full', 'lively')),
    { name: null, error: 'no choreography for kind "idle" under motion "full"' });
  for (const style of ['bouncy', '', undefined, null, 'toString']) {
    assert.deepEqual(plain(C.choreographyFor('error', 'full', style)),
      { name: null, error: `no popup style "${style}"` });
  }
  // An inherited property is not an entry of the table.
  assert.notEqual(C.choreographyFor('toString', 'full', 'plain').error, null);
  assert.notEqual(C.choreographyFor('error', 'constructor', 'plain').error, null);
});

test('plain: a request or a finished turn slides up to a peek, holds and leaves', () => {
  assert.deepEqual(steps('peek'), slidePeek(700));
});

test('plain: an error falls tilted through the stage, then peeks', () => {
  assert.deepEqual(steps('fall-and-peek'), [
    { pose: { height: LARGE, x: centred(LARGE), y: -LARGE, rotation: 8, opacity: 1, squash: 0, sway: 0 } },
    { ms: 1100, tweens: [{ property: 'y', to: 1440, easing: 'InQuad' }] },
    { hold: 180 },
    ...slidePeek(450),
  ]);
});

/**
 * The sprite's state after each planned step, the pose included: what the stage would
 * show once that step has run. These tests bind what a choreography does (where the
 * sprite is, whether it is upright, when it leans or is squashed), never its timings
 * or amplitudes, which are tuned by eye.
 */
const walk = (name) => {
  const state = { height: 0, y: 0, rotation: 0, opacity: 0, squash: 0, sway: 0 };
  return steps(name).map((step) => {
    if ('pose' in step) Object.assign(state, step.pose);
    if ('tweens' in step) for (const tween of step.tweens) state[tween.property] = tween.to;
    return { ...state, step };
  });
};
const tweened = (step, property) => 'tweens' in step && step.tweens.find((tween) => tween.property === property);

// Both ways and back: what a sway or a shiver is, whatever its size.
const leansBothWaysAndBack = (states) => {
  const leans = states.filter((state) => tweened(state.step, 'sway')).map((state) => state.sway);
  return leans.some((lean) => lean > 0) && leans.some((lean) => lean < 0) && leans.at(-1) === 0;
};

test('lively: a request or a finished turn peeks up past its place and settles, sways, and rises before it drops', () => {
  const states = walk('peek-and-sway');
  const [start, entry] = states;
  assert.deepEqual([start.height, start.y, start.rotation, start.opacity], [SMALL, 1440, 0, 1]);
  // The entry overshoots the peek and comes back to it.
  assert.deepEqual(plain(entry.step.tweens), [{ property: 'y', to: PEEK_Y, easing: 'OutBack' }]);
  // While it shows, the sprite leans one way and the other and is straight again before it leaves.
  assert.ok(leansBothWaysAndBack(states), 'sways both ways and back');
  assert.ok(states.every((state) => !('hold' in state.step)), 'the sprite is never frozen while it shows');
  // The exit is announced: a small rise above the peek, then the drop below the floor.
  const [rise, drop] = states.slice(-2);
  assert.ok(rise.y < PEEK_Y && rise.y > PEEK_Y - SMALL * 0.2, 'a small rise');
  assert.deepEqual([drop.y, drop.rotation, drop.squash, drop.sway, drop.opacity], [1440, 0, 0, 0, 1]);
  assert.ok(states.every((state) => state.squash === 0 && state.rotation === 0));
});

test('lively: an error tumbles down, lands on the floor with a squash and a bounce, shivers and drops out', () => {
  const states = walk('fall-and-land');
  const FLOOR = 1440 - LARGE;
  const [start, fall, impact] = states;
  assert.deepEqual([start.height, start.y, start.opacity, start.squash], [LARGE, -LARGE, 1, 0]);
  assert.notEqual(start.rotation % 360, 0, 'it starts tilted');
  // The fall and the tumble run together, and the sprite arrives on the floor upright.
  assert.equal(tweened(fall.step, 'y').to, FLOOR);
  assert.equal(tweened(fall.step, 'rotation').to, 0);
  assert.ok(Math.abs(start.rotation) >= 180, 'at least half a turn on the way down');
  // It lands: flattened at once, with nothing else moving in that step.
  assert.deepEqual(impact.step.tweens.map((tween) => tween.property), ['squash']);
  assert.ok(impact.squash > 0);
  // It bounces: leaves the floor once, stretched, and is back on it, unsquashed.
  const afterImpact = states.slice(3);
  const airborne = afterImpact.findIndex((state) => state.y < FLOOR);
  assert.ok(airborne >= 0 && afterImpact[airborne].squash < 0, 'a stretched bounce');
  const settled = afterImpact.findIndex((state, index) => index > airborne && state.y === FLOOR && state.squash === 0);
  assert.ok(settled > airborne, 'back on the floor at rest');
  // It never passes through the floor until the drop that ends the moment.
  assert.ok(states.slice(1, -1).every((state) => state.y <= FLOOR), 'on or above the floor');
  // It is one sprite throughout: one pose, one size.
  assert.equal(states.filter((state) => 'pose' in state.step).length, 1);
  // It shivers where it landed: leans both ways, straight again before it leaves.
  assert.ok(leansBothWaysAndBack(afterImpact), 'shivers both ways and back');
  const [rise, drop] = states.slice(-2);
  assert.ok(rise.y < FLOOR, 'a small rise before the drop');
  assert.deepEqual([drop.y, drop.rotation, drop.squash, drop.sway, drop.opacity], [1440, 0, 0, 0, 1]);
});

test('lively: a sprite is turned only in the air, so its base never swings where it stands', () => {
  for (const kind of EPISODE_KINDS) {
    const name = C.choreographyFor(kind, 'full', 'lively').name;
    let before = { y: 0, height: 0, rotation: 0 };
    for (const state of walk(name)) {
      // A turn starts with the sprite's base off the floor, and may end as it lands.
      if (tweened(state.step, 'rotation')) {
        assert.ok(before.y + before.height < 1440 && state.y + state.height <= 1440, `${name}: turned where it stands`);
      }
      // Once it is down, it is upright: whatever moves it after that keeps its base level.
      if ('tweens' in state.step && !tweened(state.step, 'rotation')) assert.equal(state.rotation, 0, name);
      before = state;
    }
  }
});

test('a moment never ends with the sprite showing', () => {
  for (const name of Object.keys(C.CHOREOGRAPHIES)) {
    const last = walk(name).at(-1);
    assert.ok(last.y >= 1440 || last.y <= -last.height || last.opacity === 0, name);
  }
});

test('reduced motion fades in place', () => {
  assert.deepEqual(steps('fade'), fadePeek(700));
  assert.deepEqual(steps('fade-twice'), [
    { pose: { height: LARGE, x: centred(LARGE), y: (1440 - LARGE) / 2, rotation: 0, opacity: 0, squash: 0, sway: 0 } },
    { ms: 200, tweens: [{ property: 'opacity', to: 1, easing: 'InOutQuad' }] },
    { hold: 700 },
    { ms: 200, tweens: [{ property: 'opacity', to: 0, easing: 'InOutQuad' }] },
    ...fadePeek(450),
  ]);
});

test('no reduced choreography moves, turns or resizes the sprite while it shows', () => {
  for (const [style, kind] of STYLES.flatMap((each) => EPISODE_KINDS.map((kind) => [each, kind]))) {
    const name = C.choreographyFor(kind, 'reduced', style).name;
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
  assert.deepEqual(Object.keys(C.CHOREOGRAPHIES).sort(), ['fade', 'fade-twice', 'fall-and-land', 'fall-and-peek', 'peek', 'peek-and-sway']);
  // The plain style keeps the lifecycle budget the popup had before budgets were derived.
  assert.deepEqual(plain(C.budgetFor('fall-and-peek')), { ms: 6000, error: null });
  assert.deepEqual(plain(C.budgetFor('peek')), { ms: 4970, error: null });
  assert.deepEqual(plain(C.durationOf('fade')), { ms: 1100, error: null });
  assert.deepEqual(plain(C.budgetFor('fade-twice')), { ms: 1950 + 3770, error: null });
  for (const name of Object.keys(C.CHOREOGRAPHIES)) {
    const played = steps(name).reduce((total, step) => total + ('ms' in step ? step.ms : 'hold' in step ? step.hold : 0), 0);
    assert.ok(played > 0, name);
    assert.deepEqual(plain(C.durationOf(name)), { ms: played, error: null }, name);
    assert.deepEqual(plain(C.budgetFor(name)), { ms: played + 3770, error: null }, name);
  }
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
    [[pose, { ms: 100, effects: [{ ...move, to: 40 }] }], 'step 2 moves to a place that is neither an anchor nor an anchor with a lift'],
    [[pose, { ms: 100, effects: [{ effect: 'fade', to: 2, easing: 'InOutQuad' }] }], 'step 2 fades to an opacity outside 0 to 1'],
    [[pose, { ms: 100, effects: [{ effect: 'fade', to: 'peek', easing: 'InOutQuad' }] }], 'step 2 fades to an opacity outside 0 to 1'],
    [[pose, { ms: 100, effects: [{ ...move, to: { anchor: 'ceiling', lift: 0.1 } }] }], 'step 2 moves to an unknown anchor "ceiling"'],
    [[pose, { ms: 100, effects: [{ ...move, to: { anchor: 'peek', lift: '0.1' } }] }], 'step 2 moves with an invalid lift'],
    [[pose, { ms: 100, effects: [{ ...move, to: { anchor: 'peek', lift: Infinity } }] }], 'step 2 moves with an invalid lift'],
    [[pose, { ms: 100, effects: [{ ...move, to: { anchor: 'peek' } }] }], 'step 2 moves to a place that is neither an anchor nor an anchor with a lift'],
    [[pose, { ms: 100, effects: [{ ...move, to: { anchor: 'peek', lift: 0.1, x: 3 } }] }], 'step 2 moves to a place that is neither an anchor nor an anchor with a lift'],
    [[pose, { ms: 100, effects: [{ ...move, to: null }] }], 'step 2 moves to a place that is neither an anchor nor an anchor with a lift'],
    [[pose, { ms: 100, effects: [{ effect: 'turn', to: '90', easing: 'Linear' }] }], 'step 2 turns to an invalid angle'],
    [[pose, { ms: 100, effects: [{ effect: 'turn', to: NaN, easing: 'Linear' }] }], 'step 2 turns to an invalid angle'],
    [[pose, { ms: 100, effects: [{ effect: 'squash', to: 0.6, easing: 'OutQuad' }] }], 'step 2 squashes by an amount outside -0.5 to 0.5'],
    [[pose, { ms: 100, effects: [{ effect: 'squash', to: -0.6, easing: 'OutQuad' }] }], 'step 2 squashes by an amount outside -0.5 to 0.5'],
    [[pose, { ms: 100, effects: [{ effect: 'squash', to: 'flat', easing: 'OutQuad' }] }], 'step 2 squashes by an amount outside -0.5 to 0.5'],
    [[pose, { ms: 100, effects: [{ effect: 'sway', to: 0.3, easing: 'InOutSine' }] }], 'step 2 sways by an amount outside -0.25 to 0.25'],
    [[pose, { ms: 100, effects: [{ effect: 'sway', to: -0.3, easing: 'InOutSine' }] }], 'step 2 sways by an amount outside -0.25 to 0.25'],
    [[pose, { ms: 100, effects: [{ effect: 'sway', to: null, easing: 'InOutSine' }] }], 'step 2 sways by an amount outside -0.25 to 0.25'],
    [[{ pose: { ...pose.pose, sway: 0 } }], 'step 1 must pose size, y, rotation and opacity, and nothing else'],
    [[pose, { ms: 100, effects: [{ effect: 'turn', to: 5, easing: 'Linear' }, { effect: 'turn', to: -5, easing: 'Linear' }] }], 'step 2 has two effects on "rotation"'],
    [[{ pose: { ...pose.pose, squash: 0 } }], 'step 1 must pose size, y, rotation and opacity, and nothing else'],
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

test('a move may lift the sprite off its anchor by a share of its own height', () => {
  const planned = C.planSteps('draft', [
    { pose: { size: 'small', y: 'below', rotation: 0, opacity: 1 } },
    { ms: 100, effects: [{ effect: 'move', to: 'floor', easing: 'OutQuad' }] },
    { ms: 100, effects: [{ effect: 'move', to: { anchor: 'floor', lift: 0.5 }, easing: 'OutQuad' }] },
    { ms: 100, effects: [{ effect: 'move', to: { anchor: 'peek', lift: -0.25 }, easing: 'OutQuad' }] },
  ], STAGE);
  assert.equal(planned.error, null);
  assert.deepEqual(plain(planned.steps).slice(1).map((step) => step.tweens[0].to),
    [1440 - SMALL, 1440 - SMALL - SMALL * 0.5, PEEK_Y + SMALL * 0.25]);
});

test('a turn, a squash and a sway run beside a move, and every pose starts straight and unsquashed', () => {
  const planned = C.planSteps('draft', [
    { pose: { size: 'large', y: 'above', rotation: -340, opacity: 1 } },
    { ms: 300, effects: [{ effect: 'move', to: 'floor', easing: 'InQuad' }, { effect: 'turn', to: 0, easing: 'Linear' }] },
    { ms: 80, effects: [{ effect: 'squash', to: 0.5, easing: 'OutQuad' }] },
    { ms: 80, effects: [{ effect: 'squash', to: -0.5, easing: 'OutBack' }, { effect: 'sway', to: -0.25, easing: 'InOutSine' }] },
    { pose: { size: 'small', y: 'below', rotation: 0, opacity: 1 } },
  ], STAGE);
  assert.equal(planned.error, null);
  assert.deepEqual(plain(planned.steps[1].tweens), [
    { property: 'y', to: 1440 - LARGE, easing: 'InQuad' },
    { property: 'rotation', to: 0, easing: 'Linear' },
  ]);
  assert.deepEqual(plain(planned.steps[2].tweens), [{ property: 'squash', to: 0.5, easing: 'OutQuad' }]);
  assert.deepEqual(plain(planned.steps[3].tweens), [
    { property: 'squash', to: -0.5, easing: 'OutBack' }, { property: 'sway', to: -0.25, easing: 'InOutSine' },
  ]);
  for (const index of [0, 4]) assert.deepEqual([planned.steps[index].pose.squash, planned.steps[index].pose.sway], [0, 0]);
});

test('the table is not altered by planning', () => {
  const before = JSON.stringify(C.CHOREOGRAPHIES);
  for (const name of Object.keys(C.CHOREOGRAPHIES)) C.plan(name, STAGE);
  assert.equal(JSON.stringify(C.CHOREOGRAPHIES), before);
});

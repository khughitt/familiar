.pragma library

// What the stage plays. A choreography is an ordered list of steps, and a step is one of:
//
//   { pose: { size, y, rotation, opacity } }   the sprite's state, set at once
//   { ms, effects: [{ effect, to, easing }] }   effects that run together for ms
//   { hold: ms }                                nothing changes for ms
//
// Sizes and positions are names on the stage, never pixels: plan() resolves them for
// one stage and one sprite, so the player in Stage.qml only applies numbers. Steps are
// plain data, so a choreography is composed by concatenating lists: the fragments
// below (sway, leave, land) continue from whatever pose precedes them. Which
// choreography a kind plays is the choice of a style, config.yaml's `popup.style`.
// Bound by choreography.test.mjs.

// An effect animates one property of the sprite; two effects in a step may not share
// one. What each takes as `to`:
//
//   move    an anchor ('above', 'below', 'floor', 'peek', 'middle'), or
//           { anchor, lift } to stop a share of the sprite's height above it
//   fade    an opacity, 0 to 1
//   turn    an angle in degrees, about the sprite's centre. It swings the sprite's
//           base, so it is for a sprite in the air, never one that stands or peeks
//   sway    -0.25 to 0.25: a lean from where the sprite stands. Its top moves
//           sideways by that share of its standing height and its base stays put
//   squash  -0.5 to 0.5: above zero the sprite is that much flatter and wider, below
//           it taller and thinner, held at its bottom edge
var EFFECTS = {
  move: { property: 'y' },
  fade: { property: 'opacity' },
  turn: { property: 'rotation' },
  sway: { property: 'sway' },
  squash: { property: 'squash' },
};
// Names of Qt's easing curves (QtQuick's Easing enumeration). The Back curves pass
// their end and return to it.
var EASINGS = {
  Linear: true, InQuad: true, OutQuad: true, InOutQuad: true, InCubic: true, OutCubic: true,
  InOutSine: true, InBack: true, OutBack: true,
};
// The large sprite's height, as a share of the stage; the small one is half of it.
var LARGE_OF_HEIGHT = 0.90;
var LARGE_OF_WIDTH = 0.55;
// How much of the sprite shows above the floor at the `peek` anchor.
var PEEK_SHOWN = 0.70;
// What a moment may spend around its choreography: the focused-output query, the sprite
// load and the overlay's first frame. Sized so the longest choreography keeps the
// 6000 ms lifecycle budget it had before budgets were derived.
var STARTUP_MARGIN_MS = 3770;

function slidePeek(holdMs) {
  return [
    { pose: { size: 'small', y: 'below', rotation: 0, opacity: 1 } },
    { ms: 250, effects: [{ effect: 'move', to: 'peek', easing: 'OutCubic' }] },
    { hold: holdMs },
    { ms: 250, effects: [{ effect: 'move', to: 'below', easing: 'InCubic' }] },
  ];
}

// Leans once each way from where the sprite stands and comes back straight: four beats.
function sway(amount, beatMs) {
  return [
    { ms: beatMs, effects: [{ effect: 'sway', to: amount, easing: 'InOutSine' }] },
    { ms: beatMs * 2, effects: [{ effect: 'sway', to: -amount, easing: 'InOutSine' }] },
    { ms: beatMs, effects: [{ effect: 'sway', to: 0, easing: 'InOutSine' }] },
  ];
}

// Leaves through the floor from an anchor, announced by a small rise.
function leave(anchor, dropMs) {
  return [
    { ms: 140, effects: [{ effect: 'move', to: { anchor: anchor, lift: 0.05 }, easing: 'OutQuad' }] },
    { ms: dropMs, effects: [{ effect: 'move', to: 'below', easing: 'InCubic' }] },
  ];
}

// Takes an arrival on the floor: flattens, bounces once stretched, and settles.
function land() {
  return [
    { ms: 80, effects: [{ effect: 'squash', to: 0.20, easing: 'OutQuad' }] },
    { ms: 150, effects: [
      { effect: 'squash', to: -0.05, easing: 'OutQuad' },
      { effect: 'move', to: { anchor: 'floor', lift: 0.06 }, easing: 'OutQuad' },
    ] },
    { ms: 150, effects: [
      { effect: 'squash', to: 0, easing: 'InQuad' },
      { effect: 'move', to: 'floor', easing: 'InQuad' },
    ] },
    { ms: 70, effects: [{ effect: 'squash', to: 0.07, easing: 'OutQuad' }] },
    { ms: 120, effects: [{ effect: 'squash', to: 0, easing: 'OutQuad' }] },
  ];
}

function fadeAt(size, y, holdMs) {
  return [
    { pose: { size: size, y: y, rotation: 0, opacity: 0 } },
    { ms: 200, effects: [{ effect: 'fade', to: 1, easing: 'InOutQuad' }] },
    { hold: holdMs },
    { ms: 200, effects: [{ effect: 'fade', to: 0, easing: 'InOutQuad' }] },
  ];
}

var CHOREOGRAPHIES = {
  // Plain: slides up to a peek, holds still, slides out.
  peek: slidePeek(700),
  // Plain: falls tilted through the stage, then a smaller sprite peeks.
  'fall-and-peek': [
    { pose: { size: 'large', y: 'above', rotation: 8, opacity: 1 } },
    { ms: 1100, effects: [{ effect: 'move', to: 'below', easing: 'InQuad' }] },
    { hold: 180 },
  ].concat(slidePeek(450)),
  // Lively: up past the peek and back to it, a sway while it shows, then out.
  'peek-and-sway': [
    { pose: { size: 'small', y: 'below', rotation: 0, opacity: 1 } },
    { ms: 320, effects: [{ effect: 'move', to: 'peek', easing: 'OutBack' }] },
  ].concat(sway(0.05, 220), leave('peek', 220)),
  // Lively: tumbles most of a turn on the way down and arrives upright, lands,
  // shivers where it stands, and drops out: one sprite throughout.
  'fall-and-land': [
    { pose: { size: 'large', y: 'above', rotation: -340, opacity: 1 } },
    { ms: 700, effects: [
      { effect: 'move', to: 'floor', easing: 'InQuad' },
      { effect: 'turn', to: 0, easing: 'Linear' },
    ] },
  ].concat(land(), sway(0.03, 45), sway(0.03, 45), [{ hold: 450 }], leave('floor', 260)),
  fade: fadeAt('small', 'peek', 700),
  'fade-twice': fadeAt('large', 'middle', 700).concat(fadeAt('small', 'peek', 450)),
};

// The choreography of each attention kind, by style and then by each motion policy
// that draws. `plain` is the default; a reduced policy fades in place in every style.
var REDUCED = { 'needs-input': 'fade', 'needs-approval': 'fade', completion: 'fade', error: 'fade-twice' };
var SELECTION = {
  plain: {
    full: { 'needs-input': 'peek', 'needs-approval': 'peek', completion: 'peek', error: 'fall-and-peek' },
    reduced: REDUCED,
  },
  lively: {
    full: { 'needs-input': 'peek-and-sway', 'needs-approval': 'peek-and-sway', completion: 'peek-and-sway', error: 'fall-and-land' },
    reduced: REDUCED,
  },
};

function own(table, key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isDuration(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isPositive(value) {
  return typeof value === 'number' && isFinite(value) && value > 0;
}

function isOpacity(value) {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

function fields(value) {
  return isObject(value) ? Object.keys(value).sort().join(',') : null;
}

function choreographyFor(kind, motionPolicy, style) {
  if (!own(SELECTION, style)) return { name: null, error: 'no popup style "' + style + '"' };
  var policies = SELECTION[style];
  if (!own(policies, motionPolicy) || !own(policies[motionPolicy], kind)) {
    return { name: null, error: 'no choreography for kind "' + kind + '" under motion "' + motionPolicy + '"' };
  }
  return { name: policies[motionPolicy][kind], error: null };
}

function durationOf(name) {
  if (!own(CHOREOGRAPHIES, name)) return { ms: null, error: 'choreography "' + name + '": unknown' };
  var total = 0;
  var steps = CHOREOGRAPHIES[name];
  for (var i = 0; i < steps.length; i++) total += steps[i].ms || steps[i].hold || 0;
  return { ms: total, error: null };
}

// How long a moment playing this choreography may take from its claim to its end.
function budgetFor(name) {
  var duration = durationOf(name);
  return duration.error === null ? { ms: duration.ms + STARTUP_MARGIN_MS, error: null } : duration;
}

function heightOf(size, stage) {
  var large = Math.min(stage.height * LARGE_OF_HEIGHT, stage.width * LARGE_OF_WIDTH);
  return size === 'large' ? large : size === 'small' ? large / 2 : null;
}

// The y of a sprite of this height at a named place on the stage.
function anchorY(anchor, stage, height) {
  if (anchor === 'above') return -height;
  if (anchor === 'below') return stage.height;
  if (anchor === 'floor') return stage.height - height;
  if (anchor === 'peek') return stage.height - height * PEEK_SHOWN;
  if (anchor === 'middle') return (stage.height - height) / 2;
  return null;
}

// Where a move ends: `{ y, error }` for an anchor or an anchor with a lift.
function placeY(to, stage, height) {
  var lifted = fields(to) === 'anchor,lift';
  if (typeof to !== 'string' && !lifted) return { y: null, error: 'moves to a place that is neither an anchor nor an anchor with a lift' };
  var anchor = lifted ? to.anchor : to;
  var y = anchorY(anchor, stage, height);
  if (y === null) return { y: null, error: 'moves to an unknown anchor "' + anchor + '"' };
  if (!lifted) return { y: y, error: null };
  if (!isFiniteNumber(to.lift)) return { y: null, error: 'moves with an invalid lift' };
  return { y: y - to.lift * height, error: null };
}

function plan(name, stage) {
  if (!own(CHOREOGRAPHIES, name)) return { steps: null, error: 'choreography "' + name + '": unknown' };
  return planSteps(name, CHOREOGRAPHIES[name], stage);
}

// Resolves steps for a stage `{ width, height, aspect }`, where aspect is the sprite's
// width over its height. The sprite is centred across the stage. Planned steps are
// `{ pose: { height, x, y, rotation, opacity, squash, sway } }`, `{ ms, tweens:
// [{ property, to, easing }] }` and `{ hold }`. A planned pose is the sprite's whole
// state, so it always starts straight and unsquashed. Anything malformed is refused
// whole, with its position.
function planSteps(label, steps, stage) {
  function refuse(message) {
    return { steps: null, error: 'choreography "' + label + '": ' + message };
  }
  if (!isObject(stage) || !isPositive(stage.width) || !isPositive(stage.height) || !isPositive(stage.aspect)) {
    return refuse('the stage needs a positive width, height and sprite aspect');
  }
  if (!Array.isArray(steps) || steps.length === 0 || fields(steps[0]) !== 'pose') return refuse('must begin with a pose');
  var planned = [];
  var height = 0;
  for (var i = 0; i < steps.length; i++) {
    var step = steps[i];
    var where = 'step ' + (i + 1);
    var shape = fields(step);
    if (shape === 'pose') {
      var pose = step.pose;
      if (fields(pose) !== 'opacity,rotation,size,y') return refuse(where + ' must pose size, y, rotation and opacity, and nothing else');
      var size = heightOf(pose.size, stage);
      if (size === null) return refuse(where + ' poses at an unknown size "' + pose.size + '"');
      var y = anchorY(pose.y, stage, size);
      if (y === null) return refuse(where + ' poses at an unknown anchor "' + pose.y + '"');
      if (!isFiniteNumber(pose.rotation)) return refuse(where + ' poses with an invalid rotation');
      if (!isOpacity(pose.opacity)) return refuse(where + ' poses with an opacity outside 0 to 1');
      height = size;
      planned.push({ pose: {
        height: height, x: (stage.width - height * stage.aspect) / 2, y: y,
        rotation: pose.rotation, opacity: pose.opacity, squash: 0, sway: 0,
      } });
    } else if (shape === 'hold') {
      if (!isDuration(step.hold)) return refuse(where + ' holds for an invalid duration');
      planned.push({ hold: step.hold });
    } else if (shape === 'effects,ms') {
      if (!isDuration(step.ms)) return refuse(where + ' runs for an invalid duration');
      if (!Array.isArray(step.effects) || step.effects.length === 0) return refuse(where + ' has no effects');
      var tweens = [];
      var animated = {};
      for (var j = 0; j < step.effects.length; j++) {
        var effect = step.effects[j];
        if (fields(effect) !== 'easing,effect,to') return refuse(where + ' has an effect with unexpected fields');
        if (!own(EFFECTS, effect.effect)) return refuse(where + ' has an unknown effect "' + effect.effect + '"');
        if (!own(EASINGS, effect.easing)) return refuse(where + ' has an unknown easing "' + effect.easing + '"');
        var property = EFFECTS[effect.effect].property;
        if (animated[property]) return refuse(where + ' has two effects on "' + property + '"');
        animated[property] = true;
        var to = effect.to;
        if (effect.effect === 'move') {
          var place = placeY(to, stage, height);
          if (place.error !== null) return refuse(where + ' ' + place.error);
          to = place.y;
        } else if (effect.effect === 'fade') {
          if (!isOpacity(to)) return refuse(where + ' fades to an opacity outside 0 to 1');
        } else if (effect.effect === 'turn') {
          if (!isFiniteNumber(to)) return refuse(where + ' turns to an invalid angle');
        } else if (effect.effect === 'sway') {
          if (!isFiniteNumber(to) || to < -0.25 || to > 0.25) return refuse(where + ' sways by an amount outside -0.25 to 0.25');
        } else if (!isFiniteNumber(to) || to < -0.5 || to > 0.5) {
          return refuse(where + ' squashes by an amount outside -0.5 to 0.5');
        }
        tweens.push({ property: property, to: to, easing: effect.easing });
      }
      planned.push({ ms: step.ms, tweens: tweens });
    } else {
      return refuse(where + ' must be a pose, a hold, or effects with ms');
    }
  }
  return { steps: planned, error: null };
}

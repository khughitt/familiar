.pragma library

// The request preview.qml plays, as bin/familiar-popup-preview writes it into
// FAMILIAR_POPUP_PREVIEW (integrations/niri-desktop/preview.mjs builds it):
//
//   { output, loop, moments: [{ label, sprite, kind, motionPolicy, style, choreography }] }
//
// `choreography` is a name in choreography.js, or null for the kind's own under its
// motion policy and style. Bound to the launcher's side by preview.test.mjs.

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isText(value) {
  return typeof value === 'string' && value.length > 0;
}

function fields(value) {
  return isObject(value) ? Object.keys(value).sort().join(',') : null;
}

function parseRequest(text) {
  if (!isText(text)) return { request: null, error: 'FAMILIAR_POPUP_PREVIEW is not set: run bin/familiar-popup-preview' };
  function refuse(message) {
    return { request: null, error: 'preview request: ' + message };
  }
  var data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return refuse('invalid json');
  }
  if (fields(data) !== 'loop,moments,output') return refuse('expected output, loop and moments');
  if (!isText(data.output)) return refuse('output must be a name');
  if (typeof data.loop !== 'boolean') return refuse('loop must be true or false');
  if (!Array.isArray(data.moments) || data.moments.length === 0) return refuse('moments must be a non-empty list');
  for (var i = 0; i < data.moments.length; i++) {
    var moment = data.moments[i];
    var where = 'moment ' + (i + 1);
    if (fields(moment) !== 'choreography,kind,label,motionPolicy,sprite,style') {
      return refuse(where + ' must hold label, sprite, kind, motionPolicy, style and choreography');
    }
    if (!isText(moment.sprite) || moment.sprite.charAt(0) !== '/') return refuse(where + ' needs an absolute sprite path');
    if (!isText(moment.label) || !isText(moment.kind) || !isText(moment.motionPolicy) || !isText(moment.style)) {
      return refuse(where + ' needs a label, a kind, a motion policy and a style');
    }
    if (moment.choreography !== null && !isText(moment.choreography)) return refuse(where + ' names an empty choreography');
  }
  return { request: data, error: null };
}

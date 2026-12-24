// The names config.yaml's `popup:` block and the desktop popup share, in one place.
//
// The kinds of attention episode: the reducer opens them and config's `popup.kinds`
// names which of them the desktop popup plays.
export const EPISODE_KINDS = Object.freeze(['needs-input', 'needs-approval', 'error', 'completion']);
// The styles of motion the desktop popup can play, the default first: config's
// `popup.style` names one, and integrations/niri-desktop/choreography.js holds what
// each kind plays under it (choreography.test.mjs keeps the two lists equal).
export const POPUP_STYLES = Object.freeze(['plain', 'lively']);

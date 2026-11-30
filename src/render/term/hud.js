// THE HUD: four fixed slots beside the familiar, as a PURE function.
//
// Pure is not an aesthetic choice here. It is what lets tests/hud.test.js sweep every state,
// every tone and every theme height with no filesystem and no git -- and that sweep is the
// only thing standing between this file and the failure modes below.
//
// WHY SLOTS ARE FIXED. textLines() (statusline.js) FILTERS EMPTY LINES. So a slot that
// renders as '' does not leave a gap: it pulls every slot below it up one, and compose()
// then re-centres a three-line block against a four-row cat. A missing model would silently
// move the context bar and the state row. Absent data therefore renders as ABSENT -- a
// visible em dash -- and NEVER as an empty string.
//
// WHY EVERY FIELD IS SANITISED HERE. The other half of the same invariant, and the half a
// caller cannot be trusted to remember. A directory name containing a newline would make one
// of these four strings two lines, and no assertion about the ARRAY's length can catch a
// newline inside an element. So sanitize() runs on the way in, unconditionally.
import { sanitize, width, fg, BOLD, RESET } from './sgr.js';
import { ABSENT } from './absent.js';
import { modelColour } from './model-colour.js';

export const RULE = '▎';    // ▎ the gutter
export { ABSENT };          // — this slot's data does not exist (absent.js)
export const SEP = ' · ';   // between the state and the tokens after it
const ELLIPSIS = '…';
const BRANCH = '⎇';         // ⎇
const BAR_FULL = '▰';       // ▰
const BAR_EMPTY = '▱';      // ▱

// Slot 0 is the identity, slot 3 the state. THE ORDER NEVER CHANGES.
export const SLOTS = ['identity', 'model', 'context', 'state'];

// Which slot goes first when the theme is shorter than four rows. pack.js allows rows 1..40
// and DEFAULTS to 12, so "the theme is four rows" is the cats theme's fact, not the system's.
// The model leads because it is the least volatile field; state is last because a one-row
// familiar exists to tell you what it is doing. Stated ONCE, here, rather than implied by the
// order of four ifs.
export const DROP_ORDER = ['model', 'context', 'identity'];

export const GLYPHS = Object.freeze({
  idle: '●',
  working: '⚡',
  'needs-input': '?',
  // UNREACHABLE ON THIS SURFACE. docs/surfaces.md#terminal-and-statusline records it disappearing while
  // a permission dialog is up, and the docs say the same. Kept for the other surfaces, and so
  // that GLYPHS covers STATES exactly rather than five of six.
  'needs-approval': '!',
  error: '✕',
  done: '✓',
});

export const CAPS = Object.freeze({ project: 20, branch: 26, model: 52 });
export const BUDGET = 60;
export const BAR_CELLS = 10;
// The narrowest branch worth printing: one character each side of the ellipsis, which
// width() counts as two cells.
const MIN_BRANCH = 4;

export function truncEnd(text, cap) {
  const s = String(text);
  if (width(s) <= cap) return s;
  let out = '';
  for (const ch of s) {
    if (width(out) + width(ch) + width(ELLIPSIS) > cap) break;
    out += ch;
  }
  return out + ELLIPSIS;
}

// A branch name's TAIL is where the ticket number lives, so a long one loses its MIDDLE.
// Grows from both ends alternately so an odd budget favours the head, which is where the
// `feature/` prefix that tells you what kind of branch it is lives.
export function truncMiddle(text, cap) {
  const s = String(text);
  if (width(s) <= cap) return s;
  const chars = [...s];
  let head = '';
  let tail = '';
  let i = 0;
  let j = chars.length - 1;
  for (let turn = 0; i <= j; turn++) {
    const ch = turn % 2 === 0 ? chars[i] : chars[j];
    if (width(head) + width(tail) + width(ch) + width(ELLIPSIS) > cap) break;
    if (turn % 2 === 0) { head += ch; i++; } else { tail = ch + tail; j--; }
  }
  return head + ELLIPSIS + tail;
}

// IDENTITY OWNS HUE, STATE OWNS URGENCY -- src/protocol/intent.js:12-13, and the reason the ramp is indexed
// by identity hue and slot saturation while urgency picks its stop. The project label uses
// the project's exact colour when assigned. A null ramp paints nothing:
// no identity means no hue, and inventing one would be a lie about which project this is.
function penFor(color, urgency) {
  if (!color) {
    return { rule: RULE, project: (s) => s, dim: (s) => s, base: (s) => s, state: (s) => s };
  }
  const wrap = (stop) => (s) => fg(color[stop]) + s + RESET;
  return {
    rule: (urgency === 'demand' ? BOLD + fg(color.highlight) : fg(color.base)) + RULE + RESET,
    project: wrap('project'),
    dim: wrap('shadow'),
    base: wrap('base'),
    state: (s) => (urgency === 'demand'
      ? BOLD + fg(color.highlight) + s + RESET
      : fg(urgency === 'notice' ? color.light : color.base) + s + RESET),
  };
}

function slotBuilders(pen, fields, state, color) {
  const project = sanitize(fields.project) || ABSENT;
  const branch = sanitize(fields.branch);
  const model = sanitize(fields.model);
  const claimId = fields.claim ? sanitize(fields.claim.id) : '';

  return {
    // `project (id +N)  ⎇ branch`. THE ID IS NEVER TRUNCATED: it is on the line to be copied
    // into `tasks show`, and a cut id names nothing. The branch takes what the line has left,
    // up to its own cap -- with no claim that is always the cap, so the claim-less line is
    // unchanged. An id too wide to leave the branch MIN_BRANCH cells drops the branch, and
    // past that the project yields too. Only a task segment of 56 cells or more (an id near
    // 50 once `+N` is counted) could still overrun BUDGET, and there the id wins: real ids are
    // a short prefix and six hex digits.
    identity: () => {
      const more = claimId && fields.claim.others > 0 ? ` +${fields.claim.others}` : '';
      const task = claimId ? ` (${claimId}${more})` : '';
      const lead = width(`${RULE} `);
      const shown = truncEnd(project, Math.min(CAPS.project, BUDGET - lead - width(task)));
      const head = pen.project(shown)
        + (claimId ? pen.dim(' (') + pen.project(claimId) + pen.dim(`${more})`) : '');
      const branchCap = Math.min(
        CAPS.branch,
        BUDGET - lead - width(shown) - width(task) - width(`  ${BRANCH} `),
      );
      if (!branch || branchCap < MIN_BRANCH) return `${pen.rule} ${head}`;
      return `${pen.rule} ${head}  ${pen.dim(`${BRANCH} ${truncMiddle(branch, branchCap)}`)}`;
    },

    model: () => {
      if (!model) return `${pen.rule} ${pen.dim(ABSENT)}`;
      const label = truncEnd(model, CAPS.model);
      const shade = color ? modelColour(fields.modelId ?? model) : null;
      return `${pen.rule} ${shade ? fg(shade) + label + RESET : label}`;
    },

    context: () => {
      const pct = fields.usedPercent;
      // ABSENT AND null ARE ONE CASE. The docs say used_percentage "may be null early in the
      // session", so an existence check alone lets null through -- and null formatted naively
      // is the fabricated 0% the spec forbids. The official examples all write `// 0`, which
      // IS that fabrication.
      if (typeof pct !== 'number' || !Number.isFinite(pct)) {
        return `${pen.rule} ${pen.dim(ABSENT)}`;
      }
      const clamped = Math.max(0, Math.min(100, pct));
      // FLOORS, never rounds: one filled cell at 4% would overstate how much room is gone.
      const filled = Math.min(BAR_CELLS, Math.floor((clamped * BAR_CELLS) / 100));
      const bar = pen.base(BAR_FULL.repeat(filled)) + pen.dim(BAR_EMPTY.repeat(BAR_CELLS - filled));
      return `${pen.rule} ${bar}  ${pen.dim(`${Math.floor(clamped)}%`)}`;
    },

    // `state · stage · N agents`. The state keeps its pen; the tokens are dim. The AGENT COUNT
    // is never cut (a cut count names nothing); the stage takes what the line has left and is
    // dropped only when fewer than two cells remain. With neither token the string is exactly
    // the state-only line.
    state: () => {
      const headText = state ? `${GLYPHS[state]} ${state}` : ABSENT;
      const head = state ? pen.state(headText) : pen.dim(ABSENT);
      const n = fields.agents;
      const agentText = Number.isInteger(n) && n > 0 ? `${SEP}${n} ${n === 1 ? 'agent' : 'agents'}` : '';
      const stage = typeof fields.stage === 'string' ? sanitize(fields.stage) : '';
      const cap = BUDGET - width(`${RULE} `) - width(headText) - width(agentText) - width(SEP);
      const stagePart = stage && cap >= 2 ? pen.dim(SEP + truncEnd(stage, cap)) : '';
      return `${pen.rule} ${head}${stagePart}${agentText ? pen.dim(agentText) : ''}`;
    },
  };
}

export function hudLines({ intent, fields, rows = 4 }) {
  const pen = penFor(intent?.color ?? null, intent?.urgency ?? null);
  const build = slotBuilders(pen, fields, intent?.state ?? null, Boolean(intent?.color));

  const keep = new Set(SLOTS);
  for (const name of DROP_ORDER) {
    if (keep.size <= rows) break;
    keep.delete(name);
  }
  return SLOTS.filter((name) => keep.has(name)).map((name) => build[name]());
}

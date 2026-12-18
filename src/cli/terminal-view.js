// What the views that draw art in this terminal (`theme preview|show|sheet`, `projects`) share:
// whether the terminal can show graphics, and the `--rows` override.
import { ROW_MIN, ROW_MAX } from 'familiar-theme';
import { GRAPHICS_CAPABILITY, graphicsCapability } from '../render/term/capability.js';
import { describeTmux, tmuxFacts, wrapForTmux } from '../render/term/tmux.js';

// The environment is passed explicitly: a view IS the interactive process, so its own is the
// right one, and graphicsCapability() keeps no default that could ask the wrong process.
// `frame` wraps a graphics command for tmux where there is one. `noGraphics` says why art is
// missing, for a view that tells the reader.
export function terminalGraphics() {
  const interactive = process.stdout.isTTY === true;
  const tmux = tmuxFacts(process.env);
  const capability = graphicsCapability(process.env, tmux);
  return {
    interactive,
    graphical: interactive && (
      capability === GRAPHICS_CAPABILITY.ANIMATION || capability === GRAPHICS_CAPABILITY.STATIC
    ),
    frame: tmux?.ok ? wrapForTmux : (/** @type {string} */ command) => command,
    noGraphics: `no graphics capability (${capability})${describeTmux(tmux)}`,
  };
}

// `--rows` is a VIEW control: it lowers the render height so more of a roster fits on one
// screen, and never touches the theme, whose own `rows` is the height the surfaces ship at.
// The bounds are the ones the theme parser enforces on that field.
/**
 * @template T
 * @param {string | undefined} given
 * @param {T} fallback what applies without the flag
 * @returns {number | T}
 */
export function viewRows(given, fallback) {
  if (given === undefined) return fallback;
  const rows = Number(given);
  if (!Number.isInteger(rows) || rows < ROW_MIN || rows > ROW_MAX) {
    throw new Error(
      `--rows must be a whole number between ${ROW_MIN} and ${ROW_MAX} — got ${JSON.stringify(given)}`
    );
  }
  return rows;
}

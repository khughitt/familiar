// The popup preview's request: which moments `preview.qml` plays, built from the
// arguments of bin/familiar-popup-preview. The shell's own reading of it is preview.js,
// and preview.test.mjs holds the two to one shape.
import { EPISODE_KINDS } from '../../src/attention/kinds.js';

export const USAGE = `usage: familiar-popup-preview --member MEMBER [--theme ID] [--kind KIND]...
           [--choreography NAME] [--motion full|reduced] [--output NAME] [--loop]

Plays desktop popup moments on demand, through the popup's own stage and
choreography table and without touching attention state.

  --member MEMBER       whose art to show
  --theme ID            the member's theme (default: config.yaml's theme)
  --kind KIND           ${EPISODE_KINDS.join(', ')};
                        repeat to play several in the order given (default: all)
  --choreography NAME   play this table entry for every kind, in place of its own
  --motion POLICY       full or reduced (default: full)
  --output NAME         the output to play on (default: niri's focused output)
  --loop                repeat until interrupted`;

// Most urgent first, the order the popup itself claims them in.
const EVERY_KIND = ['error', 'needs-approval', 'needs-input', 'completion'];
const SINGLE = { '--member': 'member', '--theme': 'theme', '--choreography': 'choreography', '--motion': 'motion', '--output': 'output' };

/**
 * @param {string[]} argv
 * @returns {{member: string, theme: string | null, kinds: string[], choreography: string | null,
 *   motion: string, output: string | null, loop: boolean}}
 */
export function parsePreviewArgs(argv) {
  /** @type {Record<string, string>} */
  const single = {};
  const kinds = [];
  let loop = false;
  for (let i = 0; i < argv.length; i += 1) {
    const option = argv[i];
    if (option === '--loop') {
      loop = true;
      continue;
    }
    if (option.startsWith('--loop=')) throw new Error('--loop takes no value');
    if (!option.startsWith('--')) throw new Error(`unexpected argument "${option}"`);
    if (option !== '--kind' && !Object.hasOwn(SINGLE, option)) throw new Error(`unknown option "${option}"`);
    const value = argv[i + 1];
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${option} needs a value`);
    i += 1;
    if (option === '--kind') {
      if (!EPISODE_KINDS.includes(value)) throw new Error(`--kind must be one of ${EPISODE_KINDS.join(', ')}`);
      if (kinds.includes(value)) throw new Error(`--kind ${value} is given twice`);
      kinds.push(value);
    } else {
      if (Object.hasOwn(single, SINGLE[option])) throw new Error(`${option} is given twice`);
      single[SINGLE[option]] = value;
    }
  }
  if (single.member === undefined) throw new Error('--member is required');
  const motion = single.motion ?? 'full';
  if (motion !== 'full' && motion !== 'reduced') throw new Error('--motion must be full or reduced');
  return {
    member: single.member, theme: single.theme ?? null, kinds: kinds.length > 0 ? kinds : [...EVERY_KIND],
    choreography: single.choreography ?? null, motion, output: single.output ?? null, loop,
  };
}

/**
 * One moment per kind, each with the art of that kind's own pose from the member's
 * `assets` (familiar-theme's assetsFor). Missing art stops the request: no other
 * pose's image stands in.
 *
 * @param {ReturnType<typeof parsePreviewArgs>} options
 * @param {{output: string, theme: string, assets: Record<string, {terminal?: unknown} | undefined>}} resolved
 */
export function previewRequest({ member, kinds, choreography, motion, loop }, { output, theme, assets }) {
  return {
    output,
    loop,
    moments: kinds.map((kind) => {
      // The pose of an episode of this kind, as the coordinator's presentation has it.
      const pose = kind === 'completion' ? 'done' : kind;
      const sprite = assets[pose]?.terminal;
      if (typeof sprite !== 'string') throw new Error(`member "${member}" of theme "${theme}" has no ${pose} art`);
      return {
        label: choreography === null ? kind : `${kind} as ${choreography}`,
        sprite, kind, motionPolicy: motion, choreography,
      };
    }),
  };
}

import { join } from 'node:path';
import { petId } from '../render/codex/pets.js';
import {
  configText, EXCLUDE, inspectCodexConfig, isManagedConfig, notADirectory, trackedConfig,
} from './codex.js';
import { petUsable } from './pet-stamp.js';

// WHAT CODEX WILL SHOW HERE, READ AND NEVER WRITTEN. Convergence (codex-converge.js) reports a
// refusal as one hook output line that nobody reads; `familiar whoami` answers the same question
// on demand, so a repository whose Codex pet has drifted from its familiar says why. The states,
// their order and their words are convergence's and its planner's (codex.js), so the two cannot
// describe one file differently:
//
//   not-compiled  the pet this repository should select has no usable art (convergence's gate
//                 runs first: a selection of a missing pet draws nothing)
//   unmanaged     a symlink or non-file at the config path, or a file Familiar did not write
//   selected      the config is exactly this repository's managed selection, tracked or not
//   user-wide     the project config path is the user-wide config, which the planner skips
//   tracked       Git tracks the config (or the `.codex` marker), so it is the user's to set
//   absent        no config, so Codex shows the user-wide pet
//   stale         a managed config naming another pet
//
// `pet` is the selection this repository should have; `current` is the one its managed config
// names (null when there is no config, or it is not Familiar's to read).
const STALE = 'stale: run `familiar install pets --sync-projects` here, or the next Codex session rewrites it';
const ABSENT = 'no selection: run `familiar install pets --sync-projects` here';
const PET_LINE = /^pet = "([^"]*)"$/m;

export function codexSelection({ repoRoot, themeId, memberId, codexHome }) {
  const path = join(repoRoot, EXCLUDE);
  const pet = `custom:${petId(themeId, memberId)}`;
  const { text, refusal, emptyMarker } = inspectCodexConfig(repoRoot);
  const current = text !== null && isManagedConfig(text) ? /** @type {RegExpMatchArray} */ (text.match(PET_LINE))[1] : null;
  const result = (state, reason) => ({ state, path, pet, current, reason });

  const usable = petUsable({ petsDir: join(codexHome, 'pets'), themeId, memberId });
  if (!usable.ok) return result('not-compiled', `${usable.reason} — run \`familiar install pets\``);
  if (refusal) return result('unmanaged', refusal);
  if (text === configText({ themeId, memberId })) return result('selected', null);
  if (path === join(codexHome, 'config.toml')) return result('user-wide', 'its Codex config is the user-wide one');
  if (emptyMarker && trackedConfig(repoRoot, '.codex')) return result('tracked', notADirectory(repoRoot));
  if (trackedConfig(repoRoot)) return result('tracked', `project config is tracked by Git; set it yourself: ${path}`);
  if (text === null) return result('absent', ABSENT);
  if (!isManagedConfig(text)) return result('unmanaged', `refusing unmanaged project config ${path}`);
  return result('stale', STALE);
}

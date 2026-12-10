import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { petId } from '../render/codex/pets.js';
import { configText, EXCLUDE, isManagedConfig, lstatIfPresent, trackedConfig } from './codex.js';
import { petUsable } from './pet-stamp.js';

// WHAT CODEX WILL SHOW HERE, READ AND NEVER WRITTEN. Convergence (codex-converge.js) reports a
// refusal as one hook output line that nobody reads; `familiar whoami` answers the same question
// on demand, so a repository whose Codex pet has drifted from its familiar says why. The states
// and their words are convergence's own, so the two cannot describe one file differently:
//
//   not-compiled  the pet this repository should select has no usable art (checked first, as
//                 convergence's gate is: a selection of a missing pet draws nothing)
//   tracked       Git tracks the config, so it is the user's to set
//   unmanaged     a file Familiar did not write, or a symlink or non-file at its path
//   absent        no config, so Codex shows the user-wide pet
//   stale         a managed config naming another pet
//   selected      the managed config naming this repository's pet
//
// `pet` is the selection this repository should have; `current` is the one its managed config
// names (null when there is no config, or it is not Familiar's to read).
const STALE = 'stale: run `familiar install pets --sync-projects` here, or the next Codex session rewrites it';
const ABSENT = 'no selection: run `familiar install pets --sync-projects` here';
const PET_LINE = /^pet = "([^"]*)"$/m;

export function codexSelection({ repoRoot, themeId, memberId, petsDir }) {
  const path = join(repoRoot, EXCLUDE);
  const pet = `custom:${petId(themeId, memberId)}`;
  const { text, refusal } = readConfig(repoRoot, path);
  const current = text !== null && isManagedConfig(text) ? text.match(PET_LINE)[1] : null;
  const result = (state, reason) => ({ state, path, pet, current, reason });

  const usable = petUsable({ petsDir, themeId, memberId });
  if (!usable.ok) return result('not-compiled', `${usable.reason} — run \`familiar install pets\``);
  if (trackedConfig(repoRoot)) return result('tracked', `project config is tracked by Git; set it yourself: ${path}`);
  if (refusal) return result('unmanaged', refusal);
  if (text === null) return result('absent', ABSENT);
  if (!isManagedConfig(text)) return result('unmanaged', `refusing unmanaged project config ${path}`);
  if (text !== configText({ themeId, memberId })) return result('stale', STALE);
  return result('selected', null);
}

// lstat before reading, as convergence does: a symlink is never followed and a FIFO never opened.
function readConfig(repoRoot, path) {
  const dir = lstatIfPresent(join(repoRoot, '.codex'));
  if (dir === null) return { text: null, refusal: null };
  if (dir.isSymbolicLink()) return { text: null, refusal: `refusing symlinked Codex config directory ${join(repoRoot, '.codex')}` };
  // The zero-byte `.codex` file is the marker `--sync-projects` migrates into a directory.
  if (dir.isFile() && dir.size === 0) return { text: null, refusal: null };
  if (!dir.isDirectory()) return { text: null, refusal: `Codex config path is not a directory: ${join(repoRoot, '.codex')}` };
  const file = lstatIfPresent(path);
  if (file === null) return { text: null, refusal: null };
  if (file.isSymbolicLink()) return { text: null, refusal: `refusing symlinked project config ${path}` };
  if (!file.isFile()) return { text: null, refusal: `Codex project config is not a regular file: ${path}` };
  return { text: readFileSync(path, 'utf8'), refusal: null };
}

import { join } from 'node:path';
import {
  planCodexProjectForPath, applyCodexProjectSync, configText, EXCLUDE, inspectCodexConfig,
} from './codex.js';
import { petUsable } from './pet-stamp.js';

// ONE REPOSITORY, ONE LAUNCH LATE BY CONSTRUCTION.
// docs/surfaces.md#codex-selection records the bounded observation: Codex
// reads `[tui] pet` at TUI start and no hook runs before the first turn, so what
// this writes is read by the NEXT launch. That is the ceiling, not a bug to fix
// here -- which is why nothing below tries to signal Codex.
//
// `repoRoot` AND `member` ARE ARGUMENTS, NOT DISCOVERIES. The transaction has
// already run gitContext and resolved the identity for this very session. Asking
// the planner first would spawn five `git` subprocesses and repeat the pin sweep
// on EVERY SessionStart just to learn that nothing needs doing. And a planner
// that resolved its own member could name a different one than the gate checked,
// verifying one pet's art and selecting another.
//
// EVERY ORDINARY REFUSAL IS A RETURN, NOT A THROW. This runs inside a cosmetic
// hook; an unmanaged config, a tracked one, a missing pet and a non-repository
// are all normal states of a user's machine, and none may take down the session.
//
// `themeId` and `member` are the session's own pair: the pet gate, the managed text
// and the planner all key on both, since two live themes may name a member alike.
// The caller converges only a session with no role (src/observe/run.js), so this
// pair is the repository's face, never a per-launch role's member.
export async function convergeCodexProject({
  repoRoot, themeId, member, catalog, themes, petsDir,
}) {
  // No repository is not a failure -- it is most of the filesystem.
  if (!repoRoot) return { changed: false, member, outcome: 'quiet' };

  const target = join(repoRoot, EXCLUDE);

  // THE GATE RUNS FIRST, AND UNCONDITIONALLY. A config that already names this
  // member is NOT evidence the member is installed: swap to a theme that reuses
  // the id and the text matches while the art belongs to the old theme. Gating
  // only on mismatch would skip the diagnostic in the one case that most needs
  // it. Cost is three existsSync probes and one small read -- no subprocess.
  const usable = petUsable({ petsDir, themeId, memberId: member });
  if (!usable.ok) {
    return {
      changed: false, member, outcome: 'actionable',
      reason: `${usable.reason} — run \`familiar install pets\``,
    };
  }

  // The one inspection, before the planner: it spawns no process, so a config that already
  // names this pair costs no git. The zero-byte `.codex` marker reads as no text and goes on
  // to the planner, which has the git it needs to decide whether that marker is tracked.
  let inspected;
  try {
    inspected = inspectCodexConfig(repoRoot);
  } catch (error) {
    return { changed: false, member, outcome: 'error', reason: `${target}: ${error.message}` };
  }
  if (inspected.refusal) return { changed: false, member, outcome: 'error', reason: inspected.refusal };
  if (inspected.text === configText({ themeId, memberId: member })) {
    return { changed: false, member, outcome: 'unchanged' };
  }

  let planned;
  try {
    planned = await planCodexProjectForPath({
      path: repoRoot, pinned: false, catalog, themes, member: { themeId, memberId: member },
    });
  } catch (error) {
    // Only the genuinely exceptional reaches here: a non-regular config, a
    // wedged git. Both are worth saying out loud.
    return { changed: false, member, outcome: 'error', reason: error.message };
  }

  if (planned.conflict) {
    return {
      changed: false, member, outcome: 'actionable',
      reason: `refusing unmanaged project config ${planned.conflict}`,
    };
  }
  if (planned.manual) {
    return {
      changed: false, member, outcome: 'actionable',
      reason: `project config is tracked by Git; set it yourself: ${planned.manual.path}`,
    };
  }
  if (planned.skip) return { changed: false, member, outcome: 'quiet', reason: planned.skip.reason };
  if (planned.missing) return { changed: false, member, outcome: 'quiet' };

  try {
    applyCodexProjectSync({
      configs: [planned.config],
      excludes: planned.exclude ? [planned.exclude] : [],
    });
  } catch (error) {
    return { changed: false, member, outcome: 'error', reason: error.message };
  }
  return { changed: true, member, outcome: 'converged' };
}

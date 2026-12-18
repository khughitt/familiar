import {
  appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, unlinkSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gitContext, projectKeyFor, displayProject } from '../bus/identity.js';
import { resolveIdentity } from '../bus/resolve.js';
import { pinPath } from '../bus/pins.js';
import { lookupProjectColor as defaultLookupProjectColor, NO_PROJECT } from '../bus/project-color.js';
import { lookupFamily as defaultLookupFamily } from '../bus/family.js';
import { ID_RE } from '../bus/id.js';
import { petId } from '../render/codex/pets.js';
import { writeAtomicSync } from './atomic.js';

const MANAGED_HEADER = '# Managed by Familiar. Run `familiar install pets --sync-projects` to update.';
// The per-theme text: `custom:familiar-<theme>--<member>`, each half an id. Each half is
// ID_RE itself, anchors stripped, so this text and petId accept the same ids and cannot
// drift apart; since an id never holds `--`, the split is unambiguous.
const ID = ID_RE.source.replace(/^\^(.*)\$$/, '$1');
if (ID === ID_RE.source) throw new Error('codex: ID_RE must be anchored with ^ and $');
const HEADER = MANAGED_HEADER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const MANAGED_CONFIG = new RegExp(
  `^${HEADER}\\n\\[tui\\]\\npet = "custom:familiar-${ID}--${ID}"\\n$`,
);
// The single-theme text Familiar wrote before pet ids named their theme:
// `custom:familiar-<member>`. Familiar never writes it now, but every byte of it is
// Familiar's own, so it is still managed and is rewritten to the per-theme text. Only the
// exact three lines qualify; a file with anything added or changed is the user's.
const SINGLE_THEME_CONFIG = new RegExp(
  `^${HEADER}\\n\\[tui\\]\\npet = "custom:familiar-${ID}"\\n$`,
);
export const isManagedConfig = (text) => MANAGED_CONFIG.test(text) || SINGLE_THEME_CONFIG.test(text);
export const EXCLUDE = '.codex/config.toml';

// The Codex home this environment selects, absolute even when CODEX_HOME is relative.
/** @param {NodeJS.ProcessEnv} [env] */
export const codexHomePath = (env = process.env) => resolve(env.CODEX_HOME ?? join(homedir(), '.codex'));

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8', timeout: 2_000, killSignal: 'SIGKILL',
  });
  if (result.error) throw result.error;
  return result;
}

function tracked(root, path = EXCLUDE) {
  const result = git(root, ['ls-files', '--error-unmatch', '--', path]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new Error(`git ls-files failed in ${root}: ${result.stderr.trim()}`);
}
// Whether Git tracks the repository's project config (or the `.codex` marker), which makes
// it the user's to set.
export const trackedConfig = (root, path = EXCLUDE) => tracked(root, path);

function excludePath(root) {
  const result = git(root, ['rev-parse', '--git-path', 'info/exclude']);
  if (result.status !== 0) {
    throw new Error(`git rev-parse failed in ${root}: ${result.stderr.trim()}`);
  }
  return resolve(root, result.stdout.trim());
}

const readIfPresent = (path) => existsSync(path) ? readFileSync(path, 'utf8') : null;

const lstatIfPresent = (path) => {
  try { return lstatSync(path); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};

export const notADirectory = (root) => `Codex config path is not a directory: ${join(root, '.codex')}`;

// THE ONE READ OF A PROJECT'S CODEX CONFIG, for the planner, convergence and whoami. Each
// path is lstat'd before it is opened, so a symlink is never followed and a FIFO, whose
// read would block for ever, is never opened. It spawns no process: whether Git tracks what
// is found is the caller's question, asked only where the answer matters.
//
// `text` is the config's, or null when there is none to read. `refusal` is why Familiar will
// not touch the path. `emptyMarker` is the zero-byte `.codex` FILE, which the planner
// migrates into a directory, or refuses as `notADirectory` when Git tracks it.
// An I/O error throws: a hook reports it as an outcome, a foreground command as its failure.
/**
 * @param {string} root
 * @returns {{text: string | null, refusal: string | null, emptyMarker: boolean}}
 */
export function inspectCodexConfig(root) {
  const none = { text: null, refusal: null, emptyMarker: false };
  const configDir = join(root, '.codex');
  const target = join(root, EXCLUDE);
  const dir = lstatIfPresent(configDir);
  if (dir === null) return none;
  if (dir.isSymbolicLink()) return { ...none, refusal: `refusing symlinked Codex config directory ${configDir}` };
  if (dir.isFile() && dir.size === 0) return { ...none, emptyMarker: true };
  if (!dir.isDirectory()) return { ...none, refusal: notADirectory(root) };
  const file = lstatIfPresent(target);
  if (file === null) return none;
  if (file.isSymbolicLink()) return { ...none, refusal: `refusing symlinked project config ${target}` };
  if (!file.isFile()) return { ...none, refusal: `Codex project config is not a regular file: ${target}` };
  return { ...none, text: readFileSync(target, 'utf8') };
}

function assertExcludeTarget(path) {
  const file = lstatIfPresent(path);
  if (file?.isSymbolicLink()) throw new Error(`refusing symlinked Git exclude file ${path}`);
  if (file && !file.isFile()) throw new Error(`Git exclude path is not a regular file: ${path}`);
}

export const selectionText = ({ themeId, memberId }) => `[tui]\npet = "custom:${petId(themeId, memberId)}"\n`;
export const configText = (member) => `${MANAGED_HEADER}\n${selectionText(member)}`;

// ONE TARGET, ONE BLAST RADIUS. The hook calls this directly, so a refusal here
// must describe THIS repository and nothing else. `planCodexProjectSync` keeps
// its machine-wide behaviour by calling this in a loop -- an explicit,
// user-invoked, foreground command is the right place for that; a hook is not.
//
// THE CATALOG IS NOT NARROWED. `resolveIdentity` matches pins by remote, then
// path, then project name, over the WHOLE catalog. Passing only the pin that
// matched this path would silently change which pin wins.
//
// A CONFLICT IS RETURNED, NOT THROWN, and `target` comes back on every outcome
// that got as far as a repository root. Both exist for the caller's benefit: the
// machine-wide command aggregates conflicts and must deduplicate targets across
// ALL outcomes -- a repository that is both pinned and `cwd` was reported once
// before this split, and must stay reported once.
//
// `member` is a `{ themeId, memberId }` pair, and so is the `member` every outcome
// carries: two live themes may name a member alike, and the pet id keys on both.
/**
 * @param {object} options
 * @param {string} options.path
 * @param {boolean} options.pinned
 * @param {any} options.catalog
 * @param {any} options.themes
 * @param {{themeId: string, memberId: string} | null} [options.member]
 * @param {typeof defaultLookupProjectColor} [options.lookupProjectColor]
 * @param {typeof defaultLookupFamily} [options.lookupFamily]
 */
export async function planCodexProjectForPath({
  path, pinned, catalog, themes, member: givenMember = null,
  lookupProjectColor = defaultLookupProjectColor, lookupFamily = defaultLookupFamily,
}) {
  if (!existsSync(path)) return { missing: path };
  if (!statSync(path).isDirectory()) throw new Error(`identity path is not a directory: ${path}`);

  const { remote, repoRoot, repositoryRoot } = await gitContext(path);
  // A repository is what makes the current directory a PROJECT. Without this, running the
  // command from a home directory would aim at `~/.codex/config.toml` -- the user-wide Codex
  // config -- and rewrite it as a Familiar-managed file. A pinned path stays exempt: pinning
  // is an explicit choice about a specific directory.
  if (!pinned && !repoRoot) return { skip: { path, reason: 'not a Git repository' }, warnings: [] };

  const root = repoRoot ?? path;
  if (!pinned && join(root, EXCLUDE) === join(codexHomePath(), 'config.toml')) {
    return { skip: { path: root, reason: 'its Codex config is the user-wide one' }, warnings: [] };
  }

  const target = join(root, EXCLUDE);
  const isTracked = repoRoot ? tracked(root) : false;
  // A tracked config is the user's: it is never inspected, only named back to them below.
  const { text: current, refusal, emptyMarker } = isTracked
    ? { text: null, refusal: null, emptyMarker: false }
    : inspectCodexConfig(root);
  if (refusal) throw new Error(refusal);
  if (emptyMarker && repoRoot && tracked(root, '.codex')) throw new Error(notADirectory(root));

  // A SUPPLIED MEMBER IS THE ANSWER, NOT A HINT. The hook has already resolved
  // identity for this session and has already checked THAT member's assets. If
  // this function resolved its own, the gate and the write could name different
  // members -- verifying one pet's art and selecting another, which is the exact
  // broken selection the gate exists to prevent.
  const { color: projectColor, root: registeredRoot, warnings } = givenMember === null && repoRoot
    ? await lookupProjectColor(repoRoot)
    : NO_PROJECT;
  // THE REPOSITORY'S FACE: its family's theme and `role: null`. This file is read by
  // every later launch in the repository, so no session's role belongs in it; a null
  // registered root (unregistered, or tasks absent) has no family file to read.
  let member = givenMember;
  if (member === null) {
    const family = registeredRoot === null ? null : await lookupFamily(registeredRoot);
    const identity = resolveIdentity({
      projectKey: projectKeyFor({ remote, repositoryRoot, cwd: path }),
      project: displayProject({ repoRoot, cwd: path }),
      remote, repoRoot, repositoryRoot, projectColor, family, role: null, catalog, themes,
    });
    member = { themeId: identity.theme, memberId: identity.member };
  }

  if (isTracked) {
    return { target, member, warnings, manual: { path: target, setting: selectionText(member) } };
  }

  if (current !== null && !isManagedConfig(current)) {
    return { target, member, warnings, conflict: target };
  }

  let exclude = null;
  if (repoRoot) {
    const excludeTarget = excludePath(root);
    assertExcludeTarget(excludeTarget);
    exclude = { path: excludeTarget };
  }

  return {
    target,
    member,
    warnings,
    config: {
      root,
      path: target,
      before: current,
      text: configText(member),
      replaceEmptyMarker: emptyMarker,
      gitBacked: Boolean(repoRoot),
    },
    exclude,
  };
}

// The identity pins are the CONFIGURED targets; `cwd` is the one the user is standing in.
// Syncing pins alone makes `--sync-projects` a no-op on a fresh machine -- `identities.yaml`
// does not exist until someone pins a path, so the documented way to select a pet does
// nothing on exactly the machines that have never selected one. The current project is
// therefore a target too, and takes the same route as a pin: same refusals, same conflict
// rules, same exclusion. Pins are processed first, so an explicit pin still wins.
/**
 * @param {object} options
 * @param {any} options.catalog
 * @param {any} options.themes
 * @param {string | null} [options.cwd]
 * @param {typeof defaultLookupProjectColor} [options.lookupProjectColor]
 * @param {typeof defaultLookupFamily} [options.lookupFamily]
 */
export async function planCodexProjectSync({
  catalog, themes, cwd = null,
  lookupProjectColor = defaultLookupProjectColor, lookupFamily = defaultLookupFamily,
}) {
  const warnings = new Set();
  const configs = [];
  const excludes = [];
  const manual = [];
  const missing = [];
  const seen = new Set();
  const seenExcludes = new Set();
  const conflicts = [];
  const targets = [];
  for (const pin of catalog.identities) {
    if (pin.path) targets.push({ path: pinPath(pin.path), pinned: true });
  }
  if (cwd !== null) targets.push({ path: resolve(cwd), pinned: false });
  let unpinnedSkip = null;

  for (const { path, pinned } of targets) {
    const planned = await planCodexProjectForPath({
      path, pinned, catalog, themes, lookupProjectColor, lookupFamily,
    });

    if ('missing' in planned) { missing.push(planned.missing); continue; }
    for (const warning of planned.warnings) warnings.add(warning);
    if (planned.skip) { if (!pinned) unpinnedSkip = planned.skip; continue; }

    // DEDUPE BEFORE DISPATCH, not after. A repository that is both pinned and
    // the current directory arrives twice, and every outcome -- managed,
    // tracked, conflicting -- must be reported exactly once.
    if (seen.has(planned.target)) continue;
    seen.add(planned.target);

    if (planned.conflict) { conflicts.push(planned.conflict); continue; }
    if (planned.manual) { manual.push(planned.manual); continue; }

    configs.push(planned.config);
    if (planned.exclude && !seenExcludes.has(planned.exclude.path)) {
      seenExcludes.add(planned.exclude.path);
      excludes.push(planned.exclude);
    }
  }

  if (conflicts.length) {
    throw new Error(`refusing unmanaged project config ${conflicts.join(', ')}`);
  }
  return { configs, excludes, manual, missing, unpinnedSkip, warnings: [...warnings] };
}

export function applyCodexProjectSync(plan) {
  const assertUnchanged = ({ root, path, before, replaceEmptyMarker, gitBacked }) => {
    if (gitBacked && (tracked(root) || (replaceEmptyMarker && tracked(root, '.codex')))) {
      throw new Error(`project config changed after preflight: ${path}`);
    }
    const { text, refusal, emptyMarker } = inspectCodexConfig(root);
    if (refusal) throw new Error(refusal);
    if (emptyMarker !== replaceEmptyMarker || text !== before) {
      throw new Error(`project config changed after preflight: ${path}`);
    }
  };
  for (const config of plan.configs) assertUnchanged(config);

  for (const { path } of plan.excludes) {
    assertExcludeTarget(path);
    mkdirSync(dirname(path), { recursive: true });
    const current = readIfPresent(path) ?? '';
    if (!current.split(/\r?\n/).includes(EXCLUDE)) {
      appendFileSync(path, `${current === '' || current.endsWith('\n') ? '' : '\n'}${EXCLUDE}\n`);
    }
  }

  for (const config of plan.configs) {
    assertUnchanged(config);
    const { path, text } = config;
    if (config.replaceEmptyMarker) unlinkSync(dirname(path));
    mkdirSync(dirname(path), { recursive: true });
    writeAtomicSync(path, text);
  }
}

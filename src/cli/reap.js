// `reap`: prune relay's registry, then everything Familiar keeps for sessions that are gone.
import { join } from 'node:path';
import { reapRegistry, readSnapshot } from 'relay';
import { paths as resolvePaths } from '../bus/paths.js';
import { defaultProcessOps } from '../bus/proc.js';
import { readSessions, writeSessions } from '../bus/sessions.js';
import { withLock } from '../bus/lock.js';
import { sweepTemps } from '../bus/temp-sweep.js';
import { reconcile } from '../observe/run.js';
import { emitTransition } from '../observe/emission.js';
import { resetOrphanedTerminals } from '../observe/orphan-reset.js';
import { pruneLedgers } from '../render/term/ledger-prune.js';
import { pruneRenders, renderCacheDir } from '../render/term/render-cache.js';
import { pruneStatusline } from '../render/term/stagecache.js';
import { pruneTerminalOwners } from '../render/term/terminal-owner.js';

export async function reap({ deps: given }) {
  const deps = { renderProcess: defaultProcessOps, now: Date.now, ...given };
  const { paths, renderProcess, now } = deps;
  const lock = deps.lockWith ?? withLock;
  deps.lockWith = (path, fn, options) => lock(path, fn, {
    ...options, now, startTimeOf: renderProcess.startTimeOf,
    isAlive: renderProcess.lockHolderAlive ?? renderProcess.ownerAlive,
  });
  const { reaped } = await deps.relay.reapRegistry();
  const { awaiting, lines } = await reconcile({ deps });
  const ended = [];
  const ownerAlive = (pid, stamp) => renderProcess.ownerAlive(pid, stamp);
  const before = await readSessions(paths.sessionsPath);
  await resetOrphanedTerminals({
    ended: before.ended, sessions: before.sessions,
    emitTransition: deps.emitTransition ?? emitTransition,
    paths, renderProcess, hookEnv: deps.env ?? process.env, lockWith: deps.lockWith,
  });
  const sessions = await deps.lockWith(paths.presentationLockPath, async () => {
    const current = await readSessions(paths.sessionsPath);
    for (const [sid, record] of Object.entries(current.ended)) {
      if (ownerAlive(record.pid, { starttime: record.starttime })) continue;
      delete current.ended[sid];
      ended.push(sid);
    }
    if (ended.length) await writeSessions(paths.sessionsPath, current);
    return current.sessions;
  });
  const { removed } = await pruneLedgers({
    transmitDir: paths.transmitDir, agents: sessions, ownerAlive,
    startTimeOf: renderProcess.startTimeOf, lockWith: deps.lockWith, now,
  });
  await pruneTerminalOwners({ transmitDir: paths.transmitDir, ownerAlive, lockWith: deps.lockWith });
  const statusline = pruneStatusline({
    stateDir: paths.stateDir, sessionIds: Object.keys(sessions), now: now(),
    pidAlive: (pid) => renderProcess.pidExists(pid),
  });
  const { removed: renders } = await pruneRenders({ stateDir: paths.stateDir, sessions });
  const { removed: swept } = await sweepTemps({
    dirs: [
      paths.stateDir, paths.transmitDir, join(paths.transmitDir, 'terminals'),
      renderCacheDir(paths.stateDir),
      // The status line's session files (a render cancelled mid-write) and stage caches.
      join(paths.stateDir, 'statusline'), join(paths.stateDir, 'statusline', 'tasks'),
    ],
    pidExists: renderProcess.pidExists, now,
  });
  return { reaped, awaiting, ended, pruned: removed.length, renders: renders.length, swept: swept.length,
    statusline,
    lines: lines.map((line) => line.replace(/^familiar: observe:/, 'familiar: reap:')) };
}

/** @param {import('./options.js').Invocation} invocation */
export async function reapCommand({ mode }) {
  const { lines, ...result } = await reap({
    deps: { paths: resolvePaths(), relay: { reapRegistry, readSnapshot } },
  });
  for (const line of lines) process.stderr.write(`${line}\n`);
  if (lines.length) process.exitCode = 1;
  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const { reaped, awaiting, ended, pruned, renders, swept, statusline } = result;
  if (reaped.length > 0) process.stdout.write(`reaped ${reaped.join(' ')}\n`);
  if (awaiting.length > 0) process.stdout.write(`awaiting ${awaiting.join(' ')}\n`);
  if (ended.length > 0) process.stdout.write(`ended ${ended.join(' ')}\n`);
  if (pruned > 0) process.stdout.write(`pruned ${pruned} transmission ledger(s)\n`);
  if (renders > 0) process.stdout.write(`pruned ${renders} cached status line(s)\n`);
  if (swept > 0) process.stdout.write(`swept ${swept} orphaned temp file(s)\n`);
  if (statusline > 0) process.stdout.write(`pruned ${statusline} status line file(s)\n`);
}

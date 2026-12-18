// A session whose owner died without a session-end (agy has no such hook; any harness
// after a crash) leaves its tint in the terminal, and the dead owner's /proc fd cannot be
// written. The record's `holders` (the agent's parent plus contiguous ancestors on that
// same outer terminal, nearest first) still hold the pty: reset through the nearest
// surviving holder, only while it is the same live process and no recorded holder of the
// ended session serves a live session. The holder is a surrogate owner and uses the
// default stdout target.
const sameProcess = (a, b) => a.pid === b.pid && a.starttime === b.starttime;

export async function resetOrphanedTerminals({
  ended, sessions, emitTransition, paths, renderProcess, hookEnv, lockWith,
}) {
  const handled = [];
  const liveProcesses = Object.values(sessions).flatMap((record) => [...(record.holders ?? []), record]);
  for (const [sid, record] of Object.entries(ended)) {
    const candidates = record.holders ?? [];
    if (candidates.length === 0) continue;
    if (renderProcess.ownerAlive(record.pid, { starttime: record.starttime })) continue;
    if (candidates.some((candidate) => liveProcesses.some((live) => sameProcess(live, candidate)))) continue;
    const holder = candidates.find((candidate) => renderProcess.ownerAlive(candidate.pid, { starttime: candidate.starttime }));
    if (!holder) continue;
    const outcome = await emitTransition({
      prev: { ...record, pid: holder.pid, starttime: holder.starttime }, next: null, intent: null,
      seq: record.seq, paths, renderProcess, hookEnv, lockWith,
    });
    if (outcome.kind === 'ended') handled.push(sid);
  }
  return handled;
}

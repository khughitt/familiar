// The one desktop attention coordinator: a singleton that owns Niri attribution, the
// lock-free workspace feed, the heartbeat, and toast delivery. Its parts run on
// separate paths on purpose. The workspace feed is published straight from Niri's
// event stream, so a switcher never waits on the presentation lock, the theme or
// notification IPC. The heartbeat has its own file and timer, so a held lock or a
// quiet desktop never looks like a dead coordinator. Attention work is debounced,
// takes the lock only for a real change, and does its IPC outside it.
// Current behavior: docs/attention.md#coordinator-feed-and-health.
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { reduceAttention } from '../../src/attention/model.js';
import {
  carriedCrashes, mutateAttention, normaliseCrashes, readAttention, readHealthRecord, writeHealth,
} from '../../src/attention/store.js';
import { readJson, writeJsonAtomic } from '../../src/bus/store.js';
import { withLock } from '../../src/bus/lock.js';
import { popupKindsOf } from '../../src/config.js';
import { readDnd, sendToast } from '../noctalia/adapter.js';
import { projectDesktop, resolvePresentations } from './attention.js';
import { createLatestWriter, niriWorkspacesPath, reduceTopology } from './topology.js';
import { createResyncFilter } from './window.js';

const DEBOUNCE_MS = 100;
// However steady the triggers, a scheduled pass runs within this long of the first.
const DEBOUNCE_MAX_MS = 500;
const FRESHNESS_MS = 1000;
const HEARTBEAT_MS = 2000;
const WINDOWS_TIMEOUT_MS = 2000;
// After the event stream's lines end: how long its child may take to report its close,
// and, when a signal the coordinator did not send killed it, how long the coordinator's
// own stop signal may take to follow (a group stop signals both at once). When the
// stream closes on EOF (such as Niri dropping a stalled client), reconnect in process
// with bounded backoff; the budget resets once a stream stays connected long enough.
const STREAM_CLOSE_MS = 1000;
const STOP_SIGNAL_MS = 1000;
const STREAM_RECONNECT_DELAYS_MS = [100, 250, 500, 1000];
const STREAM_STABLE_MS = 5000;

const SUMMARY = {
  'needs-input': 'Agent needs input',
  'needs-approval': 'Approval requested — response unconfirmed',
  error: 'Agent error',
  completion: 'Agent finished its turn',
};

const queuedIds = (state) => Object.values(state.episodes)
  .filter((episode) => ['popup', 'toast'].some((surface) => ['pending', 'eligible'].includes(episode.delivery[surface].status)))
  .map((episode) => episode.id);

// What attribution depends on. Focus and activity flags change constantly and are the
// focus path's business, so they never make a resync rewrite the attention file.
const attribution = (desktop) => JSON.stringify({
  instanceId: desktop.instanceId, status: desktop.status, dnd: desktop.dnd, origins: desktop.origins,
  enrichment: desktop.enrichment,
  workspaces: desktop.workspaces.map(({ id, idx, name, output }) => ({ id, idx, name, output })),
});
const unclassified = (state) => Object.values(state.episodes).some((episode) => !episode.closed
  && episode.delivery.popup.status === 'pending' && episode.delivery.toast.status === 'pending');
const unseenOnFocused = (state, desktop) => {
  if (desktop.status !== 'known') return false;
  const focused = desktop.workspaces.find((workspace) => workspace.is_focused)?.id ?? null;
  if (focused === null) return false;
  return Object.values(state.episodes).some((episode) => !episode.closed && !episode.seen && !episode.dismissed
    && episode.rootKey !== null && desktop.origins[episode.rootKey]?.workspaceId === focused);
};

// Generic text only: kinds, counts, project labels and the workspace label. A toast
// about exactly one episode also carries that agent's close-up for the episode's state,
// when its member has a profile set; a grouped toast names no one agent, so it has none.
function toastFor(state, ids) {
  const episodes = ids.map((id) => state.episodes[id]);
  const kinds = new Set(episodes.map((episode) => episode.kind));
  const onlyCompletions = kinds.size === 1 && kinds.has('completion');
  const summary = episodes.length === 1 ? SUMMARY[episodes[0].kind]
    : onlyCompletions ? `${episodes.length} agent turns finished` : `${episodes.length} agents need attention`;
  const projects = [...new Set(episodes.map((episode) => state.desktop.enrichment[episode.id]?.project ?? 'agent session'))];
  // Attribution may change between reservation and the last send in a burst.
  const targets = episodes.map(({ rootKey }) => rootKey === null ? undefined : state.desktop.origins[rootKey]?.workspaceId);
  const shared = targets[0];
  const workspace = typeof shared === 'string' && /^(0|[1-9][0-9]*)$/.test(shared)
    && Number.isSafeInteger(Number(shared)) && targets.every((id) => id === shared)
    && state.desktop.workspaces.find((row) => row.id === shared);
  const colors = episodes.map(({ id }) => {
    const color = state.desktop.enrichment[id]?.color;
    return typeof color === 'string' ? color.toLowerCase() : null;
  });
  const base = colors[0];
  const color = base && /^#[0-9a-f]{6}$/.test(base) && colors.every((value) => value === base) ? base.slice(1) : 'none';
  const kind = episodes.length === 1 ? episodes[0].kind : onlyCompletions ? 'group-completion' : 'group-attention';
  const category = 'x-familiar.v1.' + kind + '.' + (workspace ? workspace.id : 'none') + '.' + color;
  const where = workspace ? `workspace ${workspace.name ?? workspace.idx}` : 'workspace unknown';
  const payload = { app_name: 'familiar', summary, body: `${projects.join(', ')} · ${where}`, urgency: onlyCompletions ? 'low' : 'normal', category };
  const closeUp = episodes.length === 1 ? state.desktop.enrichment[episodes[0].id]?.closeUp : null;
  return typeof closeUp === 'string' ? { ...payload, icon: closeUp } : payload;
}

// One attention pass: windows, DND and identity are read outside the lock; the desktop
// projection is written under it only when attribution actually changed; then toasts.
function attentionPass({ paths, execFile, lockWith, loadContext, loadConfig, relay, clock, instanceId, log, syncWindows, topology, stopped }) {
  const mutate = (fn) => mutateAttention({ paths, lockWith }, fn);
  let dnd;
  let dndError = null;
  let configError = null;
  let lastDiagnostics = '';

  // The kinds config.yaml lets the popup play, read before each classification so an
  // edit applies to the next episodes classified. A config that does not load plays no
  // popup, as off does, and says why once.
  const readPopupKinds = () => loadConfig().then((config) => {
    configError = null;
    return popupKindsOf(config);
  }, (error) => {
    if (error.message !== configError) log(`config: ${error.message}; no popups until it loads`);
    configError = error.message;
    return [];
  });

  // The event stream runs independently. A queued pass cannot refresh the
  // snapshot used by a burst already in progress.
  let placementsChanged = false;
  const invalidate = () => { placementsChanged = true; };
  const resync = async () => {
    placementsChanged = false;
    if (stopped()) return;
    let windows = [];
    try {
      const { stdout } = await execFile('niri', ['msg', '-j', 'windows'], { timeout: WINDOWS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
      windows = JSON.parse(stdout);
      if (!Array.isArray(windows)) throw new Error('reply is not a list');
    } catch (error) {
      // No mapping is better than a stale one: attribution is withdrawn, not kept.
      windows = [];
      log(`windows: ${error.message}`);
    }
    if (syncWindows) await syncWindows(windows).catch((error) => log(error.message));
    dnd = await readDnd({ execFile }).then((answer) => {
      dndError = null;
      return answer;
    }, (error) => {
      if (error.message !== dndError) log(error.message);
      dndError = error.message;
      return 'unknown';
    });
    const popupKinds = await readPopupKinds();
    const intent = (await readJson(paths.intentPath).catch(() => null)) ?? {};
    const view = await readAttention(paths);
    const { presentations, diagnostics } = await resolvePresentations({ state: view, intent, loadContext });
    if (diagnostics.join('\n') !== lastDiagnostics) {
      lastDiagnostics = diagnostics.join('\n');
      for (const line of diagnostics) log(line);
    }
    const current = topology();
    const workspaces = current?.connected ? current.workspaces : null;
    const desktopFor = (state) => projectDesktop({
      state, windows, workspaces, presentations, dnd, popupKinds, instanceId, now: clock.now(), ancestors: relay.ancestors,
    });
    const projected = desktopFor(view);
    if (attribution(view.desktop) !== attribution(projected)
      || (projected.status === 'known' && unclassified(view))
      || unseenOnFocused(view, projected)) {
      // Re-projected from the locked state, so a source captured meanwhile is
      // classified with its own origin rather than as unmapped.
      await mutate(async (state) => reduceAttention(state, desktopFor(state)));
    }
    await dispatchToasts();
  };

  // One claim reserves every eligible toast before any IPC; then one summary per
  // workspace, each rechecked just before its send so dismissed or closed work is
  // never announced. A send already started is allowed to finish.
  const dispatchToasts = async () => {
    if (dnd !== 'off' || stopped()) return;
    const view = await readAttention(paths);
    if (view.desktop.instanceId !== instanceId || view.desktop.status !== 'known' || view.desktop.dnd !== 'off') return;
    if (!Object.values(view.episodes).some((episode) => !episode.closed && !episode.dismissed && episode.delivery.toast.status === 'eligible')) return;
    const token = randomUUID();
    const { state, result } = await mutate(async (locked) => reduceAttention(locked, {
      type: 'claim', surface: 'toast', consumerId: instanceId, token, now: clock.now(),
    }));
    if (result.token === null) return;
    const groups = new Map();
    for (const id of result.ids) {
      const rootKey = state.episodes[id].rootKey;
      const where = (rootKey === null ? undefined : state.desktop.origins[rootKey]?.workspaceId) ?? '';
      groups.set(where, [...(groups.get(where) ?? []), id]);
    }
    const settle = (ids, outcome) => mutate(async (locked) => reduceAttention(locked, {
      type: 'finish', surface: 'toast', token, outcome, ids, now: clock.now(),
    }));
    for (const ids of groups.values()) {
      let current;
      let live = ids;
      while (live.length) {
        current = await readAttention(paths);
        const dropped = live.filter((id) => {
          const episode = current.episodes[id];
          return !episode || episode.closed || episode.dismissed || episode.delivery.toast.token !== token;
        });
        if (!dropped.length) break;
        live = live.filter((id) => !dropped.includes(id));
        // A second dismissal can win this lock. Re-read before starting IPC.
        await settle(dropped, 'suppressed');
      }
      if (live.length === 0) continue;
      if (placementsChanged || !topology()?.connected) current.desktop.origins = {};
      let outcome = 'delivered';
      try {
        await sendToast({ payload: toastFor(current, live), execFile });
      } catch (error) {
        log(error.message);
        outcome = 'failed';
      }
      await settle(live, outcome);
    }
  };

  // DND has no event of its own: it is polled, and a change triggers a pass.
  const dndChanged = async () => {
    const answer = await readDnd({ execFile }).catch(() => 'unknown');
    return answer !== dnd;
  };

  return { resync, dndChanged, readPopupKinds, invalidate };
}

// Whatever an earlier instance reserved may or may not have been shown, and what it
// had queued is history now. Neither is replayed.
const recover = ({ paths, lockWith, instanceId, clock }) => mutateAttention({ paths, lockWith }, async (state) => reduceAttention(state, {
  type: 'recover', instanceId, ids: queuedIds(state), now: clock.now(),
}));
// What a start gave up, so the journal shows what each crash cost.
const recovered = ({ result }) => `recover: suppressed ${result.suppressedIds.length} queued, ${result.uncertainIds.length} uncertain`;

const SINGLETON = { staleMs: Infinity, retries: 1 };
const refused = (error) => /could not acquire lock/.test(error.message);

export async function runCoordinator({
  paths, relay, execFile, watch, clock, signals, writeAtomic = writeJsonAtomic, stderr,
  eventStream, lockWith = withLock, loadContext, loadConfig, liveEpoch, instanceId = randomUUID(), owner,
  syncWindows = null,
}) {
  try {
    // Held for the coordinator's whole life. Only a dead holder is reclaimed: a live
    // one is never stale however long it has run.
    return await lockWith(paths.attentionCoordinatorLockPath, () => lifetime({
      paths, relay, execFile, watch, clock, signals, writeAtomic, stderr, eventStream, lockWith,
      loadContext, loadConfig, liveEpoch, instanceId, owner, syncWindows,
    }), SINGLETON);
  } catch (error) {
    if (refused(error)) throw new Error('attention: another coordinator is already running');
    throw error;
  }
}

async function lifetime({
  paths, relay, execFile, watch, clock, signals, writeAtomic, stderr, eventStream, lockWith,
  loadContext, loadConfig, liveEpoch, instanceId, owner, syncWindows,
}) {
  const log = (message) => stderr.write(`familiar-niri: ${message}\n`);
  const epoch = liveEpoch();
  let exitCode = null;
  let finished;
  const done = new Promise((resolve) => { finished = resolve; });
  const stop = (code) => {
    if (exitCode !== null) return;
    exitCode = code;
    finished();
  };
  // Registered before recovery, which can wait on the presentation lock: a stop that
  // arrives meanwhile takes effect when recovery returns, before anything has started.
  const onSignal = () => stop(0);
  const unregister = () => {
    signals.off('SIGTERM', onSignal);
    signals.off('SIGINT', onSignal);
  };
  signals.on('SIGTERM', onSignal);
  signals.on('SIGINT', onSignal);
  try {
    // Read under the singleton lock and before recovery, so no other coordinator can
    // change the record meanwhile.
    const carried = carriedCrashes(await readHealthRecord(paths), epoch);
    if (carried.unusable) log('health record unusable; crash history reset');
    let history = carried.crashedAt;
    log(recovered(await recover({ paths, lockWith, instanceId, clock })));
    if (exitCode !== null) return 0;

    const feed = createLatestWriter({ path: niriWorkspacesPath(paths), writeAtomic, onError: (error) => log(`workspace feed: ${error.message}`) });
    /** @type {ReturnType<typeof reduceTopology>} */
    let topology = null;
    const mutate = (fn) => mutateAttention({ paths, lockWith }, fn);
    const pass = attentionPass({
      paths, execFile, lockWith, loadContext, loadConfig, relay, clock, instanceId, log, syncWindows,
      topology: () => topology, stopped: () => exitCode !== null,
    });
    const resync = pass.resync;
    const pollDnd = async () => {
      if (await pass.dndChanged() && exitCode === null) schedule();
    };

    // Each heartbeat restates the carried history against the clock reading that becomes
    // its `writtenAt`. Every write still in flight is tracked, and the last one that
    // landed is what a clean stop marks stopped.
    let lastWritten = /** @type {import('../../src/attention/store.js').HealthRecord | null} */ (null);
    let inFlight = Promise.resolve();
    const beat = () => {
      const now = clock.now();
      history = normaliseCrashes(history, now);
      /** @type {import('../../src/attention/store.js').HealthRecord} */
      const health = { schema: 2, instanceId, epoch, owner, writtenAt: now, stopped: false, crashedAt: history };
      const write = writeHealth({ paths, writeAtomic, health })
        .then(() => { lastWritten = health; }, (error) => log(`heartbeat: ${error.message}`));
      inFlight = Promise.all([inFlight, write]).then(() => {});
    };

    let chain = Promise.resolve();
    let pending = null;
    let pendingSince = null;
    const run = (task) => {
      chain = chain.then(task).catch((error) => log(`attention: ${error.message}`));
      return chain;
    };
    // Trailing debounce, capped: each trigger pushes the pass back by DEBOUNCE_MS, but
    // never past DEBOUNCE_MAX_MS after the first trigger it is still waiting on.
    function schedule() {
      if (exitCode !== null) return;
      const now = clock.now();
      pendingSince ??= now;
      clock.clearTimeout(pending);
      pending = clock.setTimeout(() => {
        pending = null;
        pendingSince = null;
        run(resync);
      }, Math.min(DEBOUNCE_MS, pendingSince + DEBOUNCE_MAX_MS - now));
    }

    // A visit marks seen only what it found unseen there, rechecked under the lock; with
    // nothing unseen on the focused workspace no lock is taken at all.
    let focusChain = Promise.resolve();
    const onFocus = async (workspaceId) => {
      const view = await readAttention(paths);
      const seenIds = Object.values(view.episodes).filter((episode) => !episode.closed && !episode.seen && !episode.dismissed
        && episode.rootKey !== null && view.desktop.origins[episode.rootKey]?.workspaceId === workspaceId).map((episode) => episode.id);
      if (seenIds.length === 0) return;
      const rows = topology?.connected ? topology.workspaces : null;
      // A visit can classify an episode captured since the last pass.
      const popupKinds = await pass.readPopupKinds();
      await mutate(async (state) => reduceAttention(state, {
        type: 'desktop', ...state.desktop, ...(rows ? { workspaces: rows } : {}), popupKinds, seenIds, now: clock.now(),
      }));
    };

    const watched = new Set([basename(paths.sessionsPath), basename(paths.intentPath), basename(paths.attentionPath)]);
    const watcher = watch(paths.stateDir, (_event, file) => {
      if (watched.has(file)) schedule();
    });

    beat();
    const heartbeat = clock.setInterval(() => {
      beat();
      pollDnd();
    }, HEARTBEAT_MS);
    const freshness = clock.setInterval(() => {
      if (topology !== null) feed.publish({ ...topology, writtenAt: clock.now() });
    }, FRESHNESS_MS);
    run(resync);

    let stream = null;
    // Set once the coordinator closes the active stream itself, so a signal it sent is
    // never taken for a stop from outside.
    let closedStream = false;
    const closeStream = () => {
      if (stream === null) return;
      closedStream = true;
      stream.close();
    };
    let streamTimer = null;
    let reconnectAttempts = 0;
    let connectedAt = null;

    const openStream = () => {
      if (exitCode !== null) return;
      const current = eventStream();
      stream = current;
      closedStream = false;
      const shouldResync = createResyncFilter();

      // The lines end before the child's `close` reports how it ended. A child killed by
      // a SIGTERM or SIGINT the coordinator did not send is most likely a group stop
      // whose signal to this process is still on its way: that stop is clean. An EOF
      // exit (such as Niri disconnecting a slow client during a stall) reconnects in
      // process with bounded backoff, leaving repeated failures and every other end to
      // supervision.
      const streamEnded = async () => {
        const how = await Promise.race([current.ended, new Promise((resolve) => {
          streamTimer = clock.setTimeout(() => resolve(null), STREAM_CLOSE_MS);
        })]);
        clock.clearTimeout(streamTimer);
        streamTimer = null;
        if (exitCode !== null) return;
        if (how === null) {
          log(`niri event stream closed but its process was still running after ${STREAM_CLOSE_MS} ms`);
          closeStream();
          stop(1);
          return;
        }
        if (stream === current) stream = null;
        const { code, signal } = how;
        if (!closedStream && (signal === 'SIGTERM' || signal === 'SIGINT')) {
          streamTimer = clock.setTimeout(() => {
            streamTimer = null;
            log(`niri event stream killed by ${signal}, and no stop signal followed within ${STOP_SIGNAL_MS} ms`);
            stop(1);
          }, STOP_SIGNAL_MS);
          return;
        }
        const end = signal !== null ? `killed by ${signal}` : code !== null ? `exit code ${code}` : 'spawn error';
        if (signal === null && code !== null) {
          if (connectedAt !== null && clock.now() - connectedAt >= STREAM_STABLE_MS) reconnectAttempts = 0;
          connectedAt = null;
          if (reconnectAttempts < STREAM_RECONNECT_DELAYS_MS.length) {
            const delay = STREAM_RECONNECT_DELAYS_MS[reconnectAttempts];
            reconnectAttempts += 1;
            if (topology !== null && topology.connected) {
              topology = { ...topology, connected: false, writtenAt: clock.now() };
              feed.publish(topology);
            }
            log(`niri event stream closed (${end}); reconnecting in ${delay} ms (attempt ${reconnectAttempts}/${STREAM_RECONNECT_DELAYS_MS.length})`);
            streamTimer = clock.setTimeout(() => {
              streamTimer = null;
              openStream();
            }, delay);
            return;
          }
          log(`niri event stream closed (${end}); reconnect failed after ${reconnectAttempts} attempts`);
          stop(1);
          return;
        }
        log(`niri event stream closed (${end})`);
        stop(1);
      };

      const consumed = (async () => {
        for await (const line of current.lines) {
          if (exitCode !== null) return null;
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue; // a non-JSON banner line
          }
          try {
            const wasConnected = topology?.connected === true;
            const next = reduceTopology(topology, event, { now: clock.now(), instanceId, epoch });
            if (next !== topology) {
              topology = next;
              feed.publish(topology);
            }
            if (!wasConnected && topology?.connected === true) {
              connectedAt = clock.now();
              if (reconnectAttempts > 0) log('niri event stream reconnected');
            }
          } catch (error) {
            return { failure: error.message };
          }
          const activated = event.WorkspaceActivated;
          if (activated?.focused === true) {
            focusChain = focusChain.then(() => onFocus(String(activated.id))).catch((error) => log(`focus: ${error.message}`));
          }
          if (shouldResync(event)) {
            pass.invalidate();
            schedule();
          }
        }
        return { failure: null };
      })();

      consumed.then((result) => {
        if (result === null || exitCode !== null) return;
        if (result.failure !== null) {
          log(result.failure);
          stop(1);
          return;
        }
        streamEnded();
      });
    };

    openStream();

    await done;
    clock.clearInterval(heartbeat);
    clock.clearInterval(freshness);
    clock.clearTimeout(pending);
    clock.clearTimeout(streamTimer);
    watcher.close();
    closeStream();
    unregister();
    // A heartbeat already started lands before anything that follows, so it can never
    // replace the final record.
    await inFlight;
    if (exitCode !== 0 && topology !== null) await feed.publish({ ...topology, connected: false, writtenAt: clock.now() });
    await chain;
    await focusChain;
    await feed.idle();
    // A clean stop marks the last heartbeat that landed as stopped, its `writtenAt` and
    // history unchanged, so a stopped coordinator is not refreshed into looking healthy.
    // With none, the predecessor's record stands. A failed write leaves `stopped` false,
    // counted as the crash it then looks like.
    if (exitCode === 0 && lastWritten !== null) {
      await writeHealth({ paths, writeAtomic, health: { ...lastWritten, stopped: true } })
        .catch((error) => log(`final heartbeat: ${error.message}`));
    }
    return exitCode;
  } finally {
    // Also on a stop during recovery and on a throw before the main loop.
    unregister();
  }
}

// `familiar-niri sync`: one attention pass from a workspace query, as a short-lived
// coordinator. It recovers like any other instance, so it never replays a queue; while
// a long-running coordinator holds the singleton it leaves attention to that one.
export async function syncOnce({
  paths, relay, execFile, clock, stderr, lockWith = withLock, loadContext, loadConfig, liveEpoch,
  instanceId = randomUUID(),
}) {
  const log = (message) => stderr.write(`familiar-niri: ${message}\n`);
  try {
    return await lockWith(paths.attentionCoordinatorLockPath, async () => {
      await recover({ paths, lockWith, instanceId, clock });
      let topology = null;
      try {
        const { stdout } = await execFile('niri', ['msg', '-j', 'workspaces'], { timeout: WINDOWS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
        topology = reduceTopology(null, { WorkspacesChanged: { workspaces: JSON.parse(stdout) } }, { now: clock.now(), instanceId, epoch: liveEpoch() });
      } catch (error) {
        log(`workspaces: ${error.message}`);
      }
      const pass = attentionPass({
        paths, execFile, lockWith, loadContext, loadConfig, relay, clock, instanceId, log, syncWindows: null,
        topology: () => topology, stopped: () => false,
      });
      await pass.resync();
      return 0;
    }, SINGLETON);
  } catch (error) {
    if (!refused(error)) throw error;
    log('a coordinator is running; it keeps attention current');
    return 0;
  }
}

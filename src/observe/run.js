import { join } from 'node:path';
import { parseEnvelope } from './envelope.js';
import { emitTransition } from './emission.js';
import { resetOrphanedTerminals } from './orphan-reset.js';
import { readSessions, writeSessions, sessionIdOf } from '../bus/sessions.js';
import { projectSnapshot } from '../bus/projection.js';
import { nextSeq } from '../bus/seq.js';
import { readJson, writeJsonAtomic } from '../bus/store.js';
import { withLock } from '../bus/lock.js';
import { defaultProcessOps } from '../bus/proc.js';
import { pruneLedgers } from '../render/term/ledger-prune.js';
import { pruneTerminalOwners } from '../render/term/terminal-owner.js';
import { sweepTemps } from '../bus/temp-sweep.js';
import { reduceAttention } from '../attention/model.js';
import { mutateAttention } from '../attention/store.js';

// A SessionEnd drops presentation state under relay's tightest observer budget, and it never
// enriches, resolves visuals or converges a codex project. The modules for those (and the
// theme contract and YAML behind them) load only on the paths that use them, so a teardown
// pays for none of them: tests/bin-familiar.test.js traces what it loads.
const loadContext = async (args) => (await import('./context.js')).loadContext(args);

const line = (message) => `familiar: observe: ${message}`;
const faultLine = (error) => line(`${error.code ? `${error.code}: ` : ''}${error.message.replace(/^observe: /, '')}`);
const acknowledged = (result) => result.kind === 'ended' || result.kind === 'superseded'
  || (result.kind === 'suppressed' && result.reason === 'owner-dead');

function dependencies(given) {
  const deps = { renderProcess: defaultProcessOps, loadContext, emitTransition, now: Date.now, env: process.env, ...given };
  const lock = given.lockWith ?? withLock;
  deps.lockWith = (path, fn, options) => lock(path, fn, {
    ...options, now: deps.now, startTimeOf: deps.renderProcess.startTimeOf,
    isAlive: deps.renderProcess.lockHolderAlive ?? deps.renderProcess.ownerAlive,
  });
  return deps;
}

// Attention is captured from relay's raw rows before anything visual can fail: a broken
// theme, a missing sprite or a terminal that cannot be written must not lose a request.
export async function captureAttention({ paths, envelope, relay, now = Date.now, lockWith = withLock }) {
  const { state } = await mutateAttention({ paths, lockWith }, async (saved) => reduceAttention(saved, {
    type: 'observe', snapshot: await relay.readSnapshot(), envelope, now: now(),
  }));
  return state;
}

// A capture failure is reported by name and leaves the saved attention as it was.
async function captured(deps, envelope) {
  try {
    await captureAttention({ paths: deps.paths, envelope, relay: deps.relay, now: deps.now, lockWith: deps.lockWith });
    return [];
  } catch (error) {
    return [line(`attention: ${error.code ? `${error.code}: ` : ''}${error.message.replace(/^attention: /, '')}`)];
  }
}

/** @param {{deps: any, event?: any, prepared?: object | null, mode?: 'full' | 'drop-only'}} options */
async function project({ deps, event = null, prepared = null, mode = 'full' }) {
  // Loaded before the lock, not under it: cold, the theme contract and YAML take tens of
  // milliseconds, and a SessionEnd waiting on this lock runs under relay's tightest budget.
  const visuals = mode === 'full' ? await import('./context.js') : null;
  return deps.lockWith(deps.paths.presentationLockPath, async () => {
    const seq = await nextSeq(deps.paths);
    const snapshot = await deps.relay.readSnapshot();
    const prior = await readSessions(deps.paths.sessionsPath);
    const priorIntent = await readJson(deps.paths.intentPath) ?? {};
    const ctx = visuals ? await deps.loadContext({ paths: deps.paths }) : null;
    const resolveVisuals = visuals && ctx ? visuals.visualResolver(ctx) : undefined;
    const result = await projectSnapshot({
      snapshot, prior, priorIntent, seq, mode, event, prepared, resolveVisuals,
    });
    await writeSessions(deps.paths.sessionsPath, result.sessions);
    await writeJsonAtomic(deps.paths.intentPath, result.intent);
    const awaiting = [...new Set(Object.values(snapshot?.agents ?? {})
      .filter((row) => row.scope !== 'worker' && !Object.hasOwn(result.sessions.sessions, row.sessionId))
      .map((row) => row.sessionId))];
    const lines = [
      ...result.diagnostics.map(line),
      ...[...result.faults].map(([sid, reason]) => line(`session ${sid}: ${reason}`)),
    ];
    return { ...result, seq, ctx, awaiting, lines };
  });
}

export async function acknowledgeEnded({ paths, sessionId, seq, lockWith = withLock }) {
  return lockWith(paths.presentationLockPath, async () => {
    const sessions = await readSessions(paths.sessionsPath);
    if (sessions.ended[sessionId]?.seq !== seq) return false;
    delete sessions.ended[sessionId];
    await writeSessions(paths.sessionsPath, sessions);
    return true;
  });
}

export async function reconcile({ deps: given }) {
  const deps = dependencies(given);
  const failed = await captured(deps, null);
  const { sessions, awaiting, lines } = await project({ deps });
  return { sessions, awaiting, lines: [...failed, ...lines] };
}

async function cleanup(deps) {
  const { paths, renderProcess, lockWith, now } = deps;
  const { sessions } = await readSessions(paths.sessionsPath);
  const ownerAlive = (pid, stamp) => renderProcess.ownerAlive(pid, stamp);
  await pruneLedgers({ transmitDir: paths.transmitDir, agents: sessions, ownerAlive,
    startTimeOf: renderProcess.startTimeOf, lockWith, now });
  await pruneTerminalOwners({ transmitDir: paths.transmitDir, ownerAlive, lockWith });
  await sweepTemps({ dirs: [paths.stateDir, paths.transmitDir, join(paths.transmitDir, 'terminals')],
    pidExists: renderProcess.pidExists, now });
}

export async function observe({ text, deps: given }) {
  const lines = [];
  try {
    const envelope = parseEnvelope(text);
    const deps = dependencies(given);
    // A teardown has no request to lose and the tightest observer budget: its visual
    // drop goes first and its attention is captured right after (or by the next
    // reconcile). Every other envelope is captured before anything visual can fail.
    const teardownEnvelope = envelope.type === 'event' && envelope.event.kind === 'session-end';
    const failed = teardownEnvelope ? [] : await captured(deps, envelope);
    lines.push(...failed);
    if (envelope.type === 'reconcile') {
      const result = await project({ deps });
      lines.push(...result.lines);
      const reset = await resetOrphanedTerminals({
        ended: result.sessions.ended, sessions: result.sessions.sessions,
        emitTransition: deps.emitTransition, paths: deps.paths, renderProcess: deps.renderProcess,
        hookEnv: deps.env, lockWith: deps.lockWith,
      });
      for (const sid of reset) {
        await acknowledgeEnded({ paths: deps.paths, sessionId: sid, seq: result.sessions.ended[sid].seq, lockWith: deps.lockWith });
      }
      await cleanup(deps);
      return { exitCode: lines.length ? 1 : 0, lines };
    }
    let event = { ...envelope.event, sessionId: sessionIdOf(envelope.event.root ?? envelope.event.agentId) };
    const teardown = event.kind === 'session-end';
    let prepared = null;
    let absent = false;
    if (!teardown) {
      const snapshot = await deps.relay.readSnapshot();
      const prior = await readSessions(deps.paths.sessionsPath);
      const { prepareEnrichment } = await import('./enrich.js');
      const enrichment = await prepareEnrichment({
        envelope, snapshot, prior, relayProcess: deps.relayProcess,
        renderProcess: deps.renderProcess, adapterFor: deps.adapterFor,
        gitContext: deps.gitContext, lookupProjectColor: deps.lookupProjectColor,
        lookupFamily: deps.lookupFamily, env: deps.env,
      });
      absent = enrichment.absent === true;
      if (!enrichment.ok && !absent) return { exitCode: failed.length ? 1 : enrichment.exitCode, lines: [...lines, line(enrichment.reason)] };
      event = { ...event, sessionId: enrichment.sessionId };
      if (enrichment.ok) {
        prepared = enrichment;
        lines.push(...enrichment.warnings.map(line));
      }
    }
    const result = await project({ deps, event, prepared, mode: teardown ? 'drop-only' : 'full' });
    if (teardown) {
      const late = await captured(deps, envelope);
      failed.push(...late);
      lines.push(...late);
    }
    lines.push(...result.lines);
    if (result.stale) return { exitCode: failed.length ? 1 : 0, lines: [...failed, line(`stale basis for session ${event.sessionId}`)] };
    if (!absent && result.capture) {
      const { prev, next } = result.capture;
      if ((prev || next) && !(teardown && next)) {
        const outcome = await deps.emitTransition({
          prev, next, intent: next ? result.intent[next.sessionId]?.current ?? null : null,
          seq: result.seq, harness: event.harness, provisional: event.kind === 'session-start',
          paths: deps.paths, renderProcess: deps.renderProcess, hookEnv: deps.env, lockWith: deps.lockWith,
        });
        const ended = result.sessions.ended[event.sessionId];
        if (ended && prev === ended && acknowledged(outcome)) {
          await acknowledgeEnded({ paths: deps.paths, sessionId: event.sessionId, seq: ended.seq, lockWith: deps.lockWith });
        }
      }
      if (event.harness === 'codex' && event.kind === 'session-start' && next && result.intent[next.sessionId]) {
        const ctx = result.ctx;
        // The session's own theme, which the visual pass has already loaded: several
        // themes are live at once, and the pet gate checks the art of this one.
        const { theme, member, role } = result.intent[next.sessionId].current.identity;
        // The managed config is the repository's face, read by every later launch, so a
        // per-launch role is never persisted into it. A roled session's member is the
        // role's, not the repository's, and resolving a second identity here to find the
        // repository's is not worth its cost on the hook path (docs/surfaces.md#codex-selection).
        if (role !== null) {
          lines.push(line(`codex: session role "${role}" set — repository pet selection left unchanged`));
        } else {
          const { convergeCodexProject } = await import('../install/codex-converge.js');
          const { codexHomePath } = await import('../install/codex.js');
          const convergence = await convergeCodexProject({
            repoRoot: next.repoRoot, themeId: theme, member,
            catalog: ctx.catalog, themes: ctx.themes,
            petsDir: join(codexHomePath(deps.env), 'pets'),
          });
          if (convergence.outcome === 'error') throw new Error(convergence.reason);
          if (convergence.outcome === 'actionable') lines.push(line(convergence.reason));
        }
      }
    }
    await cleanup(deps);
    return { exitCode: result.faults.size || result.diagnostics.length || failed.length ? 1 : 0, lines };
  } catch (error) {
    lines.push(faultLine(error));
    return { exitCode: 1, lines };
  }
}

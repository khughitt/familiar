// `statusline` on a render-cache miss. The front door (statuslineCommand in bin/familiar.js) owns
// stdin, the HUD fields and the cache, and loads this only when there is something to render.
import { spawnSync } from 'node:child_process';
import { loadContext, makePrepareSprites } from '../observe/context.js';
import { withLock } from '../bus/lock.js';
import { defaultProcessOps } from '../bus/proc.js';
import { resolveAll } from '../bus/resolve.js';
import { readSessions } from '../bus/sessions.js';
import { displayedIntent } from '../protocol/intent.js';
import { settle } from '../render/term/emit.js';
import { hudLines } from '../render/term/hud.js';
import { fileLedger, ledgerPaths, transmitLockOptions } from '../render/term/ledger.js';
import { composeForIntent } from '../render/term/statusline.js';
import { terminalTarget } from '../render/term/target.js';
import { withTerminal } from '../render/term/terminal-owner.js';
import { tmuxFacts } from '../render/term/tmux.js';

// THE WRAPPED COMMAND IS NOT OBLIGED TO READ THE PAYLOAD. It is handed the same stdin
// claude-code sent us, because a status-line script may want the session id or the context
// percentage -- but most of them print and exit without ever looking. When the child exits
// with the payload still undelivered, the parent's write fails with EPIPE.
//
// EPIPE HERE IS NOT A FAILURE OF THE COMMAND, and execSync could not say so: it throws on
// `error` before ever consulting `status`, so an undrained stdin arrived at the boundary
// looking exactly like a command that had died. The status line went blank and printed
// `familiar: spawnSync /bin/sh EPIPE` for a command that ran to completion and exited 0.
// It is a race -- the parent usually wins the write at the few hundred bytes claude-code
// sends -- which is why it showed as an intermittent CI failure and never once locally.
//
// SO THE TWO ARE READ SEPARATELY, which is the whole reason this is spawnSync and not
// execSync: `error` is the PARENT's IO with the child, `status` is the child's own verdict.
// EPIPE is the one parent-side error that says nothing about whether the command worked --
// and it is unambiguous, since the parent writes to no other pipe. Every other error still
// throws, and a nonzero exit or a killing signal is still a failure, reported through the
// boundary as one line.
//
// The command is quoted into the message rather than interpolated raw: a --with is an
// arbitrary shell string and may span lines, and the boundary above promises the failure
// is reported ONCE, ON ONE LINE.
function runWrapped(command, input) {
  const result = spawnSync(command, { input, encoding: 'utf8', shell: '/bin/sh' });
  const error = /** @type {NodeJS.ErrnoException | undefined} */ (result.error);
  if (error && error.code !== 'EPIPE') throw error;
  const named = JSON.stringify(command);
  if (result.signal) throw new Error(`--with command was killed by ${result.signal}: ${named}`);
  if (result.status !== 0) throw new Error(`--with command exited ${result.status}: ${named}`);
  return result.stdout;
}

// The status line's half of a provisional SessionStart transmission (see settle() in
// src/render/term/emit.js). The unlocked read is the common path: every refresh of every
// session pays one small file read, and only provisional evidence goes on to probe the
// terminal, which may spawn tmux, and take the lock.
/**
 * @param {object} options
 * @param {any} options.record
 * @param {any} options.intent
 * @param {{transmitDir: string}} options.paths
 * @param {import('../bus/proc.js').TerminalProcessOps} [options.processOps]
 * @param {NodeJS.Platform} [options.platform]
 * @param {NodeJS.ProcessEnv} [options.hookEnv]
 * @param {typeof tmuxFacts} [options.probe]
 * @param {typeof withLock} [options.lockWith]
 */
export async function settleStatusline({
  record, intent, paths,
  processOps = defaultProcessOps,
  platform = process.platform,
  hookEnv = process.env,
  probe = tmuxFacts,
  lockWith = withLock,
}) {
  const { entryPath, lockPath } = ledgerPaths(paths.transmitDir, record.sessionId);
  const ledger = fileLedger(entryPath);
  if (!(await ledger.read()).held?.provisional) return { kind: 'noop' };
  const ownerAlive = (pid, { starttime }) => processOps.ownerAlive(pid, { starttime });
  const lockOptions = transmitLockOptions({ ownerAlive, startTimeOf: processOps.startTimeOf });
  return withTerminal({ transmitDir: paths.transmitDir, terminal: record,
    sessionId: record.sessionId, seq: null, lockWith, lockOptions }, () => {
    const terminal = terminalTarget(record.pid, {
      platform,
      harness: record.harness,
      record: processOps.recordOf(record.pid),
      hookEnv,
      probe,
    });
    return settle({
      owner: record,
      intent,
      terminal,
      ledger,
      lock: (fn) => lockWith(lockPath, fn, lockOptions),
      ownerAlive,
    });
  });
}

// THE OTHER HALF OF THE TERMINAL RENDERER. The hook transmitted the image (invisibly, under
// an id derived from the session). This renders the CELLS it lands in -- ordinary characters,
// which claude-code's own layout engine places, wraps and scrolls. That is the whole reason
// the cat stopped being an overlay: it is text now, and text cannot obscure text.
//
// It transmits nothing of its own. See src/render/term/statusline.js -- two processes
// chunking graphics escapes into one fd is a corrupt escape stream. The one exception is
// settling a provisional SessionStart image, which it does inside the hooks' own terminal
// ownership and per-session transmit locks: `settle`, which the caller runs AFTER writing
// `output`, so a failure there cannot blank the line.
//
// `fields` is null under --with, which replaces the HUD and so never pays to build it. `at` is
// the render's instant.
//
// Returns { output, fault, expiresAt, settle }: `fault` is a one-line visual fault or null,
// `expiresAt` the instant the displayed intent decays (null when it does not), and `settle`
// null when there is nothing to settle.
export async function renderStatusline({ stdin, payload, wrapped, fields, at }) {
  const sessionId = payload.session_id;
  const ctx = await loadContext();
  const { sessions } = await readSessions(ctx.paths.sessionsPath);
  const record = sessionId ? sessions[sessionId] : undefined;
  // The reported agents ride on the session's record, validated here; the front door's key
  // holds that record raw, so a changed count is a miss.
  if (fields !== null) fields = { ...fields, agents: record?.agents ?? null };

  // RESOLVE THE INTENT FIRST — before running --with — because the cat's height decides how
  // much of the wrapped text fits beside it. Resolve one session only: a broken config in
  // ANOTHER project must not fault this status line.
  let intent;
  let fault = null;
  let expiresAt = null;
  if (record) {
    const one = { [sessionId]: record };
    const { identities, spriteFor, animationFor, worldFor, faults } = await makePrepareSprites(ctx)(one);
    if (faults.has(sessionId)) {
      fault = `session ${sessionId}: ${faults.get(sessionId)}`.replace(/[\r\n]+/g, ' ');
    } else {
      // Keep the decay contract: polling must not show done/error forever. The theme's world
      // is proven lazily inside resolveAll, so a broken world throws here: it is the same
      // visual fault as a sprite failure (HUD on stdout, the fault on stderr), not a crash.
      try {
        const intentRecord = resolveAll({
          agents: one,
          identities,
          tone: ctx.tone,
          spriteFor,
          animationFor,
          worldFor,
          motionPolicy: ctx.motionPolicy,
        })[sessionId];
        intent = displayedIntent(intentRecord, at);
        expiresAt = intentRecord.expiresAt ?? null;
      } catch (error) {
        fault = `session ${sessionId}: ${error.message}`.replace(/[\r\n]+/g, ' ');
      }
    }
  }

  const rawOutput = wrapped !== null ? runWrapped(wrapped, stdin) : null;

  // NO CAT IS NOT A FALLBACK, IT IS THE TRUTH. A session not on the bus has no identity yet
  // — the first hook has not fired, or it was evicted.
  //
  // BUT THE HUD STILL RENDERS. With no --with, printing `rawOutput ?? ''` here would be a
  // BLANK STATUS LINE for every session until its first hook fires. No identity means no hue
  // and no state — so the HUD renders uncoloured, with the state slot reading as absent, at
  // the full four rows (there is no cat here to fit against).
  if (!intent) {
    const output = rawOutput
      ?? hudLines({ intent: null, fields, rows: 4 }).join('\n') + '\n';
    return { output, fault, expiresAt: null, settle: null };
  }

  // The HUD is fitted to the number of rows the composed output will actually occupy: the
  // cat's height when there is a cat, and the full four when motion is off and there is not.
  const hudRows = intent.motionPolicy === 'off' ? 4 : intent.sprite.rows;
  const text = rawOutput
    ?? hudLines({
      intent,
      // THE PROJECT IS THE IDENTITY'S, NOT THE DIRECTORY'S. identity.project is the repo the
      // familiar resolved — the thing that chose the slot, the hue and the member. In
      // ~/repo/packages/api, basename(cwd) is `api` while the identity is `repo`, and a HUD
      // labelled `api` beside an ember cat that means `repo` contradicts itself.
      fields: { ...fields, project: intent.identity.project },
      rows: hudRows,
    }).join('\n');

  const lines = composeForIntent({ intent, sessionId, rawOutput: text });
  // The cells just printed name an image a SessionStart hook may have sent to a screen the TUI
  // is not showing.
  const settle = intent.motionPolicy !== 'off'
    ? () => settleStatusline({ record, intent, paths: ctx.paths })
    : null;
  return { output: lines.join('\n') + (lines.length ? '\n' : ''), fault, expiresAt, settle };
}

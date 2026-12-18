// The CLI's front door: it resolves the command line, prints help and completion, and
// routes. Each command's implementation loads only when that command runs, from src/cli/ or
// the subsystem it belongs to. `observe` runs on every hook event, and a SessionEnd runs
// under relay's tightest teardown budget, so it is routed here to src/observe/run.js alone:
// the other commands' static graphs (the theme contract, YAML, install and render modules)
// cost more than a teardown can spend on loading. `statusline` is polled for every open
// session, so its render cache is checked here and src/cli/statusline.js loads only on a
// miss. Keep this file's own imports to what parsing and routing need.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { escapeControlChars } from '../src/render/term/sgr.js';
import {
  FAMILIES, ROOT_LEAVES, stripGlobals, candidates, completionScript,
} from '../src/commands.js';
import { cliColor, leafOptionsFor, parseLeaf, readStdin, usageError } from '../src/cli/options.js';

/** @typedef {import('../src/cli/options.js').Invocation} Invocation */

const HELP_FLAGS = new Set(['-h', '--help']);

export function resolveCommand(argv) {
  if (argv.length === 0 || HELP_FLAGS.has(argv[0])) return { command: null, args: [], help: 'root' };
  const [first, second, ...tail] = argv;
  const children = FAMILIES.get(first);
  if (children) {
    if (second === undefined || HELP_FLAGS.has(second)) return { command: null, args: [], help: first };
    if (!children.has(second)) throw usageError(`unknown ${first} command ${JSON.stringify(second)}`, first);
    const command = `${first} ${second}`;
    if (HELP_FLAGS.has(tail[0])) return { command, args: [], help: command };
    return { command, args: tail, help: null };
  }
  if (!ROOT_LEAVES.has(first)) throw usageError(`unknown command ${JSON.stringify(first)}`, 'root');
  if (HELP_FLAGS.has(second)) return { command: first, args: [], help: first };
  return { command: first, args: argv.slice(1), help: null };
}

// Faults exit 1; success, staleness or a refused event (an invalid FAMILIAR_ROLE, after one
// error line) exits 0. Its stderr lines are relay's diagnostics.
async function observeCommand() {
  const [{ observe }, { paths }, relay, { defaultProcessOps }] = await Promise.all([
    import('../src/observe/run.js'),
    import('../src/bus/paths.js'),
    import('relay'),
    import('../src/bus/proc.js'),
  ]);
  const result = await observe({ text: await readStdin(), deps: {
    paths: paths(), relay: { readSnapshot: relay.readSnapshot }, relayProcess: relay.createProcessOps(),
    renderProcess: defaultProcessOps, adapterFor: relay.adapterFor,
  } });
  for (const line of result.lines) process.stderr.write(`${line}\n`);
  process.exitCode = result.exitCode;
}

// Claude Code polls this every refreshInterval for every open session, so its hit path loads
// only the HUD fields (with the session's task, src/render/term/stagesession.js, and for a task
// its stage's cache, src/render/term/stagecache.js) and the render cache
// (src/render/term/render-cache.js says what the key covers). The renderer, and with it the
// theme contract and YAML, loads on a miss. --with output belongs to an arbitrary command that
// nothing can key, so it is never cached.
/** @param {Invocation} invocation */
async function statuslineCommand({ values }) {
  const stdin = await readStdin();
  const payload = JSON.parse(stdin || '{}');
  const wrapped = values.with ?? null;
  const [{ now }, { paths }, { readFields }, cache] = await Promise.all([
    import('../src/clock.js'),
    import('../src/bus/paths.js'),
    import('../src/render/term/statusfields.js'),
    import('../src/render/term/render-cache.js'),
  ]);
  const at = now();
  const p = paths();
  const sessionId = payload.session_id;
  // Field collection makes a bounded git call and a claim lookup; --with replaces the HUD
  // rather than paying for fields it would not show. The task and its stage come through
  // readFields, so the key below covers them: the task is the live claim, or the one this
  // session last showed once its claim is released, and its stage is the cache the detached
  // refresher keeps (stagecache.js), spawned here on every poll whose stage cache is stale,
  // hit or miss. A fault there is one warning line per poll and never blanks the line.
  // The agent count is not read here: it is on the session's record, which the key holds raw
  // and the miss path validates.
  //
  // Every poll pays for the stage path, so the stage reader loads only for a poll that shows
  // a task: readFields asks for the stage of the task it shows (stageOf), and that stage is
  // read here once the module has loaded, before the key is computed. A poll with no task
  // loads stagesession.js alone (tests/bin-familiar-render-cache.test.js traces both).
  let fields = null;
  if (wrapped === null) {
    const { taskForSession } = await import('../src/render/term/stagesession.js');
    const warn = (message) => process.stderr.write(`familiar: statusline: ${message.replace(/[\r\n]+/g, ' ')}\n`);
    let shown = /** @type {import('../src/render/term/statusfields.js').TaskClaim | null} */ (null);
    fields = readFields(payload, {
      taskOf: (live) => taskForSession({ stateDir: p.stateDir, sessionId, claim: live, now: at, warn }),
      stageOf: (task) => {
        shown = task;
        return null;
      },
    });
    if (shown !== null) {
      const { readStage } = await import('../src/render/term/stagecache.js');
      const cwd = payload.workspace?.current_dir ?? payload.cwd ?? process.cwd();
      const { stage, fault } = readStage({ stateDir: p.stateDir, task: shown, cwd, now: at });
      if (fault) warn(fault);
      fields = { ...fields, stage };
    }
  }
  const keyed = wrapped === null && typeof sessionId === 'string' && sessionId !== '';
  const key = keyed ? cache.renderKey({ paths: p, sessionId, fields }) : null;
  const cachePath = key === null ? null : cache.renderCachePath(p.stateDir, sessionId);
  if (key !== null) {
    const hit = cache.readRender(cachePath, key, at);
    if (hit !== null) {
      process.stdout.write(hit);
      return;
    }
  }

  const { renderStatusline } = await import('../src/cli/statusline.js');
  const { output, fault, expiresAt, settle } = await renderStatusline({ stdin, payload, wrapped, fields, at });
  process.stdout.write(output);
  if (fault !== null) process.stderr.write(`familiar: statusline: ${fault}\n`);
  if (settle !== null) await settle();
  // Only a clean line is cached: a fault is said again on the next poll. A line whose image is
  // still provisional was never keyed (renderKey), so its settle is retried every poll.
  if (key !== null && fault === null) {
    await cache.writeRender(cachePath, { key, output, renderedAt: at, until: cache.validUntil(at, expiresAt) });
  }
}

// A bounded user click: no attention lock, no state, one socket exchange. The integration is
// loaded only here, so other commands never pay for it, and not from src/, which imports no
// integration.
/** @param {Invocation} invocation */
async function niriFocusCommand({ positionals: [id] }) {
  const { focusWorkspace, parseWorkspaceId } = await import('../integrations/niri/ipc.js');
  try {
    parseWorkspaceId(id);
  } catch (error) {
    throw usageError(error.message.replace(/^niri: /, ''), 'niri focus');
  }
  await focusWorkspace(id, { socketPath: process.env.NIRI_SOCKET, timeoutMs: 2000 });
}

/** @param {string} command */
const attention = (command) => async (/** @type {Invocation} */ { positionals }) => {
  const [{ runAttentionCommand }, { paths }, { now }] = await Promise.all([
    import('../src/attention/commands.js'),
    import('../src/bus/paths.js'),
    import('../src/clock.js'),
  ]);
  await runAttentionCommand(command, positionals, {
    paths: paths(), stdin: readStdin, stdout: process.stdout, now,
  });
};

/** @param {string} agent */
const setup = (agent) => async () => {
  const { setupCommand } = await import('../src/cli/setup.js');
  setupCommand({ agent, binPath: realpathSync(fileURLToPath(new URL('familiar', import.meta.url))) });
};

// One entry per declared leaf (src/commands.js).
/** @type {Record<string, (invocation: Invocation) => Promise<void>>} */
const HANDLERS = {
  observe: observeCommand,
  statusline: statuslineCommand,
  reap: async (invocation) => (await import('../src/cli/reap.js')).reapCommand(invocation),
  'identity-feed': async (invocation) => (await import('../src/cli/identity.js')).identityFeedCommand(invocation),
  whoami: async (invocation) => (await import('../src/cli/identity.js')).whoamiCommand(invocation),
  projects: async (invocation) => (await import('../src/cli/identity.js')).projectsCommand(invocation),
  'theme list': async (invocation) => (await import('../src/cli/theme.js')).themeListCommand(invocation),
  'theme add': async (invocation) => (await import('../src/cli/theme.js')).themeAddCommand(invocation),
  'theme remove': async (invocation) => (await import('../src/cli/theme.js')).themeRemoveCommand(invocation),
  'theme validate': async (invocation) => (await import('../src/cli/theme.js')).themeValidateCommand(invocation),
  'theme show': async (invocation) => (await import('../src/cli/theme.js')).themeShowCommand(invocation),
  'theme preview': async (invocation) => (await import('../src/cli/theme.js')).themePreviewCommand(invocation),
  'theme sheet': async (invocation) => (await import('../src/cli/theme.js')).themeSheetCommand(invocation),
  'scheme set': async (invocation) => (await import('../src/cli/scheme.js')).schemeSetCommand(invocation),
  'install pets': async (invocation) => (await import('../src/cli/install.js')).installPetsCommand(invocation),
  'setup claude-code': setup('claude-code'),
  'setup relay': setup('relay'),
  'niri focus': niriFocusCommand,
  'attention status': attention('attention status'),
  'attention dismiss': attention('attention dismiss'),
  'attention popup': attention('attention popup'),
};

// Status-line failures are cosmetic; observer faults must reach relay.
/** @type {Set<string | null | undefined>} */
const COSMETIC_COMMANDS = new Set(['statusline']);
/**
 * @param {any} error
 * @param {{command: string | null} | null | undefined} resolved
 * @param {{write?: (line: string) => unknown, mode?: string}} [options]
 */
export function reportCommandError(error, resolved, {
  write = (line) => process.stderr.write(line),
  mode = 'pretty',
} = {}) {
  const cosmetic = COSMETIC_COMMANDS.has(resolved?.command);
  if (resolved?.command === 'reap' && error.help === undefined) {
    write(`familiar: reap: ${error.code ? `${error.code}: ` : ''}${error.message.replace(/[\r\n]+/g, ' ')}\n`);
    return 1;
  }
  if (!cosmetic && error.help === undefined && mode === 'json') {
    write(`${JSON.stringify({ error: { kind: 'familiar', detail: error.message } })}\n`);
    return 1;
  }
  if (resolved?.command === 'theme add' && error.help === undefined) {
    write(`familiar: ${escapeControlChars(error.message)}\n`);
    return 1;
  }
  if (cosmetic && error.help === undefined) {
    // Every statusline fault carries the command, as its in-line warnings do.
    write(`familiar: ${resolved?.command}: ${error.message.replace(/[\r\n]+/g, ' ')}\n`);
    return 0;
  }
  reportCosmeticError(error, { write });
  if (error.help !== undefined) {
    const target = error.help === 'root' ? 'familiar --help' : `familiar ${error.help} --help`;
    write(`Run '${target}' for help.\n`);
  }
  return cosmetic ? 0 : (error.help !== undefined ? 2 : 1);
}

function printCompletion(argv) {
  const shell = process.env.FAMILIAR_COMPLETE;
  if (argv[0] !== '--') {
    process.stdout.write(completionScript(shell));
    return;
  }
  const words = argv.slice(1);
  const index = Number(process.env.FAMILIAR_COMPLETE_INDEX);
  for (const [value, description] of candidates(words, index)) {
    process.stdout.write(`${value}\t${description ?? ''}\n`);
  }
}

// Called by the bin/familiar launcher. It is an export rather than an
// invoked-as-main guard because the launcher imports this file, so argv[1] names
// the launcher and never this path.
export async function run(argv = process.argv.slice(2)) {
  // Completion never touches config or the bus, and it is checked before globals are
  // stripped: the words it is asked to complete are the raw shell words, `--` and all.
  if (process.env.FAMILIAR_COMPLETE) return printCompletion(argv);

  let resolved = null;
  let mode = 'pretty';
  try {
    const stripped = stripGlobals(argv, process.env, usageError);
    mode = stripped.mode;
    const color = stripped.color;
    let rest = stripped.argv;

    // -V/--version is a root concept only: it is checked before resolving a
    // command, so `-V` after a family name reaches resolveCommand and fails as
    // an ordinary unknown option instead of printing the version.
    if (rest[0] === '-V' || rest[0] === '--version') {
      const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
      process.stdout.write(`familiar ${pkg.version}\n`);
      return;
    }

    // `help <words…>` routes to the same help resolveCommand gives `<words…> --help`;
    // with no words, `familiar help` is `familiar --help`.
    if (rest[0] === 'help') rest = [...rest.slice(1), '--help'];

    resolved = resolveCommand(rest);
    if (resolved.help) {
      const { renderHelp } = await import('../src/cli/help.js');
      process.stdout.write(renderHelp(resolved.help, { color: cliColor({ color }) }));
      return;
    }
    const { positionals, values } = parseLeaf(resolved.args, leafOptionsFor(resolved.command));
    await HANDLERS[resolved.command]({ positionals, values, color, mode });
  } catch (error) {
    process.exitCode = reportCommandError(error, resolved, { mode });
  }
}

/** @param {Error} error @param {{write?: (line: string) => unknown}} [options] */
export function reportCosmeticError(error, { write = (line) => process.stderr.write(line) } = {}) {
  write(`familiar: ${error.message}\n`);
}

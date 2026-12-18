import { sameBasis, sessionIdOf } from '../bus/sessions.js';
import { gitContext as defaultGitContext, projectKeyFor, displayProject } from '../bus/identity.js';
import { lookupProjectColor as defaultLookupProjectColor } from '../bus/project-color.js';
import { lookupFamily as defaultLookupFamily } from '../bus/family.js';
import { assertId, RESERVED_ROLE } from '../bus/id.js';
import { noTerminalMessage } from '../render/harness.js';

// The session's role, from the hook's environment: the one source in this piece (spec
// docs/configuration.md#family-role-and-world). Unset or empty is no role. Anything else must be an id, and an invalid value is
// an error, never null: a misspelled role that silently showed the default is the
// anti-goal. `default` is reserved for an agent with no role.
export function roleFromEnv(env) {
  const value = env.FAMILIAR_ROLE;
  if (value === undefined || value === '') return null;
  assertId(value, 'FAMILIAR_ROLE', 'reviewer');
  if (value === RESERVED_ROLE) {
    throw new Error(`FAMILIAR_ROLE "${RESERVED_ROLE}" is reserved for an agent with no role — unset FAMILIAR_ROLE instead`);
  }
  return value;
}

// The colour and family of a checkout, reused from the session's own record while it is
// in the same checkout and owns both, so the hook pays for `tasks resolve` and the family
// file once per session and checkout (docs/configuration.md#family-role-and-world). A record that owns a colour but no
// family (written before the family existed) is looked up afresh, both together.
async function projectFacts(old, repoRoot, lookupProjectColor, lookupFamily) {
  if (repoRoot === null) return { color: null, family: null, warnings: [] };
  if (old && old.repoRoot === repoRoot && Object.hasOwn(old, 'projectColor') && Object.hasOwn(old, 'family')) {
    return { color: old.projectColor, family: old.family, warnings: [] };
  }
  const { color, root, warnings } = await lookupProjectColor(repoRoot);
  // A null registered root (unregistered, or tasks absent) has no family file to read.
  const family = root === null ? null : await lookupFamily(root);
  return { color, family, warnings };
}

const PROCESS_READ_FAILURES = ['PROCESS_UNREADABLE', 'PROCESS_UNAVAILABLE'];

// Read one ancestor's process identity and controlling terminal. On Linux, relay's
// ancestor rows carry `tty: true` without the device number, so read `recordOf` when
// available to tell processes on the outer terminal apart from another terminal behind it.
function holderFact(row, renderProcess) {
  const hasRecord = typeof renderProcess.recordOf === 'function';
  const record = hasRecord ? renderProcess.recordOf(row.pid) : undefined;
  if (record === null) return null;
  const starttime = Number.isInteger(record?.starttime)
    ? record.starttime
    : (!hasRecord || record?.starttime === undefined ? renderProcess.startTimeOf(row.pid) : null);
  if (!Number.isInteger(starttime)) return null;
  const tty = record !== undefined
    ? (typeof record.tty === 'string' ? record.tty
      : Number.isInteger(record.ttyNr) ? record.ttyNr
      : record.tty === null ? null
      : typeof row.tty === 'string' ? row.tty : row.tty === true ? true : null)
    : (typeof row.tty === 'string' ? row.tty : row.tty === true ? true : null);
  if (tty === null) return null;
  return { pid: row.pid, starttime, tty };
}

// Processes that keep the outer terminal once the agent exits: the agent's direct parent
// when it has a terminal, plus every contiguous ancestor on that same terminal (so a pty
// wrapper that exits with the agent falls through to the surviving shell behind it, while
// stopping before a terminal emulator launched from another tty). Ordered nearest-first.
function terminalHolders({ chain, pid, renderProcess }) {
  const at = chain.findIndex((row) => row.pid === pid);
  if (at < 0) return [];
  const holders = [];
  let outerTty = null;
  for (let i = at + 1; i < chain.length; i += 1) {
    const row = chain[i];
    if (row.tty === null || row.tty === undefined) break;
    const fact = holderFact(row, renderProcess);
    if (!fact) break;
    if (outerTty === null) outerTty = fact.tty;
    else if (fact.tty !== outerTty) break;
    holders.push({ pid: fact.pid, starttime: fact.starttime });
  }
  return holders;
}

export async function prepareEnrichment({
  envelope, snapshot, prior, relayProcess, renderProcess, adapterFor,
  gitContext = defaultGitContext, lookupProjectColor = defaultLookupProjectColor,
  lookupFamily = defaultLookupFamily, env = process.env, startPid = process.pid,
}) {
  const event = envelope.event;
  let sessionId = sessionIdOf(event.root ?? event.agentId);
  const refused = (exitCode, reason) => ({ ok: false, sessionId, exitCode, reason });
  // First, before any process or git work: the hook prints why and writes nothing, so the
  // session keeps its previous record (Review Focus 3).
  let role;
  try {
    role = roleFromEnv(env);
  } catch (error) {
    return refused(0, error.message);
  }
  const agent = snapshot?.agents[event.agentId];
  const row = agent?.root ? snapshot.agents[agent.root] : agent;
  if (!row) return { ...refused(0, 'no registry row for this session'), absent: true };
  sessionId = row.sessionId;
  if (envelope.registry.generation !== snapshot.generation) return refused(0, 'obsolete envelope');

  const basis = { generation: snapshot.generation, agentId: row.id, process: row.process, cwd: row.cwd };
  const adapter = adapterFor(event.harness);
  let own;
  try {
    const pid = adapter.resolveSessionPid({
      startPid, ancestors: relayProcess.ancestors,
      executableOf: relayProcess.executableOf, argvOf: relayProcess.argvOf,
    });
    if (pid === null) return refused(1, 'ownership unproven');
    own = relayProcess.handleOf(pid);
  } catch {
    return refused(1, 'ownership unproven');
  }
  if (own === null || row.process === null) return refused(1, 'ownership unproven');
  if (!sameBasis(basis, { ...basis, process: own })) return refused(0, 'a newer process owns this session');

  let pid;
  try {
    pid = adapter.resolveTerminalPid({
      startPid, ancestors: relayProcess.ancestors,
      executableOf: relayProcess.executableOf, argvOf: relayProcess.argvOf,
    });
  } catch (error) {
    // A terminal-owning ancestor that cannot be read is a state of the host, not a defect.
    if (!PROCESS_READ_FAILURES.includes(error?.code)) throw error;
    return refused(1, `could not read the agent terminal process: ${error.code}: ${error.message}`);
  }
  if (pid === null) return refused(1, noTerminalMessage(event.harness, relayProcess.ancestors(startPid)));
  const starttime = renderProcess.startTimeOf(pid);
  if (!Number.isInteger(starttime)) return refused(1, `could not read the start time of agent pid ${pid} — it is gone`);
  const holders = terminalHolders({ chain: relayProcess.ancestors(startPid), pid, renderProcess });

  const context = await gitContext(row.cwd);
  const facts = await projectFacts(prior.sessions[sessionId], context.repoRoot, lookupProjectColor, lookupFamily);
  return {
    ok: true, sessionId, basis, terminal: { pid, starttime }, holders,
    context: {
      cwd: row.cwd, projectKey: projectKeyFor({ ...context, cwd: row.cwd }),
      project: displayProject({ ...context, cwd: row.cwd }),
      remote: context.remote, repoRoot: context.repoRoot, repositoryRoot: context.repositoryRoot,
      projectColor: facts.color, family: facts.family, role,
    },
    warnings: facts.warnings,
  };
}

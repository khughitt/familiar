import { realpathSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';

export const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

// The directory familiar is installed in: the first normalized one on `path`, outside the
// launcher's own directory, whose familiar is this launcher. Without one it is the launcher's.
// The path only proposes a directory: the host reviews and writes the document that lists it.
export function installedDirectory(binPath, path = '') {
  const checkout = dirname(binPath);
  const holdsLauncher = (directory) => {
    try { return realpathSync(directory) !== checkout && realpathSync(join(directory, basename(binPath))) === binPath; }
    catch { return false; } // An absent or unreadable directory holds no installed familiar.
  };
  return path.split(delimiter).find((directory) => resolve(directory) === directory && holdsLauncher(directory)) ?? checkout;
}

// agy is opt-in and `familiar setup relay` leaves it out: relay before 0.3.0 refuses a
// subscribers file that names agy, and that refusal fails every guarded event for every
// harness. The CLI includes it once the host's pinned relay accepts agy.
export function setupDocument(target, binPath, { agy = false, nodePath = process.execPath, installedDir = dirname(binPath) } = {}) {
  if (target === 'claude-code') return { statusLine: {
    type: 'command', command: `${shellQuote(binPath)} statusline`, refreshInterval: 2,
  } };
  if (target === 'relay') {
    const subscribers = [
      { name: 'familiar', harnesses: ['claude-code', 'codex'],
        kinds: ['session-start', 'prompt', 'before-tool', 'activity', 'idle', 'needs-input', 'needs-approval', 'turn-end', 'turn-error', 'reconcile'],
        privateFields: [{ nativeEvent: 'Stop', fields: ['backgroundTasks'] }], timeoutMs: 2000 },
      { name: 'familiar-codex-workers', harnesses: ['codex'],
        kinds: ['child-start', 'child-stop'], timeoutMs: 2000 },
      // Relay's installer uses 60 s for Claude SessionEnd. Codex's 3 s cap leaves 50 ms and
      // OpenCode's 5 s window 584 ms to run one observer; neither admits familiar's.
      { name: 'familiar-teardown', harnesses: ['claude-code'],
        kinds: ['session-end'], timeoutMs: 400 },
      // agy maps only these three events and has no session end. At agy's 30 s default
      // relay leaves subscribers 11 s; a shorter --outer-ms, or a slow before-tool guard
      // beside this entry, overruns that budget and refuses every agy tool call.
      ...(agy ? [{ name: 'familiar-agy', harnesses: ['agy'],
        kinds: ['session-start', 'before-tool', 'turn-end'], timeoutMs: 2000 }] : []),
    ];
    // Where relay finds familiar and the node its launcher runs under, then the system's commands.
    const searchPath = [...new Set([installedDir, dirname(nodePath), '/usr/local/bin', '/usr/bin', '/bin'])];
    return { schema: 3, searchPath, subscribers: subscribers.map((observer) => ({
      ...observer, role: 'observer', registry: 'snapshot', argv: ['familiar', 'observe'],
    })) };
  }
  throw new Error(`unknown setup target ${JSON.stringify(target)}`);
}

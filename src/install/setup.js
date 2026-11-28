export const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

// The relay document names agy, so it needs relay 0.3.0 or later: an older relay refuses
// the whole file, failing every guarded event for every harness.
export function setupDocument(target, binPath) {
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
      // Relay's installer uses 60 s for Claude SessionEnd. Codex's 3 s cap cannot
      // admit a subscriber, and OpenCode's 5 s window leaves only 84 ms to run one.
      { name: 'familiar-teardown', harnesses: ['claude-code'],
        kinds: ['session-end'], timeoutMs: 400 },
      // agy maps only these three events and has no session end. At agy's 30 s default
      // relay leaves subscribers 11 s; a shorter --outer-ms, or a slow before-tool guard
      // beside this entry, overruns that budget and refuses every agy tool call.
      { name: 'familiar-agy', harnesses: ['agy'],
        kinds: ['session-start', 'before-tool', 'turn-end'], timeoutMs: 2000 },
    ];
    return { schema: 2, subscribers: subscribers.map((observer) => ({
      ...observer, role: 'observer', registry: 'snapshot', argv: ['familiar', 'observe'],
    })) };
  }
  throw new Error(`unknown setup target ${JSON.stringify(target)}`);
}

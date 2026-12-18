// Claude Code starts another turn by itself when a background shell or monitor ends, so a
// turn that ends with one running (relay's background.other) has finished nothing to
// announce. relay reads the idle prompt that follows as idle but leaves the Stop itself
// done; this gives both the same state. Background agents are relay's: it reads working.
export const stateWithShells = (state, background) =>
  (state === 'done' && (background?.other ?? 0) > 0 ? 'idle' : state);

export const readShellWait = (row) => ({ ...row, state: stateWithShells(row.state, row.background) });

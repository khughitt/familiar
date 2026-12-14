import { createProcessOps } from 'relay';
import { join } from 'node:path';

const { ancestors: procAncestors } = createProcessOps();

export const niriWindowsPath = (paths) => join(paths.stateDir, 'niri-windows.json');

// niri knows the TERMINAL's pid, not the agent's. Walk the agent's ancestors
// until one matches a window pid. This walk was demoted here from ohai's core,
// where it never belonged: session -> window -> workspace is an INTEGRATION
// concern, and nothing under src/ may depend on a compositor existing.
export function mapSessionsToWindows(sessions, windows, { ancestors = procAncestors } = {}) {
  const byPid = new Map(windows.map((w) => [w.pid, w]));
  const map = {};

  for (const [sessionId, record] of Object.entries(sessions)) {
    const hit = ancestors(record.pid).find((p) => byPid.has(p.pid));
    if (!hit) continue;   // no window: a headless or SSH session. Omit, do not guess.
    const window = byPid.get(hit.pid);
    map[sessionId] = { windowId: window.id, workspaceId: window.workspace_id };
  }

  return map;
}

// niri's event stream tags each event with a single top-level key. Attribution reads
// only which windows exist, their pids and their workspaces, and the workspace rows, so
// only an event that can change one of those invalidates the map: a terminal moved to
// another workspace (the plain move `WindowOpenedOrChanged` reports), a window opened
// or closed, any Workspace* event. A window that only retitles itself is skipped: an
// agent's animated terminal title does that tens of times a second, and resyncing on
// each would keep the debounce from ever running a pass. Focus, urgency and layout
// events change nothing attribution reads. One filter per event stream: it learns the
// windows from the stream's own snapshot.
export function createResyncFilter() {
  const placement = new Map();
  const placed = (window) => `${window.pid}:${window.workspace_id}`;
  return (event) => {
    const kind = Object.keys(event ?? {})[0] ?? '';
    if (kind === 'WindowsChanged') {
      placement.clear();
      for (const window of event.WindowsChanged.windows) placement.set(window.id, placed(window));
      return true;
    }
    if (kind === 'WindowOpenedOrChanged') {
      const { window } = event.WindowOpenedOrChanged;
      if (placement.get(window.id) === placed(window)) return false;
      placement.set(window.id, placed(window));
      return true;
    }
    if (kind === 'WindowClosed') {
      placement.delete(event.WindowClosed.id);
      return true;
    }
    return kind.startsWith('Workspace');
  };
}

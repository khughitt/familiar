// Desktop attribution for attention: which stable Niri workspace each source's
// attention belongs to, and what a popup, pill or toast needs to present it. Pure but
// for the theme loader it is handed and the close-up lookup in the member's own asset
// directory; compositor knowledge stays in integrations/.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { assetsFor, memberAssetDir } from 'familiar-theme';

const PRIORITY = { error: 0, 'needs-approval': 1, 'needs-input': 2, completion: 3 };

const sessionIdOf = (agentId) => agentId.slice(agentId.indexOf(':') + 1);

// The terminal hosting a source: walk the source's own process (checked against its
// recorded start, so a reused pid is not mistaken for it) up to a Niri window's pid.
function windowOf(source, byPid, ancestors) {
  if (source.process === null) return null;
  let chain;
  try {
    chain = ancestors(source.process.pid);
  } catch {
    return null;
  }
  if (!Array.isArray(chain) || chain[0]?.pid !== source.process.pid || chain[0].starttime !== source.process.start) return null;
  const hit = chain.find((row) => byPid.has(row.pid));
  return hit ? byPid.get(hit.pid) : null;
}

// The desktop input for the reducer. `workspaces` is the validated topology's rows, or
// null when the topology is untrusted: then nothing is attributed and nothing claims to
// know where the user is looking.
export function projectDesktop({ state, windows, workspaces, presentations, dnd, instanceId, now, ancestors }) {
  const known = Array.isArray(workspaces);
  const rows = known ? workspaces.map((row) => ({ ...row })) : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byPid = new Map((windows ?? []).map((window) => [window.pid, window]));
  const origins = {};
  if (known) {
    for (const [key, source] of Object.entries(state.sources)) {
      if (source.scope !== 'root') continue;
      const window = windowOf(source, byPid, ancestors);
      const workspace = window ? byId.get(String(window.workspace_id)) : undefined;
      if (workspace) origins[key] = { workspaceId: workspace.id, output: workspace.output ?? null };
    }
  }
  return {
    type: 'desktop', instanceId, status: known ? 'known' : 'disconnected', dnd,
    workspaces: rows, origins, enrichment: presentations, now,
  };
}

// Which attention a workspace marker shows. Requests stay (statically) once seen;
// errors and completions clear when seen; dismissed or closed attention never shows.
const marked = (episode) => !episode.closed && !episode.dismissed
  && (episode.kind === 'needs-input' || episode.kind === 'needs-approval' || !episode.seen);

export function attentionByWorkspace(state) {
  const workspaces = {};
  const unmapped = { count: 0, episodeIds: [], diagnosticIds: [], dismissedDiagnosticIds: [] };
  const originOf = (rootKey) => rootKey === null ? null : state.desktop.origins[rootKey]?.workspaceId ?? null;
  const groupFor = (workspaceId) => (workspaceId === null ? unmapped
    : workspaces[workspaceId] ??= { kind: null, winnerId: null, count: 0, episodeIds: [], diagnosticIds: [], dismissedDiagnosticIds: [] });
  const ranked = Object.values(state.episodes).filter(marked)
    .sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || b.order - a.order || (a.id < b.id ? -1 : 1));
  for (const episode of ranked) {
    const origin = originOf(episode.rootKey);
    // A completion is only ever marked where it is known to have finished.
    if (origin === null && episode.kind === 'completion') continue;
    const group = groupFor(origin);
    if (origin !== null && group.winnerId === null) {
      group.kind = episode.kind;
      group.winnerId = episode.id;
    }
    group.count += 1;
    group.episodeIds.push(episode.id);
  }
  // A dismissed diagnostic loses its glyph, never its explanation: the completion gate
  // it describes is still closed.
  for (const diagnostic of Object.values(state.diagnostics)) {
    const group = groupFor(originOf(diagnostic.rootKey));
    (diagnostic.dismissed ? group.dismissedDiagnosticIds : group.diagnosticIds).push(diagnostic.id);
  }
  return { workspaces, unmapped };
}

// The member's close-up for one state: `<asset-root>/profile/<pose>.png`, the form a
// notification shows. A member with no `profile` directory has no set (null). A set is
// all six states or none, so anything else (a missing state, a symlink at either level,
// which could leave the proven member directory, a non-file) is a fault for the caller to
// diagnose, never a reason to show another state's or another form's image.
async function closeUpFor(pack, member, pose) {
  const profile = join(memberAssetDir(pack, member), 'profile');
  let dir;
  try {
    dir = await lstat(profile);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!dir.isDirectory()) throw new Error(`${profile} is not a directory`);
  const file = join(profile, `${pose}.png`);
  const stat = await lstat(file).catch((error) => {
    throw new Error(error.code === 'ENOENT' ? `${file} is missing from the profile set` : error.message);
  });
  if (!stat.isFile()) throw new Error(`${file} is not a regular file`);
  return file;
}

// Art and identity for each open episode. The pose follows the episode's own kind;
// only identity and colour come from the root's current presentation, whose state may
// be folded or expired. Missing art leaves the episode neutral and diagnosed: it never
// selects another state's image, and it never blocks attribution or a text toast.
//
// Several themes are live at once, so the art comes from each episode's own
// `identity.theme`: every theme the open episodes name is loaded in one call, and the
// asset cache keys on (theme, member), since two themes may share a member id. A theme
// that does not load costs only its own episodes their art, with its load error.
export async function resolvePresentations({ state, intent, loadContext }) {
  const presentations = {};
  const diagnostics = [];
  const wanted = [];
  for (const episode of Object.values(state.episodes).sort((a, b) => a.order - b.order)) {
    if (episode.closed) continue;
    const pose = episode.kind === 'completion' ? 'done' : episode.kind;
    const source = state.sources[episode.sourceKey];
    const root = episode.rootKey === null ? undefined : state.sources[episode.rootKey];
    const current = root ? intent[sessionIdOf(root.agentId)]?.current : undefined;
    const presentation = {
      pose, sprite: null, closeUp: null, color: current?.color?.base ?? null,
      label: current?.identity?.label ?? null, project: current?.identity?.project ?? null,
      harness: source.harness, worker: source.scope === 'worker' ? sessionIdOf(source.agentId) : null,
      motionPolicy: current?.motionPolicy ?? 'full',
    };
    presentations[episode.id] = presentation;
    const theme = current?.identity?.theme;
    const member = current?.identity?.member;
    if (typeof theme !== 'string' || typeof member !== 'string') {
      diagnostics.push(`attention: identity unavailable for episode ${episode.id}`);
      continue;
    }
    wanted.push({ episode, presentation, pose, theme, member });
  }
  if (wanted.length === 0) return { presentations, diagnostics };

  let ctx;
  try {
    ctx = await loadContext();
    await ctx.themes.load([...new Set(wanted.map(({ theme }) => theme))]);
  } catch (error) {
    diagnostics.push(`attention: theme unavailable: ${error.message}`);
    return { presentations, diagnostics };
  }

  const assets = new Map();
  const assetsOf = (theme, member) => {
    const key = `${theme}/${member}`;
    if (!assets.has(key)) {
      try {
        assets.set(key, { assets: assetsFor(ctx.themes.packFor(theme), member, ctx.tone.mode) });
      } catch (error) {
        assets.set(key, { error });
      }
    }
    const entry = assets.get(key);
    if (entry.error) throw entry.error;
    return entry.assets;
  };
  for (const { episode, presentation, pose, theme, member } of wanted) {
    presentation.motionPolicy = ctx.motionPolicy;
    let assets;
    try {
      assets = assetsOf(theme, member);
    } catch (error) {
      diagnostics.push(`attention: art unavailable for episode ${episode.id}: ${error.message}`);
      continue;
    }
    const sprite = assets[pose]?.terminal;
    if (typeof sprite === 'string') presentation.sprite = sprite;
    else diagnostics.push(`attention: art unavailable for episode ${episode.id}: member "${member}" of theme "${theme}" has no ${pose} art`);
    try {
      presentation.closeUp = await closeUpFor(ctx.themes.packFor(theme), member, pose);
    } catch (error) {
      diagnostics.push(`attention: close-up unavailable for episode ${episode.id}: ${error.message}`);
    }
  }
  return { presentations, diagnostics };
}

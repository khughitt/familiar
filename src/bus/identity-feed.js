// Read-only presentation of Relay's registry for remote client adapters.
import { themeFor } from '../config.js';
import { decayTo, presentationFor, ttlFor } from '../protocol/intent.js';
import { identityColors, identityHue } from '../theme/ramp.js';
import { foldRootStates } from './projection.js';
import { resolveIdentities } from './resolve.js';
import { sameBasis } from './sessions.js';

function matchedRoots(roots, sessions, generation) {
  const seen = new Set();
  const collisions = new Set();
  for (const { sessionId } of roots.values()) {
    if (seen.has(sessionId)) collisions.add(sessionId);
    seen.add(sessionId);
  }
  const matched = new Map();
  for (const row of roots.values()) {
    const { sessionId, id, cwd, process } = row;
    const record = sessions[sessionId];
    if (collisions.has(sessionId) || !record || record.agentId !== id) continue;
    if (sameBasis(record.basis, { generation, agentId: id, cwd, process })) matched.set(id, record);
  }
  return matched;
}

function displayedState({ state, updatedAt }, now) {
  const ttl = ttlFor(state);
  return ttl !== null && now >= updatedAt + ttl ? decayTo(state) : state;
}

function publicIdentity(identity, tone) {
  const { theme, member, label } = identity;
  return { theme, member, label, hue: identityHue(identity), color: identityColors(identity, tone) };
}

export async function identityFeed({ snapshot, sessions, context, now, agentId = null, mode = context.tone.mode }) {
  const rows = Object.values(snapshot?.agents ?? {});
  const roots = foldRootStates(rows);
  const matched = matchedRoots(roots, sessions, snapshot?.generation);
  const selected = rows.filter(row => agentId === null || row.id === agentId);
  const needed = new Map();
  for (const row of selected) {
    const rootId = row.scope === 'worker' ? row.root : row.id;
    if (matched.has(rootId)) needed.set(rootId, matched.get(rootId));
  }
  const { themes, catalog, motionPolicy } = context;
  const themeIds = new Set();
  for (const record of needed.values()) {
    if (Object.hasOwn(record, 'family')) themeIds.add(themeFor(themes, record.family).theme);
  }
  await themes.load([...themeIds]);
  const { identities } = resolveIdentities({ agents: Object.fromEntries(needed), catalog, themes });
  const tone = { ...context.tone, mode };
  selected.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const agents = selected.map(row => {
    const worker = row.scope === 'worker';
    const state = displayedState(worker ? row : roots.get(row.id), now);
    const resolved = identities.get(worker ? row.root : row.id);
    return {
      agentId: row.id, state, identity: resolved ? publicIdentity(resolved, tone) : null,
      motion: presentationFor(state).motion, motionPolicy, issue: resolved ? null : 'identity-unavailable',
    };
  });
  return { schema: 1, agents };
}

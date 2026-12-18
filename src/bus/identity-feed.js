// Read-only presentation of Relay's registry for remote client adapters.
import { themeFor } from '../config.js';
import { decayTo, presentationFor, ttlFor } from '../protocol/intent.js';
import { bindPortraitTheme, readPortrait } from '../theme/portrait.js';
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

/** @typedef {Awaited<ReturnType<typeof import('../observe/context.js').loadContext>>} LoadedContext */

/**
 * @param {object} options
 * @param {any} options.snapshot relay's registry snapshot
 * @param {Record<string, any>} options.sessions
 * @param {Pick<LoadedContext, 'themes' | 'catalog' | 'tone' | 'motionPolicy'> & {paths: Parameters<typeof bindPortraitTheme>[0]}} options.context
 * @param {number} options.now
 * @param {string | null} [options.agentId]
 * @param {string} [options.mode]
 */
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
  // At most one root supplies a point read. A failed binding faults only its art.
  const binding = agentId !== null && themeIds.size
    ? await bindPortraitTheme(context.paths, [...themeIds][0]).catch(() => null) : null;
  try {
    await themes.load([...themeIds], binding ? { readFile: binding.readDescriptor } : undefined);
    return await presentAgents({ selected, needed, roots, catalog, themes, tone: { ...context.tone, mode },
      now, motionPolicy, point: agentId !== null, binding });
  } finally {
    await binding?.close();
  }
}

async function presentAgents({ selected, needed, roots, catalog, themes, tone, now, motionPolicy, point, binding }) {
  const { identities } = resolveIdentities({ agents: Object.fromEntries(needed), catalog, themes });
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
  if (point && agents.length) {
    const entry = agents[0];
    let portrait = null;
    if (entry.identity) {
      try {
        const { theme, member } = entry.identity;
        const pack = themes.packFor(theme);
        if (!binding) throw new Error('portrait theme unavailable');
        await binding.check(pack);
        const candidate = await readPortrait(pack, member, entry.state, tone.mode, {
          openFile: file => binding.openArt(pack, member, file),
        });
        await binding.check(pack);
        portrait = candidate;
      } catch {
        entry.issue = 'portrait-unavailable';
      }
    }
    return { schema: 1, agents: [{ ...entry, portrait }] };
  }
  return { schema: 1, agents };
}

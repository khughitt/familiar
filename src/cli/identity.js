// `identity-feed`, `whoami` and `projects`: who each agent and checkout is.
import { readFileSync, statSync } from 'node:fs';
import { assertId, assetsFor, STATES } from 'familiar-theme';
import { readSnapshot } from 'relay';
import { themeFor } from '../config.js';
import { lookupFamily } from '../bus/family.js';
import { identityFeed } from '../bus/identity-feed.js';
import { displayProject, gitContext, projectKeyFor } from '../bus/identity.js';
import { paths as resolvePaths } from '../bus/paths.js';
import { matchPin, pinPath } from '../bus/pins.js';
import { lookupProjectColor, NO_PROJECT } from '../bus/project-color.js';
import { resolveIdentity } from '../bus/resolve.js';
import { readSessions } from '../bus/sessions.js';
import { codexHomePath } from '../install/codex.js';
import { codexSelection } from '../install/codex-selection.js';
import { loadContext } from '../observe/context.js';
import { roleFromEnv } from '../observe/enrich.js';
import { slotSpec } from '../protocol/slot-hues.js';
import { boxFor } from '../render/term/box.js';
import { gridPlan, layoutRow } from '../render/term/cells.js';
import { transmitAcross } from '../render/term/kitty.js';
import { BOLD, RESET } from '../render/term/sgr.js';
import { identityColors } from '../theme/ramp.js';
import { cliColor, cliSwatch, usageError } from './options.js';
import { reportTasksWarnings } from './tasks-warnings.js';
import { terminalGraphics, viewRows } from './terminal-view.js';

// The identity pipeline whoami and projects share: the context (config, tone, pin
// catalog and the live themes), then one directory at a time through git, tasks, the
// family file and the resolver. Each directory's family picks its theme, and only that
// theme is loaded. The asset proof (assetsFor) is part of resolving, not of printing: an
// identity whose sprites are missing is not an identity the surfaces can show.
//
// `role` is the agent's role: whoami reports the invoking agent's (FAMILIAR_ROLE), while
// projects lists checkouts, which have no role, and passes null.
async function identityResolver({ role }) {
  const { config, tone, catalog, themes } = await loadContext();
  return {
    config,
    tone,
    catalog,
    async resolve(cwd) {
      const { remote, repoRoot, repositoryRoot } = await gitContext(cwd);
      const projectKey = projectKeyFor({ remote, repositoryRoot, cwd });
      const project = displayProject({ repoRoot, cwd });
      const pin = matchPin(catalog, { remote, repoRoot, repositoryRoot, project });
      const { color: projectColor, prefix, root, warnings } = repoRoot
        ? await lookupProjectColor(repoRoot)
        : NO_PROJECT;
      const family = root === null ? null : await lookupFamily(root);
      await themes.load([themeFor(config, family).theme]);
      const identity = resolveIdentity({
        projectKey, project, remote, repoRoot, repositoryRoot, projectColor,
        family, role, catalog, themes,
      });
      const pack = themes.packFor(identity.theme);
      assetsFor(pack, identity.member, tone.mode);
      return { identity, pack, pin, prefix, warnings, repoRoot };
    },
  };
}

// The repository's Codex selection, which convergence writes as the repository's face: its
// member with no role. A roled whoami resolves that face again rather than comparing the
// config against its own role's member, which convergence never writes.
async function codexSelectionFor({ cwd, repoRoot, identity }) {
  const face = identity.role === null
    ? identity
    : (await (await identityResolver({ role: null })).resolve(cwd)).identity;
  return codexSelection({
    repoRoot, themeId: face.theme, memberId: face.member,
    codexHome: codexHomePath(),
  });
}

const codexLine = ({ state, pet, current, reason }) => state === 'selected' ? pet
  : state === 'stale' ? `${current} · ${reason}`
    : reason;

/** @param {import('./options.js').Invocation} invocation */
export async function identityFeedCommand({ values }) {
  if (values.tone !== undefined && !['dark', 'light'].includes(values.tone)) {
    throw usageError(`--tone must be dark or light, got ${JSON.stringify(values.tone)}`, 'identity-feed');
  }
  const paths = resolvePaths();
  const [ctx, snapshot, { sessions }] = await Promise.all([
    loadContext({ paths }), readSnapshot(), readSessions(paths.sessionsPath),
  ]);
  assertId(ctx.themes.themeId, 'config.yaml: theme', 'cats');
  const feed = await identityFeed({ snapshot, sessions, context: ctx, now: Date.now(), agentId: values.agent, mode: values.tone });
  process.stdout.write(`${JSON.stringify(feed)}\n`);
}

/** @param {import('./options.js').Invocation} invocation */
export async function whoamiCommand({ positionals, mode }) {
  const cwd = positionals[0] ?? process.cwd();
  const resolver = await identityResolver({ role: roleFromEnv(process.env) });
  const { identity, prefix, warnings, repoRoot } = await resolver.resolve(cwd);
  reportTasksWarnings(warnings);
  const { hue } = slotSpec(identity.slot);
  const codex = repoRoot ? await codexSelectionFor({ cwd, repoRoot, identity }) : null;
  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify({
      project: identity.project,
      family: identity.family,
      theme: identity.theme,
      themeSource: identity.themeSource,
      role: identity.role,
      slot: identity.slot,
      color: identity.projectColor,
      source: identity.source,
      hue,
      member: { id: identity.member, label: identity.label },
      memberSource: identity.memberSource,
      anchor: identity.anchor,
      codex,
    })}\n`);
    return;
  }
  process.stdout.write(
    `${identity.project}\n` +
    `  family  ${identity.family ?? '—'} · theme ${identity.theme} (${identity.themeSource})\n` +
    `  role    ${identity.role ?? '—'} · member ${identity.label} (${identity.memberSource})\n` +
    `  slot    ${identity.slot} · hue ${hue}°\n` +
    (identity.projectColor ? `  colour  ${identity.projectColor} · ${prefix}\n` : '') +
    `  member  ${identity.label} (${identity.member})\n` +
    (codex ? `  codex   ${codexLine(codex)}\n` : ''),
  );
}

/** @param {import('./options.js').Invocation} invocation */
export async function projectsCommand({ positionals, values, color, mode }) {
  const resolver = await identityResolver({ role: null });
  // With no DIR the pin catalog is the list. A `remote:` or `project:` pin
  // names no directory, so only `path:` pins can be walked.
  const given = positionals.length > 0
    ? positionals
    : resolver.catalog.identities.flatMap((pin) => (pin.path ? [pinPath(pin.path)] : []));
  // A path that is not there is a typo and an error. A path that is not a
  // directory is what `~/src/*` sweeps up beside the checkouts, and is skipped.
  const dirs = given.filter((dir) => {
    let stat;
    try {
      stat = statSync(dir);
    } catch {
      throw new Error(`no such directory: ${dir}`);
    }
    return stat.isDirectory();
  });
  const resolved = await Promise.all(dirs.map((dir) => resolver.resolve(dir)));
  reportTasksWarnings(resolved.flatMap(({ warnings }) => warnings));
  resolved.sort((a, b) => a.identity.project.localeCompare(b.identity.project));

  // Without --rows each theme's own rows apply, so the override is checked once here.
  const rowsOverride = viewRows(values.rows, null);
  const state = values.state ?? 'idle';
  if (!STATES.includes(state)) {
    throw new Error(`unknown state "${state}" — one of: ${STATES.join(', ')}`);
  }
  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify({
      projects: resolved.map(({ identity }) => ({
        project: identity.project,
        family: identity.family,
        theme: identity.theme,
        themeSource: identity.themeSource,
        member: identity.member,
        label: identity.label,
        memberSource: identity.memberSource,
        slot: identity.slot,
        color: identity.projectColor,
        source: identity.source,
      })),
    })}\n`);
    return;
  }
  const { interactive, graphical, frame, noGraphics } = terminalGraphics();
  if (interactive && !graphical) {
    process.stderr.write(
      `familiar: ${noGraphics} — showing captions only, no art\n`
    );
  }

  const useColor = cliColor({ color });
  // One group per theme, in first-use order (the projects are sorted by name): a
  // family's checkouts draw from its theme, so the list reads as one roster per theme.
  const groups = new Map();
  for (const entry of resolved) {
    const { theme } = entry.identity;
    if (!groups.has(theme)) groups.set(theme, { pack: entry.pack, entries: [] });
    groups.get(theme).entries.push(entry);
  }
  const gutter = 4;
  const width = interactive ? process.stdout.columns : undefined;
  for (const [theme, { pack, entries }] of groups) {
    const rows = rowsOverride ?? pack.rows;
    const cells = entries.map(({ identity }) => {
      const colors = identityColors(identity, resolver.tone);
      const swatch = cliSwatch(identity.projectColor ?? colors.base, { color: useColor });
      const name = useColor ? `${BOLD}${identity.project}${RESET}` : identity.project;
      // resolve() proved the member's assets exist. Idle is what a roster shows,
      // as it is for `theme show`; --state asks for another pose.
      const png = graphical
        ? readFileSync(assetsFor(pack, identity.member, resolver.tone.mode)[state].terminal)
        : null;
      return {
        lines: [
          `  ${swatch}  ${name}`,
          `      ${identity.label} · ${identity.memberSource} · ${identity.source}`,
        ],
        png,
        cols: png ? boxFor(png, rows).cols : 0,
      };
    });
    // The sprite is part of the cell's width: a wide member must not overhang the
    // caption column beside it.
    const { cellWidth, perRow } = gridPlan(cells.map((c) => c.lines), {
      width, gutter, minCellWidth: Math.max(0, ...cells.map((c) => c.cols)),
    });
    process.stdout.write(`\n  ${theme} — ${pack.label}\n\n`);
    for (let start = 0; start < cells.length; start += perRow) {
      const row = cells.slice(start, start + perRow);
      if (graphical) {
        // The caption's two-space indent is where the sprite's box starts too, so
        // the art sits over its own name; each advance is one whole cell.
        process.stdout.write('  ' + transmitAcross(
          row.map((c) => ({ png: c.png, cols: c.cols, advance: cellWidth + gutter })),
          { rows, frame },
        ));
      }
      process.stdout.write(layoutRow(row.map((c) => c.lines), { cellWidth, gutter }).join('\n') + '\n\n');
    }
  }
  if (groups.size === 0) {
    process.stdout.write('\n  (no projects: pass directories, or pin paths in identities.yaml)\n\n');
  }
}

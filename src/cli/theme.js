// The `theme` commands: list, preview, show, sheet, add, remove and validate.
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assetsFor, decodeRgba, DEFAULT_ROLE, defaultMember, encodeRgba, loadThemePackSync, memberOrThrow,
  STATES, validateThemePack,
} from 'familiar-theme';
import { loadConfig, loadTone, themeDirFor, themeIdsOf } from '../config.js';
import { paths as resolvePaths } from '../bus/paths.js';
import { codexPetRefresh } from '../install/pet-refresh.js';
import { assertPackMatchesDirectory } from '../observe/context.js';
import { composeGrid, composeStrip, padTo, scaleTo } from '../render/term/contact.js';
import { transmit } from '../render/term/kitty.js';
import { escapeControlChars, printedWidth, sanitize } from '../render/term/sgr.js';
import { addTheme, removeTheme } from '../theme/add.js';
import { listThemes, replacementBackups, stagingStatus } from '../theme/catalog.js';
import { readReceipt, receiptPath } from '../theme/receipt.js';
import { terminalGraphics, viewRows } from './terminal-view.js';

// A member's roles as the theme views print them: `default` first, then the rest in
// declaration order. A member with none is reachable only by a project's pin.
function rolesText(roles) {
  if (roles.length === 0) return '(pin only)';
  return [...roles].sort((a, b) => Number(b === DEFAULT_ROLE) - Number(a === DEFAULT_ROLE)).join(', ');
}

// The `theme sheet` caption row: label, id, then the member's roles. No swatch: since
// spec-version 2 a member holds no slot, so it has no colour of its own to show.
export function sheetRowCaptions(rows) {
  const idWidth = Math.max(...rows.map((row) => row.id.length));
  return rows.map((row) => `  ${row.member.label.padEnd(20)}${row.id.padEnd(idWidth)}  ${rolesText(row.member.roles)}\n`);
}

/** @param {import('./options.js').Invocation} invocation */
export async function themePreviewCommand({ positionals, values, mode }) {
  const memberId = positionals[0];

  const paths = resolvePaths();
  const { themeId: activeId } = await loadConfig({ paths });
  const themeId = values.theme ?? activeId;

  const rows = listThemes(paths);
  const row = rows.find((r) => r.id === themeId);
  if (!row) {
    throw new Error(
      `unknown theme "${themeId}" — available: ${rows.map((r) => r.id).join(', ') || '(none)'}`
    );
  }
  const pack = loadThemePackSync(row.dir);
  // The terminal's colour scheme (dark|light), not the command's output mode.
  const { mode: schemeMode } = await loadTone({ paths });

  if (values.state !== undefined && !STATES.includes(values.state)) {
    throw new Error(`unknown state "${values.state}" — one of: ${STATES.join(', ')}`);
  }
  const states = values.state === undefined ? STATES : [values.state];

  const member = memberOrThrow(pack, memberId);
  const assets = assetsFor(pack, memberId, schemeMode);

  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify({
      theme: themeId,
      member: { id: memberId, label: member.label, persona: member.persona, roles: member.roles },
      states: states.map((state) => ({ state, pose: member.poses[state] })),
    })}\n`);
    return;
  }

  const { graphical, frame } = terminalGraphics();
  process.stdout.write(`\n  ${member.label} · ${themeId} · roles ${rolesText(member.roles)}\n  ${member.persona}\n\n`);
  for (const state of states) {
    // Caption UNDER the art, for the same constant-box reason as the theme grid
    // below — see the note there. The pose text is long enough to wrap, which made
    // the mis-association worse here than anywhere else.
    // THE SAME HEIGHT THE EMITTER USES, from the same place: the theme's one row
    // count, carried onto every state's asset as assets[state].rows. A preview that
    // renders at a different height than the live terminal is not a preview.
    if (graphical) {
      process.stdout.write(transmit(readFileSync(assets[state].terminal), { rows: assets[state].rows, frame }));
    }
    process.stdout.write(`  ${state}: ${member.poses[state]}\n`);
  }
}

/** @param {import('./options.js').Invocation} invocation */
export async function themeAddCommand({ positionals, values, mode }) {
  const paths = resolvePaths();
  const active = new Set(themeIdsOf(await loadConfig({ paths })));
  const result = await addTheme({ paths, source: positionals[0], replace: values.replace === true });
  const isActive = active.has(result.id);
  const { homes, warnings } = codexPetRefresh({
    themeId: result.id, home: homedir(), codexHome: process.env.CODEX_HOME,
  });
  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify({
      id: result.id, dir: result.dir, members: result.members, active: isActive, codexHomesToRefresh: homes,
    })}\n`);
  } else {
    process.stdout.write(`installed theme '${result.id}' (${result.members} members) at ${escapeControlChars(result.dir)}\n`);
    if (!isActive) {
      process.stdout.write(`activate with: set "theme: ${result.id}" in ${escapeControlChars(paths.configPath)}\n`);
    }
    for (const home of homes) {
      process.stdout.write(`Codex pets need a rebuild. Set CODEX_HOME to ${escapeControlChars(JSON.stringify(home))} and run familiar install pets.\n`);
    }
    if (homes.length && !isActive) {
      process.stdout.write('Activate this theme before rebuilding. familiar install pets compiles configured themes.\n');
    }
  }
  for (const warning of warnings) {
    const { home, detail } = warning;
    const line = mode === 'json'
      ? JSON.stringify({ warning: { kind: 'codex-home-inspection', home, detail } })
      : `familiar: theme add: could not inspect Codex home ${escapeControlChars(JSON.stringify(home))}: ${escapeControlChars(detail)}`;
    process.stderr.write(`${line}\n`);
  }
  if (result.cleanupError !== null) throw result.cleanupError;
}

/** @param {import('./options.js').Invocation} invocation */
export async function themeRemoveCommand({ positionals, mode }) {
  const result = await removeTheme({ paths: resolvePaths(), id: positionals[0] });
  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const what = [result.removed.pack && 'pack', result.removed.receipt && 'receipt'].filter(Boolean).join(' and ');
  process.stdout.write(`removed theme '${result.id}' (${what})\n`);
}

/** @param {import('./options.js').Invocation} invocation */
export async function themeListCommand({ mode }) {
  // Deliberately NOT loadContext(): a broken theme on disk must not stop you
  // LISTING what is on disk — that is exactly when you need the list. Each
  // pack is loaded independently and a failure is reported on its own row.
  const paths = resolvePaths();
  const active = new Set(themeIdsOf(await loadConfig({ paths })));
  const rows = listThemes(paths);
  // The checks every live theme passes (src/observe/context.js), so a theme listed as
  // readable is one a session can draw from.
  const loadRow = (row) => {
    const pack = loadThemePackSync(row.dir);
    assertPackMatchesDirectory(pack, row.id);
    return pack;
  };

  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify(rows.map((row) => {
      let pack = null, error = null;
      try { pack = loadRow(row); } catch (err) { error = err.message; }
      return {
        id: row.id,
        active: active.has(row.id),
        source: row.shadowed ? 'user (shadows shipped)' : row.source,
        label: pack?.label ?? null,
        members: pack ? pack.members.size : null,
        description: pack?.description ?? null,
        error,
      };
    }))}\n`);
    return;
  }

  const configured = Number(process.env.COLUMNS);
  const columns = process.stdout.columns || (Number.isSafeInteger(configured) && configured > 0 ? configured : 100);
  const wrap = (text, indent) => {
    const lines = [];
    let line = indent;
    for (const word of sanitize(text).split(/\s+/)) {
      const candidate = line === indent ? indent + word : `${line} ${word}`;
      if (line !== indent && printedWidth(candidate) > columns) {
        lines.push(line);
        line = indent + word;
      } else line = candidate;
    }
    return [...lines, line].join('\n');
  };

  process.stdout.write('\n');
  for (const row of rows) {
    const status = active.has(row.id) ? 'active' : '';
    const notes = [];
    let detail;
    try {
      const pack = loadRow(row);
      const source = row.shadowed ? 'user (shadows shipped)' : row.source;
      detail = `${pack.label.padEnd(16)}${String(pack.members.size).padStart(2)} members   ${source}`;
      if (pack.description) notes.push(pack.description);
    } catch (error) {
      detail = `— unreadable: ${error.message}`;
    }
    if (row.source === 'user') {
      const read = readReceipt(paths, row.id);
      notes.push(read.verdict === 'validated'
        ? `validated ${read.receipt.installedAt.slice(0, 10)} from ${sanitize(read.receipt.source.kind === 'https' ? read.receipt.source.url : read.receipt.source.path)}`
        : read.verdict === 'invalid'
          ? `invalid receipt at ${sanitize(receiptPath(paths, row.id))} (${sanitize(read.reason)}) — remove it and reinstall the theme`
          : 'never validated (manual install)');
    }
    const heading = `  ${row.id.padEnd(12)}${status.padEnd(10)}${detail}`;
    const wide = printedWidth(heading) <= columns;
    const rowText = wide ? heading : [wrap(`${row.id} ${status}`.trim(), '  '), wrap(detail, '    ')].join('\n');
    const indent = wide && columns >= 60 ? ' '.repeat(24) : '    ';
    process.stdout.write([rowText, ...notes.map(note => wrap(note, indent))].join('\n') + '\n');
  }
  const staging = stagingStatus(paths);
  if (staging === 'occupied') {
    process.stdout.write('  theme add staging present — another add may be running; abandoned staging is cleaned by the next add\n');
  } else if (staging === 'not-a-directory') {
    process.stdout.write(`  ${join(paths.userThemesDir, '.staging')} is not a directory — remove it\n`);
  }
  // A backup survives only a replacement whose restore failed: the one copy of a theme.
  const backups = replacementBackups(paths);
  if (backups.notADirectory) process.stdout.write(`  ${backups.root} is not a directory — remove it\n`);
  for (const { id, path } of backups.backups) {
    process.stdout.write(`  replacement backup of '${sanitize(id)}' at ${sanitize(path)} — restore or remove it\n`);
  }
  process.stdout.write('\n');
}

/** @param {import('./options.js').Invocation} invocation */
export async function themeValidateCommand({ positionals, mode }) {
  const pack = await validateThemePack(resolve(positionals[0]));
  // `default` first, then every other role in the order the members declare them.
  const roles = [DEFAULT_ROLE, ...[...pack.byRole.keys()].filter((role) => role !== DEFAULT_ROLE)];
  const locales = pack.world === null ? null
    : [...pack.world.locales].map(([name, locale]) => ({ name, places: locale.places.length }));
  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify({
      id: pack.id, label: pack.label, members: pack.members.size, roles,
      defaultMember: defaultMember(pack), world: locales === null ? null : { locales },
      specVersion: pack.specVersion,
    })}\n`);
    return;
  }
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  process.stdout.write(
    `${pack.id} — ${pack.label}\n` +
    `  ${plural(pack.members.size, 'member')}; default member ${defaultMember(pack)}\n` +
    `  roles ${roles.map((role) => `${role} (${pack.byRole.get(role)})`).join(', ')}\n` +
    `  world ${locales === null ? 'none'
      : locales.map(({ name, places }) => `${name} (${plural(places, 'place')})`).join(', ')}\n` +
    `  conforms to spec-version ${pack.specVersion}\n`,
  );
}

/** @param {import('./options.js').Invocation} invocation */
export async function themeShowCommand({ positionals, values, mode }) {
  const paths = resolvePaths();
  const { themeId: activeId } = await loadConfig({ paths });
  const themes = listThemes(paths);
  const wanted = positionals[0] ?? activeId;

  const row = themes.find((r) => r.id === wanted);
  if (!row) {
    throw new Error(
      `unknown theme "${wanted}" — available: ${themes.map((r) => r.id).join(', ') || '(none)'}`
    );
  }

  const pack = loadThemePackSync(row.dir);
  const ctxTone = await loadTone({ paths });
  // The terminal's colour scheme (dark|light), not the command's output mode.
  const { mode: schemeMode } = ctxTone;

  if (mode === 'json') {
    // The fault is the member's asset proof, the same one the text view draws from.
    const members = [...pack.members.values()].map((member) => {
      let fault = null;
      try {
        assetsFor(pack, member.id, schemeMode);
      } catch (error) {
        fault = error.message;
      }
      return { id: member.id, label: member.label, roles: member.roles, fault };
    });
    process.stdout.write(`${JSON.stringify({
      id: row.id, label: pack.label, source: row.source, shadowed: row.shadowed ?? false, members,
    })}\n`);
    return;
  }

  const { interactive, graphical, frame, noGraphics } = terminalGraphics();

  // THIS VERB'S ENTIRE VALUE IS THE ART — README says `familiar theme show` renders
  // the theme's members WITH their art. Without graphics (a plain TERM, or a
  // tmux pane the probe refuses — and for tmux it says which setting) it silently
  // degrades to a bare member listing. `preview` stays quiet about this on
  // purpose (tests/bin-familiar-themes.test.js pins that); `theme` does not, because
  // a human judging whether a cast coheres as a set needs to know
  // they are looking at labels, not the set.
  if (interactive && !graphical) {
    process.stderr.write(
      `familiar: ${noGraphics} — showing labels only, no art\n`
    );
  }

  const rows = viewRows(values.rows, pack.rows);

  // The header names the DIRECTORY (row.id), not pack.id. themeDirFor resolves
  // by directory, so a pack whose theme.yaml disagrees is still reached by the
  // directory's name — printing pack.id would name something unreachable.
  process.stdout.write(`\n  ${row.id} — ${pack.label} · ${row.source}${row.shadowed ? ' (shadows shipped)' : ''}\n`);
  if (pack.description) process.stdout.write(`  ${pack.description}\n`);
  process.stdout.write('\n');

  // DECLARATION ORDER: the cast as its author wrote it. Since spec-version 2 a member
  // holds roles, not slots, so the caption names the roles a member answers to.
  const idWidth = Math.max(...[...pack.members.keys()].map((id) => id.length));
  for (const member of pack.members.values()) {
    // assetsFor + readFileSync + transmit live in ONE try per member. The build
    // workflow writes every member block up front and fills sprites one member at
    // a time, so every intermediate state of a theme under construction has more
    // members than sprite sets — assetsFor throwing on a faulted asset-root or a
    // missing <state>.png is the ORDINARY case this view exists to survive, not an
    // edge case. One bad member labels itself; the others still draw.
    let fault = null;
    let rendered = null;
    try {
      const assets = assetsFor(pack, member.id, schemeMode);
      if (graphical) {
        // A STRIP, NOT A GRID, and that is a property of transmit(): it sends
        // C=1 (the image does not move the cursor) and then advances by hand
        // with exactly `rows` newlines, so consecutive images always stack
        // vertically. Side by side would need a placement-capable
        // emitter that does not exist — see docs/terminal-rendering.md#failure-and-evidence-gaps.
        rendered = transmit(readFileSync(assets.idle.terminal), { rows, frame });
      }
    } catch (error) {
      fault = error.message;
    }

    // THE CAPTION GOES UNDER THE SPRITE, and the reason is that transmit() always
    // advances by the full `rows` regardless of how much of that box the art fills,
    // so a sleeping loaf leaves most of its box empty at the TOP. With the label
    // printed first, that empty space opens up between a label and the sprite it
    // names, and closes the gap to the sprite ABOVE it — every short pose captions
    // the wrong cat. Printing the caption afterwards puts it against the bottom of
    // a box of CONSTANT height, which is what makes the association read correctly
    // — for a floor-anchored member the art reaches that edge, and for a
    // center-anchored one the box does.
    if (rendered) process.stdout.write(rendered);

    process.stdout.write(
      `  ${member.label.padEnd(20)}${member.id.padEnd(idWidth)}  ${rolesText(member.roles)}`
      + `${fault === null ? '' : `  ${fault}`}\n`
    );
  }
  process.stdout.write('\n');
}

/** @param {import('./options.js').Invocation} invocation */
export async function themeSheetCommand({ values, mode }) {
  // THE WHOLE THEME AT A GLANCE: one row per member, six poses across it, at whatever
  // height fits your screen. `theme` shows every member in ONE state and `preview`
  // shows one member in six — the sheet neither of them can draw is the one that puts
  // every member beside every state, and that is the view you want when judging
  // whether a roster reads as a set.
  //
  // Each row is composed into a SINGLE image before it is transmitted, because
  // transmit() stacks and cannot place (see contact.js). That also means --out can
  // hand back the exact same picture as a file, which is the only way to look at this
  // on a terminal without kitty graphics.
  const paths = resolvePaths();
  const { themeId: activeId } = await loadConfig({ paths });

  const { rows: rowsArg, theme: themeArg, member: memberArg, out: outArg } = values;

  const wanted = themeArg ?? activeId;
  const pack = loadThemePackSync(themeDirFor(paths, wanted));
  const ctxTone = await loadTone({ paths });
  // The terminal's colour scheme (dark|light), not the command's output mode.
  const { mode: schemeMode } = ctxTone;

  // Unflagged, a contact sheet shows the art at the size the live surfaces ship it at.
  const rows = viewRows(rowsArg, pack.rows);

  const ids = memberArg === undefined
    ? [...pack.members.keys()]
    : [memberOrThrow(pack, memberArg).id];

  // json with no --out has no file to describe and nothing worth rendering (a
  // sprite belongs in the terminal or in --out's PNG, never embedded in JSON) --
  // metadata only, before any image decoding runs.
  if (mode === 'json' && outArg === undefined) {
    process.stdout.write(`${JSON.stringify({ theme: pack.id, label: pack.label, members: ids, states: STATES })}\n`);
    return;
  }

  // ONE BOX FOR THE WHOLE SHEET, computed before anything is drawn. Members have
  // different canvas sizes, so scaling each to the same HEIGHT still leaves them
  // different widths — and columns that do not line up defeat the point of reading
  // down a column. Every frame is padded to the widest one instead.
  const FRAME_H = 128;   // composition height; the terminal scales the finished row
  const decoded = ids.map((id) => ({
    id,
    member: memberOrThrow(pack, id),
    frames: STATES.map((state) => {
      const assets = assetsFor(pack, id, schemeMode);
      return {
        ...scaleTo(decodeRgba(readFileSync(assets[state].terminal)), { height: FRAME_H }),
        anchor: memberOrThrow(pack, id).anchor,
      };
    }),
  }));
  const boxW = Math.max(...decoded.flatMap((row) => row.frames.map((f) => f.w)));
  const boxed = decoded.map((row) => ({
    ...row,
    frames: row.frames.map((f) => padTo(f, { width: boxW, height: FRAME_H })),
  }));

  if (outArg !== undefined) {
    const grid = composeGrid(boxed.map((row) => row.frames), { gap: 8, rowGap: 16 });
    writeFileSync(outArg, encodeRgba(grid));
    if (mode === 'json') {
      process.stdout.write(`${JSON.stringify({
        theme: pack.id, members: ids, states: STATES, out: outArg, width: grid.w, height: grid.h,
      })}\n`);
      return;
    }
    process.stdout.write(
      `\n  ${pack.id} — ${STATES.join(', ')}\n`
      + `  ${boxed.length} member${boxed.length === 1 ? '' : 's'} x ${STATES.length} states -> ${outArg} (${grid.w}x${grid.h})\n\n`
    );
    return;
  }

  const { interactive, graphical, frame } = terminalGraphics();
  process.stdout.write(`\n  ${pack.id} — ${pack.label}\n  ${STATES.join('   ')}\n\n`);
  const captions = sheetRowCaptions(boxed);
  for (const [index, row] of boxed.entries()) {
    if (graphical) {
      process.stdout.write(transmit(encodeRgba(composeStrip(row.frames, { gap: 8 })), { rows, frame }));
    }
    // Caption UNDER the art, same constant-box reason as `theme` — see the note there.
    process.stdout.write(captions[index]);
  }
  if (interactive && !graphical) {
    process.stderr.write(
      'familiar: this terminal does not advertise kitty graphics, so no art was drawn — '
      + 'use `--out FILE` to write the contact sheet as a PNG\n'
    );
  }
  process.stdout.write('\n');
}

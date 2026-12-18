// `install pets`: compile every configured theme into Codex pets.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assetsFor, decodeRgba, encodeRgba, loadAnimationMember, STATES } from 'familiar-theme';
import { loadConfig, themeDirFor, themeIdsOf } from '../config.js';
import { paths as resolvePaths } from '../bus/paths.js';
import { applyCodexProjectSync, codexHomePath, planCodexProjectSync } from '../install/codex.js';
import { STAMP_FILE, stampFor } from '../install/pet-stamp.js';
import { loadContext } from '../observe/context.js';
import { FRAME, petFile, petId, spritesheet, SPRITESHEET_PATH } from '../render/codex/pets.js';
import { usageError } from './options.js';
import { reportTasksWarnings } from './tasks-warnings.js';

/** @param {import('./options.js').Invocation} invocation */
export async function installPetsCommand({ values, mode }) {
  if (values.out !== undefined && values['sync-projects']) {
    throw usageError('--sync-projects cannot be combined with --out', 'install pets');
  }
  // AN OFFLINE GENERATOR THAT HAPPENS TO LIVE IN THE CLI, like the compositor integration's own
  // rule generator.
  // It runs once, at install; nothing on the hook path imports it.
  //
  // ONE PET PER (THEME, MEMBER). Codex 0.146 resolves `[tui] pet` through its normal config layers, so a
  // user-wide default and an override in a trusted project's `.codex/config.toml` can choose
  // different members. Config remains user-owned unless --sync-projects explicitly opts into
  // Familiar-managed local files; tracked project config is never rewritten.
  const paths = resolvePaths();
  const config = await loadConfig({ paths });
  if (config.motionPolicy === 'off') {
    throw new Error(
      'pets are disabled while motion is off; set motion to full or reduced to install Codex pets',
    );
  }
  const out = values.out !== undefined
    ? values.out
    : join(codexHomePath(), 'pets');

  const ctx = await loadContext({ paths, config });
  // EVERY LIVE THEME, OR NONE. Each theme `theme:` and `families:` name is loaded and
  // checked before any pet is written: a missing or invalid one fails the command by
  // name rather than being skipped, since a family whose pets were never compiled is
  // one whose sessions convergence refuses to select.
  const themeIds = themeIdsOf(config);
  for (const id of themeIds) themeDirFor(paths, id);
  await ctx.themes.load(themeIds);
  const packs = themeIds.map((id) => [id, ctx.themes.packFor(id)]);
  const projectSync = values['sync-projects']
    ? await planCodexProjectSync({ catalog: ctx.catalog, themes: ctx.themes, cwd: process.cwd() })
    : null;
  if (projectSync) reportTasksWarnings(projectSync.warnings);

  let written = 0;
  for (const [themeId, pack] of packs) for (const [memberId, member] of pack.members) {
    // The SAME resolver every other surface uses — not a second path to the same PNGs. The
    // sprites codex renders are byte-for-byte the ones the terminal and the bar render.
    const assets = assetsFor(pack, memberId, ctx.tone.mode);
    const poses = Object.fromEntries(
      STATES.map((state) => [state, decodeRgba(readFileSync(assets[state].terminal))]),
    );
    const { set: animationSet } = await loadAnimationMember(pack, memberId);

    // Keyed on the pair: two live themes may both hold a member of this id.
    const id = petId(themeId, memberId);
    const dir = join(out, id);
    mkdirSync(join(dir, 'assets'), { recursive: true });

    // INVALIDATE FIRST. Between here and the stamp write this pet is
    // half-replaced; without this unlink an interruption would leave the OLD
    // stamp vouching for a NEW, incomplete sheet — the one state the asset
    // gate cannot detect, because a stamp is exactly what it trusts.
    rmSync(join(dir, STAMP_FILE), { force: true });

    const sheet = encodeRgba(spritesheet({
      animationSet,
      roots: poses,
      anchor: member.anchor,
      motionPolicy: ctx.motionPolicy,
      readFrame: (path) => decodeRgba(readFileSync(path)),
    }));
    writeFileSync(join(dir, SPRITESHEET_PATH), sheet);
    writeFileSync(
      join(dir, 'pet.json'),
      JSON.stringify(petFile({
        id,
        displayName: member.label ?? memberId,
        description: member.persona ?? `familiar — ${member.label ?? memberId}`,
      }), null, 2) + '\n',
    );

    // PUBLISH LAST. The stamp is the only thing that says "this pet is
    // complete and belongs to this theme", so it is the last byte written.
    writeFileSync(join(dir, STAMP_FILE), JSON.stringify(stampFor({
      themeId,
      memberId,
      frame: FRAME,
      motionPolicy: ctx.motionPolicy,
      anchor: member.anchor ?? 'floor',
      sheet,
    }), null, 2) + '\n');
    written++;
  }

  if (projectSync) applyCodexProjectSync(projectSync);

  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify({
      written, out,
      sync: projectSync ? {
        configs: projectSync.configs.length,
        manual: projectSync.manual,
        missing: projectSync.missing,
        unpinnedSkip: projectSync.unpinnedSkip ?? null,
      } : null,
    })}\n`);
    return;
  }

  process.stdout.write(`wrote ${written} pets to ${out}\n`);
  if (!projectSync) {
    const userConfig = join(codexHomePath(), 'config.toml');
    process.stdout.write(
      'enable one with:  [tui] pet = "custom:familiar-<theme>--<member>"\n' +
      `user-wide: ${userConfig}\n` +
      'project (trusted): <project>/.codex/config.toml\n',
    );
  }
  if (projectSync) {
    process.stdout.write(
      `synced ${projectSync.configs.length} project pet config`
      + `${projectSync.configs.length === 1 ? '' : 's'}\n`,
    );
    for (const { path, setting } of projectSync.manual) {
      process.stdout.write(`tracked project config left unchanged: ${path}\nadd manually:\n${setting}`);
    }
    for (const path of projectSync.missing) {
      process.stdout.write(`skipped missing identity path: ${path}\n`);
    }
    if (projectSync.unpinnedSkip) {
      const { path, reason } = projectSync.unpinnedSkip;
      process.stdout.write(`did not sync the current directory (${path}): ${reason}\n`);
    }
  }
}

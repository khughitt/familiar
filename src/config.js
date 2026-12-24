import { readFile as fsReadFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, parseDocument } from 'yaml';
import { assertTone } from './theme/ramp.js';
import { assertId } from 'familiar-theme';
import { writeJsonAtomic } from './bus/store.js';
import { readReceipt, receiptPath } from './theme/receipt.js';
import { EPISODE_KINDS, POPUP_STYLES } from './attention/kinds.js';

const DEFAULT_THEME = 'cats';
const MOTION = new Set(['full', 'reduced', 'off']);
// The desktop popup (the animated familiar) is opt-in. Enabled, it plays these kinds
// unless `popup.kinds` names others, in the first style unless `popup.style` names another.
const POPUP_KINDS = Object.freeze(['error', 'needs-approval']);
const POPUP_KEYS = new Set(['enabled', 'kinds', 'style']);

/** @param {{paths: {configPath: string}, readFile?: (path: string, encoding: 'utf8') => Promise<string>}} options */
export async function loadConfig({ paths, readFile = fsReadFile }) {
  let text;
  try {
    text = await readFile(paths.configPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { themeId: DEFAULT_THEME, families: Object.freeze({}), motionPolicy: 'full', popup: parsePopup(undefined) };
    throw error;
  }
  const document = parseDocument(text);
  if (document.errors.length) throw document.errors[0];
  if (document.contents !== null && !isMap(document.contents)) throw new Error('config.yaml: expected a mapping');
  const data = document.toJS() ?? {};
  const motionPolicy = data.motion ?? 'full';
  if (!MOTION.has(motionPolicy)) {
    throw new Error(
      `config.yaml: motion must be full, reduced, or off (found ${JSON.stringify(motionPolicy)})`
    );
  }
  return {
    themeId: data.theme ?? DEFAULT_THEME,
    families: parseFamilies(data.families),
    motionPolicy,
    popup: parsePopup(data.popup),
  };
}

// `popup:` says whether the desktop popup plays at all, which episode kinds it plays
// and in which style of motion. `motion:` still decides whether it moves, fades or is
// not drawn; toasts and workspace markers are not affected.
function parsePopup(raw) {
  if (raw === undefined || raw === null) return Object.freeze({ enabled: false, kinds: POPUP_KINDS, style: POPUP_STYLES[0] });
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('config.yaml: popup must be a map with enabled, kinds and style');
  }
  for (const key of Object.keys(raw)) {
    if (!POPUP_KEYS.has(key)) throw new Error(`config.yaml: popup has unknown key ${JSON.stringify(key)} (expected enabled, kinds, style)`);
  }
  // A key that is present must hold a value: an emptied `kinds:` is not the default.
  const enabled = Object.hasOwn(raw, 'enabled') ? raw.enabled : false;
  if (typeof enabled !== 'boolean') {
    throw new Error(`config.yaml: popup.enabled must be true or false (found ${JSON.stringify(enabled)})`);
  }
  const kinds = Object.hasOwn(raw, 'kinds') ? raw.kinds : POPUP_KINDS;
  if (!Array.isArray(kinds)) {
    throw new Error(`config.yaml: popup.kinds must be a list of ${EPISODE_KINDS.join(', ')}`);
  }
  const seen = new Set();
  for (const kind of kinds) {
    if (!EPISODE_KINDS.includes(kind)) {
      throw new Error(`config.yaml: popup.kinds has ${JSON.stringify(kind)}; valid kinds are ${EPISODE_KINDS.join(', ')}`);
    }
    if (seen.has(kind)) throw new Error(`config.yaml: popup.kinds names ${JSON.stringify(kind)} twice`);
    seen.add(kind);
  }
  const style = Object.hasOwn(raw, 'style') ? raw.style : POPUP_STYLES[0];
  if (!POPUP_STYLES.includes(style)) {
    throw new Error(`config.yaml: popup.style must be ${POPUP_STYLES.join(' or ')} (found ${JSON.stringify(style)})`);
  }
  return Object.freeze({ enabled, kinds: Object.freeze([...kinds]), style });
}

// The kinds the popup plays under this config: none while it is disabled.
export function popupKindsOf({ popup }) {
  return popup.enabled ? [...popup.kinds] : [];
}

// `families:` maps a project family to the theme it draws from. Names and theme ids
// are charset-validated here; whether a named theme is installed is not checked at
// load, it surfaces per family where the pack is loaded.
function parseFamilies(raw) {
  if (raw === undefined || raw === null) return Object.freeze({});
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('config.yaml: families must be a map of family to theme id');
  }
  const families = {};
  for (const [family, theme] of Object.entries(raw)) {
    assertId(family, 'config.yaml: family', 'guild');
    assertId(theme, `config.yaml: families.${family}`, 'cats');
    families[family] = theme;
  }
  return Object.freeze(families);
}

// Every theme the config can make live: the default first, then each family's,
// distinct. `theme list` and `theme add` use it to say which themes are active.
export function themeIdsOf({ themeId, families }) {
  return [...new Set([themeId, ...Object.values(families)])];
}

// The theme a session's family draws from: its `families:` entry when the family is
// named there, else the default `theme:`. Pure, so the resolver and the views agree
// on one rule. `themeSource` says which of the two decided.
export function themeFor({ themeId, families }, family) {
  if (family !== null && Object.hasOwn(families, family)) {
    return { theme: families[family], themeSource: 'family' };
  }
  return { theme: themeId, themeSource: 'default' };
}

// A theme in ~/.config/familiar/themes/<id> shadows a shipped one of the same
// name. This is the whole of "themes are user-authorable": without it, the
// user themes dir is a path constant nothing resolves.
//
// The id is CHARSET-VALIDATED before it is joined, against the same regex that
// governs every other id in a theme pack (familiar-theme's ID_RE). Without it,
// `theme: ../../../../etc` in config.yaml resolves to /etc — a themes dir that
// is not a directory the themes live in. Self-inflicted, since it is the user's
// own config file, but "the user typed it" is not a reason for a path join to
// leave the directory it names.
export function themeDirFor(paths, themeId, { exists = existsSync } = {}) {
  assertId(themeId, 'config.yaml: theme', DEFAULT_THEME);
  const userDir = join(paths.userThemesDir, themeId);
  if (exists(userDir)) return userDir;
  const shippedDir = join(paths.themesDir, themeId);
  if (exists(shippedDir)) return shippedDir;

  const missing = `theme "${themeId}" is not installed`;
  const read = readReceipt(paths, themeId);
  if (read.verdict === 'absent') {
    throw new Error(`${missing} — run: familiar theme add SOURCE; familiar theme list`);
  }
  const receipt = JSON.stringify(receiptPath(paths, themeId));
  if (read.verdict === 'invalid') {
    throw new Error(`${missing}; invalid receipt at ${receipt} (${JSON.stringify(read.reason)})`
      + ' — remove that receipt, then run: familiar theme add SOURCE; familiar theme list');
  }
  const { source } = read.receipt;
  const origin = source.kind === 'https'
    ? `${JSON.stringify(source.url)} at commit ${source.commit}`
    : JSON.stringify(source.path);
  throw new Error(`${missing}; receipt ${receipt} records source ${origin}`
    + ' — remove that receipt, then run: familiar theme add SOURCE (using the recorded source)');
}

// SchemeTone is an INPUT. The core never asks a bar what the colorscheme is;
// something writes this file. Welding the color model to one bar would defeat
// the whole seam — which is exactly why the error below names `familiar scheme
// set`, the PORTABLE writer, and not any particular integration. A bare
// terminal with no compositor and no bar must be able to get itself running.
/** @param {{paths: {schemePath: string}, readFile?: (path: string, encoding: 'utf8') => Promise<string>}} options */
export async function loadTone({ paths, readFile = fsReadFile }) {
  let text;
  try {
    text = await readFile(paths.schemePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(
        `no scheme at ${paths.schemePath} — run: familiar scheme set dark|light`
      );
    }
    throw error;
  }
  const tone = JSON.parse(text);
  assertTone(tone);
  return { mode: tone.mode, satScale: tone.satScale };
}

// The PORTABLE writer, backing `familiar scheme set`. An integration may
// overwrite this file from a real colorscheme; on a bare terminal with no
// bar, this is how the file comes to exist at all. Without it, "runs
// anywhere" means "runs anywhere you have first hand-written a JSON file
// nobody told you about".
export async function writeTone(paths, tone) {
  assertTone(tone);
  await writeJsonAtomic(paths.schemePath, { mode: tone.mode, satScale: tone.satScale });
}

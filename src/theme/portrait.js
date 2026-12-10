import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { assertState, assetsFor, decodeRgba, LIMITS, memberAssetDir, pngSize } from 'familiar-theme';
import { themeDirFor } from '../config.js';

// The member's close-up for one state: `<asset-root>/profile/<pose>.png`, the form a
// notification shows. A member with no `profile` directory has no set (null). A set is
// all six states or none, so anything else (a missing state, a symlink at either level,
// which could leave the proven member directory, a non-file) is a fault for the caller to
// diagnose, never a reason to show another state's or another form's image.
export async function closeUpFor(pack, member, pose) {
  assertState(pose);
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

const sameEntry = (a, b) => a.dev === b.dev && a.ino === b.ino;

// Capture the directory selected by config before loading its descriptor. A
// point read spans both metadata and art, even if a theme update renames the pack.
export async function bindPortraitTheme(paths, id) {
  const selected = () => themeDirFor(paths, id);
  const before = await stat(selected(), { bigint: true });
  if (!before.isDirectory()) throw new Error('portrait theme is not a directory');
  return async pack => {
    const [loaded, current] = await Promise.all([stat(pack.dir, { bigint: true }), stat(selected(), { bigint: true })]);
    if (!sameEntry(before, loaded) || !sameEntry(before, current)) throw new Error('portrait theme changed');
  };
}

async function checkedFile(file) {
  if (await realpath(file) !== file) throw new Error('portrait directory changed');
  const entry = await lstat(file, { bigint: true });
  if (!entry.isFile()) throw new Error('portrait is not a regular file');
  return entry;
}

export async function readPortrait(pack, member, state, mode, { openFile = open } = {}) {
  const profile = await closeUpFor(pack, member, state);
  const file = profile ?? assetsFor(pack, member, mode)[state].terminal;
  const expected = await checkedFile(file);
  const held = await openFile(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await held.stat({ bigint: true });
    if (!before.isFile() || !sameEntry(expected, before)) throw new Error('portrait file changed');
    if (before.size > BigInt(LIMITS.MAX_ASSET_BYTES)) throw new Error('portrait exceeds byte limit');
    const size = Number(before.size);
    const buffer = Buffer.alloc(size + 1);
    let pos = 0;
    while (pos < buffer.length) {
      const { bytesRead } = await held.read(buffer, pos, buffer.length - pos, pos);
      if (!bytesRead) break;
      pos += bytesRead;
    }
    const named = await checkedFile(file);
    if (pos !== size || !sameEntry(before, named) || before.ctimeNs !== named.ctimeNs) {
      throw new Error('portrait file changed');
    }
    const bytes = buffer.subarray(0, pos);
    const { w, h } = pngSize(bytes);
    if (w > LIMITS.MAX_ASSET_SIDE || h > LIMITS.MAX_ASSET_SIDE || w * h > LIMITS.MAX_ASSET_PIXELS) {
      throw new Error('portrait dimensions exceed package limits');
    }
    decodeRgba(bytes);
    return { form: profile ? 'profile' : 'sprite', mediaType: 'image/png', data: bytes.toString('base64') };
  } finally {
    await held.close();
  }
}

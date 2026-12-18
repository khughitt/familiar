import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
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

const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const directoryFlags = readFlags | constants.O_DIRECTORY;

// Use the opened directory as the parent of the next lookup. Both forms name
// the held object even if an installer moves it elsewhere and later restores it.
async function directoryAnchor(handle) {
  if (process.platform === 'linux') return `/proc/self/fd/${handle.fd}`;
  if (process.platform !== 'darwin') throw new Error('no directory anchor on this platform');
  const directory = await handle.stat({ bigint: true });
  const anchor = `/.vol/${directory.dev}/${directory.ino}`;
  if (!sameEntry(directory, await stat(anchor, { bigint: true }))) throw new Error('directory anchor unavailable');
  return anchor;
}

async function openWithin(directory, parts) {
  const [name, ...rest] = parts;
  if (!name || name === '.' || name === '..') throw new Error('invalid portrait path');
  const path = join(await directoryAnchor(directory), name);
  if (!rest.length) return open(path, readFlags);
  const child = await open(path, directoryFlags);
  try {
    return await openWithin(child, rest);
  } finally {
    await child.close();
  }
}

async function boundedBytes(handle, limit) {
  const before = await handle.stat({ bigint: true });
  if (!before.isFile()) throw new Error('expected a regular file');
  if (before.size > BigInt(limit)) throw new Error('file exceeds byte limit');
  const size = Number(before.size);
  const buffer = Buffer.alloc(size + 1);
  let pos = 0;
  while (pos < buffer.length) {
    const { bytesRead } = await handle.read(buffer, pos, buffer.length - pos, pos);
    if (!bytesRead) break;
    pos += bytesRead;
  }
  const after = await handle.stat({ bigint: true });
  if (pos !== size || before.ctimeNs !== after.ctimeNs) throw new Error('file changed during read');
  return buffer.subarray(0, pos);
}

export async function bindPortraitTheme(paths, id) {
  const selected = () => themeDirFor(paths, id);
  const root = await open(selected(), directoryFlags);
  try {
    const before = await root.stat({ bigint: true });
    if (!sameEntry(before, await stat(await directoryAnchor(root), { bigint: true }))) {
      throw new Error('portrait directory unavailable');
    }
    return {
      close: () => root.close(),
      async check(pack) {
        const [loaded, current] = await Promise.all([stat(pack.dir, { bigint: true }), stat(selected(), { bigint: true })]);
        if (!sameEntry(before, loaded) || !sameEntry(before, current) || before.ctimeNs !== current.ctimeNs) {
          throw new Error('portrait theme changed');
        }
      },
      // The loader still proves the descriptor and member paths. Its metadata
      // bytes and the eventual selected art must originate in this same root.
      async readDescriptor() {
        const file = await openWithin(root, ['theme.yaml']);
        try { return await boundedBytes(file, LIMITS.MAX_DESCRIPTOR_BYTES); }
        finally { await file.close(); }
      },
      openArt(pack, member, file) {
        const memberRoot = memberAssetDir(pack, member);
        const asset = relative(memberRoot, file).split(sep);
        return openWithin(root, [...pack.members.get(member).assetRoot.split('/'), ...asset]);
      },
    };
  } catch (error) {
    await root.close();
    throw error;
  }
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
  const held = await openFile(file, readFlags);
  try {
    const before = await held.stat({ bigint: true });
    if (!before.isFile() || !sameEntry(expected, before)) throw new Error('portrait file changed');
    const bytes = await boundedBytes(held, LIMITS.MAX_ASSET_BYTES);
    const named = await checkedFile(file);
    if (!sameEntry(before, named) || before.ctimeNs !== named.ctimeNs) throw new Error('portrait file changed');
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

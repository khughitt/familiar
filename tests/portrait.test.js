import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, open, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { crc32, encodeRgba, LIMITS, loadThemePack } from 'familiar-theme';
import { readPortrait } from '../src/theme/portrait.js';
import { writeProfile, writeTheme } from './helpers/themes.js';

const pixel = n => encodeRgba({ w: 1, h: 1, buf: Uint8Array.of(n, 0, 0, 255) });

async function fixture(t) {
  const tmp = await mkdtemp(join(tmpdir(), 'fam-portrait-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const dir = writeTheme(tmp, 'fixture');
  return { dir, member: join(dir, 'sprites/pip'), pack: await loadThemePack(dir) };
}

test('the requested state uses the tone sprite, then either tone uses its close-up', async t => {
  const { dir, member, pack } = await fixture(t);
  const get = mode => readPortrait(pack, 'pip', 'working', mode);
  const portrait = (form, bytes) => ({ form, mediaType: 'image/png', data: bytes.toString('base64') });
  const base = portrait('sprite', await readFile(join(member, 'working.png')));
  assert.deepEqual(await get('light'), base);
  await writeFile(join(member, 'working.light.png'), pixel(12));
  assert.deepEqual(await get('light'), portrait('sprite', pixel(12)));
  assert.deepEqual(await get('dark'), base);
  const profile = writeProfile(dir, 'pip');
  await writeFile(join(profile, 'working.png'), pixel(44));
  for (const mode of ['dark', 'light']) assert.deepEqual(await get(mode), portrait('profile', pixel(44)));
  await rm(join(profile, 'working.png'));
  await assert.rejects(get('light'), /missing/);
});

test('refuses nonregular files, invalid PNG data and all three package size limits', async t => {
  const { dir, pack } = await fixture(t);
  const path = join(writeProfile(dir, 'pip'), 'idle.png');
  const get = () => readPortrait(pack, 'pip', 'idle', 'dark');
  await rm(path);
  await mkdir(path);
  await assert.rejects(get(), /regular file/);
  await rm(path, { recursive: true });
  await writeFile(path, 'invalid');
  await assert.rejects(get(), /PNG/);
  await truncate(path, LIMITS.MAX_ASSET_BYTES + 1);
  await assert.rejects(get(), /byte limit/);
  for (const [w, h] of [[LIMITS.MAX_ASSET_SIDE + 1, 1], [4096, 2049]]) {
    const png = pixel(4);
    png.writeUInt32BE(w, 16);
    png.writeUInt32BE(h, 20);
    png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
    await writeFile(path, png);
    await assert.rejects(get(), /dimensions/);
  }
});

test('a directory replacement while opening art cannot pair the old pack with new bytes', async t => {
  const { dir, pack } = await fixture(t);
  const replacement = async (file, flags) => {
    const held = await open(file, flags);
    await rename(dir, dir + '-previous');
    writeTheme(join(dir, '..'), 'fixture');
    await writeFile(join(dir, 'sprites/pip/idle.png'), pixel(75));
    return held;
  };
  await assert.rejects(readPortrait(pack, 'pip', 'idle', 'dark', { openFile: replacement }), /changed/);
  const fresh = await readPortrait(await loadThemePack(dir), 'pip', 'idle', 'dark');
  assert.equal(fresh.data, pixel(75).toString('base64'));
});

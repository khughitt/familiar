// The local copy of HQ's palette owns the model's identity colour.
import { readFileSync } from 'node:fs';
import { parse } from 'smol-toml';

/** @type {{version: number, vendor: Record<string, {prefix: string, rgb: string}>, model: Record<string, {family: string, rgb: string}>}} */
const palette = /** @type {any} */ (parse(readFileSync(new URL('../../../tools/palette.toml', import.meta.url), 'utf8')));
if (palette.version !== 1) throw new Error(`unsupported HQ palette version ${palette.version}`);
const vendors = new Map(Object.entries(palette.vendor).map(([key, entry]) => [entry.prefix, key]));
const families = new Map(Object.entries(palette.model).map(([key, entry]) => [entry.family, key]));

/**
 * @param {string | null | undefined} raw
 * @returns {{key: string, match: 'family' | 'vendor' | 'none'}}
 */
export function modelIdentity(raw) {
  const [prefix, ...tokens] = (raw ?? '').toLowerCase().split('-');
  const vendor = vendors.get(prefix);
  if (vendor !== undefined) {
    for (const token of tokens) {
      const key = `${prefix}-${token}`;
      if (Object.hasOwn(palette.model, key)) return { key, match: 'family' };
    }
    return { key: vendor, match: 'vendor' };
  }
  const family = families.get(prefix);
  return family === undefined ? { key: '', match: 'none' } : { key: family, match: 'family' };
}

export function modelColour(raw) {
  const { key, match } = modelIdentity(raw);
  if (match === 'family') return palette.model[key].rgb;
  if (match === 'vendor') return palette.vendor[key].rgb;
  return null;
}

import { readdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePetId } from '../render/codex/pets.js';

/** @param {{themeId: string, home: string, codexHome?: string}} options */
export function codexPetRefresh({ themeId, home, codexHome }) {
  const candidates = [resolve(home, '.codex'), resolve(home, '.codex-work')];
  if (codexHome) candidates.push(resolve(codexHome));

  const homes = [];
  const warnings = [];
  const inspected = new Set();
  for (const path of new Set(candidates)) {
    try {
      const pets = realpathSync(join(path, 'pets'));
      if (inspected.has(pets)) continue;
      const entries = readdirSync(pets, { withFileTypes: true });
      inspected.add(pets);
      const hasPet = entries.some((entry) => {
        if (parsePetId(entry.name)?.themeId !== themeId) return false;
        return entry.isDirectory() || (entry.isSymbolicLink()
          && statSync(join(pets, entry.name), { throwIfNoEntry: false })?.isDirectory());
      });
      if (hasPet) {
        homes.push(path);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') warnings.push({ home: path, detail: error.message });
    }
  }
  return { homes, warnings };
}

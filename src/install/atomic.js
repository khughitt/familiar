import { writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

/**
 * @param {string} path
 * @param {string} text
 * @param {object} [options]
 * @param {(path: string, text: string) => void} [options.write]
 * @param {(from: string, to: string) => void} [options.rename]
 * @param {(path: string) => void} [options.remove]
 * @param {() => string} [options.suffix]
 */
export function writeAtomicSync(path, text, {
  write = writeFileSync,
  rename = renameSync,
  remove = unlinkSync,
  suffix = randomUUID,
} = {}) {
  const temp = `${path}.tmp.${suffix()}`;
  try {
    write(temp, text);
    rename(temp, path);
  } catch (error) {
    try {
      remove(temp);
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        throw new AggregateError(
          [error, cleanupError],
          `atomic write failed and cleanup failed for ${temp}`,
        );
      }
    }
    throw error;
  }
}

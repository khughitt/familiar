// `scheme set`: the portable way to say whether this terminal is dark or light.
import { commandAt } from '../commands.js';
import { paths as resolvePaths } from '../bus/paths.js';
import { writeTone } from '../config.js';
import { usageError } from './options.js';

/** @param {import('./options.js').Invocation} invocation */
export async function schemeSetCommand({ positionals, values, mode }) {
  // Validated against the declared enum, not a hand-kept list: the same row completion
  // offers dark/light from.
  const [{ name: schemeArgName, values: schemeValues }] =
    /** @type {{name: string, values: string[]}[]} */ (commandAt(['scheme', 'set'])?.args);
  if (!schemeValues.includes(positionals[0])) {
    throw usageError(
      `${schemeArgName} must be one of ${schemeValues.join(', ')}, got ${JSON.stringify(positionals[0])}`,
      'scheme set',
    );
  }
  // The portable escape hatch. Without it, a machine with no bar cannot produce
  // a scheme.json at all, and `familiar` refuses to run — which would make the
  // "no compositor, no bar" promise false.
  const paths = resolvePaths();
  const tone = {
    mode: positionals[0],
    satScale: values.sat === undefined ? 1.0 : Number(values.sat),
  };
  await writeTone(paths, tone);
  if (mode === 'json') {
    process.stdout.write(`${JSON.stringify({
      scheme: tone.mode, saturation: tone.satScale, path: paths.schemePath,
    })}\n`);
    return;
  }
  process.stdout.write(
    `scheme ${tone.mode} · saturation ${tone.satScale}\n` +
    `wrote ${paths.schemePath}\n`,
  );
}

// How the CLI reads its command line: one parse per declared leaf, its usage errors, stdin, and
// whether output is coloured. The front door loads this on every invocation, a teardown's
// included, so it imports only the declared surface and the SGR helpers.
import { parseArgs } from 'node:util';
import { fg, RESET } from '../render/term/sgr.js';
import { commandAt, parseArgsOptions } from '../commands.js';

// What the front door hands a command: its parsed operands and options, and the two output
// globals.
/**
 * @typedef {object} Invocation
 * @property {string[]} positionals
 * @property {import('../commands.js').LeafValues} values
 * @property {string} [color]
 * @property {string} mode 'pretty' or 'json'
 */

/** @param {{stream?: {isTTY?: boolean}, env?: NodeJS.ProcessEnv, color?: string}} [options] */
export function cliColor({ stream = process.stdout, env = process.env, color = 'auto' } = {}) {
  if (color === 'never') return false;
  if (color === 'always') return true;
  return stream.isTTY === true && (env.NO_COLOR === undefined || env.NO_COLOR === '');
}

export function cliSwatch(hex, { color = cliColor() } = {}) {
  return color ? `${fg(hex)}███${RESET}` : hex;
}

export function usageError(message, help) {
  return Object.assign(new Error(message), { help });
}

// minPositionals/maxPositionals for a declared command's args: required ones set the
// floor, a variadic arg lifts the ceiling to unbounded, and an argless command is 0/0
// -- the same defaults parseLeaf already had.
function positionalBounds(cmd) {
  const args = cmd?.args ?? [];
  return {
    minPositionals: args.filter((a) => a.required).length,
    maxPositionals: args.some((a) => a.variadic) ? Infinity : args.length,
  };
}

// Every leaf's options and positional bounds come from the same declared row
// completion and the conformance test read -- one source, not a hand-kept mirror.
export function leafOptionsFor(command) {
  const cmd = commandAt(command.split(' '));
  return { options: parseArgsOptions(cmd), ...positionalBounds(cmd), help: command };
}

/**
 * @param {string[]} args
 * @param {object} [command]
 * @param {import('node:util').ParseArgsOptionsConfig} [command.options]
 * @param {number} [command.minPositionals]
 * @param {number} [command.maxPositionals]
 * @param {string} [command.help]
 */
export function parseLeaf(args, {
  options = {}, minPositionals = 0, maxPositionals = minPositionals, help,
} = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true, tokens: true });
  } catch (error) {
    let message = error.message;
    if (error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') message = message.split('. ')[0];
    if (error.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && message.includes('argument is ambiguous')) {
      const option = message.match(/Option '(--[^']+)'/)?.[1];
      if (option) message = `${option} requires a value`;
    }
    throw usageError(message, help);
  }
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option') continue;
    if (typeof token.value === 'string' && (token.value === '' || token.value.startsWith('-'))) {
      throw usageError(`--${token.name} requires a value`, help);
    }
    if (seen.has(token.name)) throw usageError(`duplicate --${token.name} flag`, help);
    seen.add(token.name);
  }
  if (parsed.positionals.length < minPositionals || parsed.positionals.length > maxPositionals) {
    const found = parsed.positionals[maxPositionals];
    throw usageError(found === undefined ? `missing required argument for ${help}`
      : `unexpected argument ${JSON.stringify(found)}`, help);
  }
  return { positionals: parsed.positionals, values: /** @type {import('../commands.js').LeafValues} */ (parsed.values) };
}

// Bound stdin reads when the sender does not close its pipe.
const STDIN_EOF_TIMEOUT_MS = 5_000;

export function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    const done = () => { clearTimeout(timer); resolve(data); };
    const timer = setTimeout(done, STDIN_EOF_TIMEOUT_MS);
    timer.unref();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

// The declared surface, one entry per command; bin/familiar.js derives FAMILIES and
// ROOT_LEAVES from it, parseLeaf reads each command's options here, and completion
// walks it.
/**
 * @typedef {{name: string, value: string, values?: string[], required: boolean, variadic?: boolean}} CommandArg
 * @typedef {{names: string[], value: string, values?: string[], repeatable?: boolean}} CommandOption
 * @typedef {{path: string[], summary: string, args?: CommandArg[], options?: CommandOption[], protocol?: string, output?: string}} Command
 */

/** @type {Command[]} */
export const COMMANDS = [
  { path: ['identity-feed'], summary: "List agent identities or show one agent's portrait",
    protocol: 'identity feed: stdout is one schema-1 JSON document in any mode',
    options: [{ names: ['--agent'], value: 'string' }, { names: ['--tone'], value: 'enum', values: ['dark', 'light'] }] },
  { path: ['whoami'], summary: "Show this project's familiar identity", args: [{ name: 'path', value: 'path', required: false }] },
  { path: ['projects'], summary: "Show every project's familiar: family, theme and member", args: [{ name: 'dir', value: 'path', required: false, variadic: true }],
    options: [{ names: ['--rows'], value: 'int' }, { names: ['--state'], value: 'string' }] },
  { path: ['theme'], summary: 'Themes: list, add, remove, validate, show, preview, sheet' },
  { path: ['theme', 'list'], summary: 'List installed themes' },
  { path: ['theme', 'add'], summary: 'Install a theme from an HTTPS URL or local directory', args: [{ name: 'source', value: 'string', required: true }],
    options: [{ names: ['--replace'], value: 'none' }] },
  { path: ['theme', 'remove'], summary: 'Remove an installed theme and its receipt', args: [{ name: 'id', value: 'string', required: true }] },
  { path: ['theme', 'validate'], summary: 'Prove a theme directory conforms', args: [{ name: 'dir', value: 'path', required: true }] },
  { path: ['theme', 'show'], summary: "Show a theme's members", args: [{ name: 'id', value: 'string', required: false }], options: [{ names: ['--rows'], value: 'int' }] },
  { path: ['theme', 'preview'], summary: 'Preview one member and its states', args: [{ name: 'member', value: 'string', required: true }],
    options: [{ names: ['--theme'], value: 'string' }, { names: ['--state'], value: 'string' }] },
  { path: ['theme', 'sheet'], summary: 'Show every member across every state',
    options: [{ names: ['--rows'], value: 'int' }, { names: ['--theme'], value: 'string' }, { names: ['--member'], value: 'string' }, { names: ['--out'], value: 'path' }] },
  { path: ['scheme'], summary: 'The terminal colour scheme' },
  { path: ['scheme', 'set'], summary: 'Set the terminal colour scheme', args: [{ name: 'scheme', value: 'enum', values: ['dark', 'light'], required: true }], options: [{ names: ['--sat'], value: 'string' }] },
  { path: ['install'], summary: 'Install the active theme into a harness' },
  { path: ['install', 'pets'], summary: 'Install every configured theme as Codex pets', options: [{ names: ['--out'], value: 'path' }, { names: ['--sync-projects'], value: 'none' }] },
  { path: ['install', 'opencode'], summary: 'Install the OpenCode integration', options: [{ names: ['--project-dir'], value: 'path' }, { names: ['--config-dir'], value: 'path' }] },
  { path: ['setup'], summary: "Print a harness's integration settings" },
  { path: ['setup', 'claude-code'], summary: 'Print Claude Code integration settings', protocol: 'harness settings document: stdout is the JSON settings file in any mode' },
  { path: ['setup', 'relay'], summary: "Print familiar's relay observer entries", protocol: 'relay subscribers fragment: stdout is the JSON subscribers list in any mode' },
  { path: ['observe'], summary: "Project relay's registry into presentation state", protocol: 'relay observer: reads one observer envelope on stdin' },
  { path: ['statusline'], summary: 'Render the Claude Code status line', protocol: 'Claude Code status line: stdout is the rendered line', options: [{ names: ['--with'], value: 'string' }] },
  { path: ['reap'], summary: "Prune relay's registry and reconcile presentation" },
  { path: ['attention'], summary: 'Desktop attention: status, dismiss, popup' },
  { path: ['attention', 'status'], summary: 'Print the desktop attention view', protocol: 'attention view: stdout is one schema-1 attention view JSON document in any mode' },
  { path: ['attention', 'dismiss'], summary: 'Dismiss attention episodes and diagnostics by ID', protocol: 'attention dismissal: stdout is one JSON result naming dismissed and missing IDs in any mode',
    args: [{ name: 'id', value: 'string', required: true, variadic: true }] },
  { path: ['attention', 'popup'], summary: 'Serve one familiar popup control request', protocol: 'popup control: reads one JSON request on stdin and writes one JSON reply on stdout' },
  { path: ['niri'], summary: 'Niri desktop actions' },
  { path: ['niri', 'focus'], summary: 'Focus a Niri workspace by its stable ID', output: 'none', args: [{ name: 'id', value: 'string', required: true }] },
];

export const FAMILIES = new Map(COMMANDS.filter((c) => c.path.length === 1 && COMMANDS.some((d) => d.path.length === 2 && d.path[0] === c.path[0]))
  .map((c) => [c.path[0], new Set(COMMANDS.filter((d) => d.path.length === 2 && d.path[0] === c.path[0]).map((d) => d.path[1]))]));
export const ROOT_LEAVES = new Set(COMMANDS.filter((c) => c.path.length === 1 && !FAMILIES.has(c.path[0])).map((c) => c.path[0]));
export const COLORS = ['auto', 'always', 'never'];

export function commandAt(path) {
  return COMMANDS.find((c) => c.path.length === path.length && c.path.every((p, i) => p === path[i])) ?? null;
}

/**
 * Every option a command above declares, by name. A command's own row says which apply to it,
 * and parseLeaf refuses the rest before a handler reads them.
 *
 * @typedef {object} LeafValues
 * @property {string} [agent]
 * @property {string} [tone]
 * @property {string} [rows]
 * @property {string} [state]
 * @property {boolean} [replace]
 * @property {string} [theme]
 * @property {string} [member]
 * @property {string} [out]
 * @property {string} [sat]
 * @property {boolean} [sync-projects]
 * @property {string} [project-dir]
 * @property {string} [config-dir]
 * @property {string} [with]
 */

export function parseArgsOptions(cmd) {
  return Object.fromEntries((cmd.options ?? []).map((o) => [o.names[0].slice(2), { type: o.value === 'none' ? 'boolean' : 'string', multiple: o.repeatable ?? false }]));
}

/** Strip --json/--pretty/--color from anywhere; returns { argv, mode, color } or throws a usage error. */
export function stripGlobals(argv, env, usageError) {
  let mode = null, color = null;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json' || a === '--pretty') { const m = a.slice(2); if (mode && mode !== m) throw usageError('--json and --pretty are mutually exclusive', 'root'); mode = m; }
    else if (a === '--color' || a.startsWith('--color=')) {
      color = a === '--color' ? argv[++i] : a.slice('--color='.length);
      if (!COLORS.includes(color)) throw usageError(`--color must be one of ${COLORS.join(', ')}, got ${JSON.stringify(color ?? '')}`, 'root');
    }
    else rest.push(a);
  }
  mode ??= env.FAMILIAR_FORMAT ?? 'pretty';
  if (!['json', 'pretty'].includes(mode)) throw usageError(`FAMILIAR_FORMAT must be json or pretty, got ${JSON.stringify(mode)}`, 'root');
  const explicitColor = color;
  color ??= env.FAMILIAR_COLOR ?? 'never';
  if (!COLORS.includes(color)) throw usageError(`FAMILIAR_COLOR must be one of ${COLORS.join(', ')}`, 'root');
  if (explicitColor === null && env.NO_COLOR) color = 'never';
  return { argv: rest, mode, color };
}

const GLOBAL_FLAGS = new Set(['--json', '--pretty', '-h', '--help', '-V', '--version']);
export function candidates(words, index) {
  const before = [], word = words[index] ?? '';
  for (let i = 1; i < index; i++) { if (GLOBAL_FLAGS.has(words[i])) continue; if (words[i] === '--color') { i++; continue; } if (words[i].startsWith('--color=')) continue; before.push(words[i]); }
  let cmd = null;
  for (let n = Math.min(2, before.length); n > 0; n--) { cmd = commandAt(before.slice(0, n)); if (cmd) break; }
  const depth = cmd ? cmd.path.length : 0;
  const matching = (pairs) => pairs.filter(([v]) => v.startsWith(word));
  if (word.startsWith('-')) return matching((cmd?.options ?? []).flatMap((o) => o.names.map((n) => [n, ''])));
  const children = COMMANDS.filter((c) => c.path.length === depth + 1 && (cmd ? cmd.path : []).every((p, i) => c.path[i] === p));
  if (children.length) return matching([...children.map((c) => [c.path.at(-1), c.summary]), ...(depth === 0 ? [['help', "Print a command's help"]] : [])]);
  const names = new Set((cmd?.options ?? []).flatMap((o) => o.names));
  const valued = new Set((cmd?.options ?? []).filter((o) => o.value !== 'none').flatMap((o) => o.names));
  const option = cmd?.options?.find(o => o.names.includes(before.at(-1)));
  if (option && option.value !== 'none') return matching((option.values ?? []).map(v => [v, '']));
  let filled = 0;
  for (let i = 0; i < before.length; i++) {
    if (names.has(before[i])) { if (valued.has(before[i])) i++; continue; }
    filled++;
  }
  const positional = (cmd?.args ?? [])[filled - depth];
  return matching(positional?.values ? positional.values.map((v) => [v, '']) : []);
}

export function completionScript(shell) {
  if (shell === 'zsh') return `#compdef familiar\n_familiar() {\n  local -a c\n  c=("\${(@f)$(FAMILIAR_COMPLETE=zsh FAMILIAR_COMPLETE_INDEX=$((CURRENT-1)) familiar -- "\${words[@]}" 2>/dev/null)}")\n  c=("\${c[@]//$'\\t'/:}")\n  [[ -n $c ]] && _describe 'familiar' c\n}\ncompdef _familiar familiar\n`;
  return `_familiar() {\n  local IFS=$'\\n'\n  COMPREPLY=($(FAMILIAR_COMPLETE=bash FAMILIAR_COMPLETE_INDEX=$COMP_CWORD familiar -- "\${COMP_WORDS[@]}" 2>/dev/null | cut -f1))\n}\ncomplete -F _familiar familiar\n`;
}

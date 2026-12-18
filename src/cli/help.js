// The text `--help` prints, one entry per command and family. Loaded only to print help.
import { BOLD, fg, RESET } from '../render/term/sgr.js';

const HELP = {
  root: `familiar — your coding agent gets a face

Usage:
  familiar <command> [options]

Explore
  identity-feed                  List agent identities or show one agent's portrait
  whoami [PATH]                Show this project's familiar identity
  projects [DIR...]            Show every project's familiar: family, theme and member
  theme list                   List installed themes
  theme add SOURCE             Install a theme from an HTTPS URL or local directory
  theme remove ID              Remove an installed theme and its receipt
  theme validate DIR           Prove a theme directory conforms
  theme show [ID]              Show a theme's members
  theme preview MEMBER         Preview one member and its states
  theme sheet                  Show every member across every state

Set up
  scheme set dark|light        Set the terminal colour scheme
  install pets                 Install every configured theme as Codex pets
  setup claude-code            Print Claude Code integration settings
  setup relay                  Print familiar's relay observer entries

Runtime
  observe                      Project relay's registry into presentation state
  statusline                   Render the Claude Code status line
  reap                         Prune relay's registry and reconcile presentation

Desktop
  niri focus ID                Focus a Niri workspace by its stable ID
  attention status             Print the desktop attention view
  attention dismiss ID...      Dismiss attention episodes and diagnostics by ID
  attention popup              Serve one familiar popup control request

Examples:
  familiar whoami
  familiar theme preview ginger --state working
  familiar scheme set dark

Run \`familiar <command> --help\` for details.
`,
  'identity-feed': `Read the current identity, displayed state and motion cue for registered agents.

Usage:
  familiar identity-feed [--agent ID] [--tone dark|light]

Options:
  --agent ID         Exact Relay agent ID. Include its current portrait when available.
  --tone dark|light  Choose the colours and fallback sprite. Defaults to the host mode.

Examples:
  familiar identity-feed --tone light
  familiar identity-feed --agent codex:example --tone light

Output is one schema-1 JSON document in either output mode.
`,
  whoami: `Show a project's familiar identity.

In a Git repository the codex line shows the Codex pet its .codex/config.toml selects,
or why that differs from the repository's familiar. It reads and never writes.

Usage:
  familiar whoami [PATH]

Arguments:
  PATH            Project path; defaults to the current directory

Examples:
  familiar whoami
  familiar whoami /path/to/project
`,
  projects: `Show every project's familiar, in a grid.

Usage:
  familiar projects [DIR...] [--rows N] [--state STATE]

Arguments:
  DIR             Project directories; default to the paths pinned in identities.yaml.
                  Files are skipped, so a glob over a directory of checkouts works

Options:
  --rows N        Draw each sprite N rows tall instead of the theme's height
  --state STATE   Draw that pose instead of idle

Each cell draws the project's familiar over its name, member, slot, and whether a
project colour, a pin or the project's hash chose the slot. Columns fill the terminal
width; a pipe gets one, and a terminal without kitty graphics gets the captions alone.

Examples:
  familiar projects
  familiar projects ~/src/*
  familiar projects --rows 3 ~/src/*
  familiar projects --state working
`,
  theme: `Browse and inspect themes.

Usage:
  familiar theme <command>

Commands:
  list                   List installed themes
  add SOURCE             Install a theme
  remove ID              Remove an installed theme and its receipt
  validate DIR           Prove a theme directory conforms
  show [ID]              Show a theme's members
  preview MEMBER         Preview one member and its states
  sheet                  Show every member across every state

Examples:
  familiar theme list
  familiar theme show cats
`,
  'theme add': `Install a theme from an HTTPS URL or local directory.

Usage
  familiar theme add [--replace] SOURCE

Arguments
  SOURCE          An https:// git URL, or a local theme directory

Options
  --replace       Replace an installed theme of the same id

Only the pack (theme.yaml, licence files, member sprites) is staged,
validated and promoted atomically; an install receipt records the source. Private repos: clone with git, then
add the clone's directory. --replace moves the installed pack and receipt aside, and
puts them back if the new one cannot be installed.

Examples
  familiar theme add ./familiar-cats
  familiar theme add --replace ./familiar-cats
  familiar theme add ./my-theme`,
  'theme remove': `Remove an installed theme and its receipt.

Usage:
  familiar theme remove ID

Arguments:
  ID              Theme id, as theme list shows it

Removes the user-installed pack and its install receipt. A shipped theme is not
removable; removing a user theme that shadows a shipped one brings the shipped one back.

Examples:
  familiar theme remove cats
`,
  'theme validate': `Prove a theme directory conforms.

Usage:
  familiar theme validate DIR

Arguments:
  DIR             Theme directory

Examples:
  familiar theme validate themes/cats
`,
  'theme list': `List shipped and user-installed themes.

Usage:
  familiar theme list

Examples:
  familiar theme list
  NO_COLOR=1 familiar theme list
`,
  'theme show': `Show a theme's members.

Usage:
  familiar theme show [ID] [--rows N]

Arguments:
  ID              Theme id; defaults to the active theme

Options:
  --rows N        Terminal row height

Examples:
  familiar theme show
  familiar theme show cats --rows 2
`,
  'theme preview': `Preview one member and its states.

Usage:
  familiar theme preview MEMBER [--theme ID] [--state STATE]

Arguments:
  MEMBER          Theme member id

Options:
  --theme ID      Theme id; defaults to the active theme
  --state STATE   Show one state

Examples:
  familiar theme preview ginger
  familiar theme preview ginger --state working
`,
  'theme sheet': `Show every member across every state.

Usage:
  familiar theme sheet [--theme ID] [--member ID] [--rows N] [--out FILE]

Options:
  --theme ID      Theme id; defaults to the active theme
  --member ID     Show one member
  --rows N        Terminal row height
  --out FILE      Write a PNG instead of terminal art

Examples:
  familiar theme sheet --rows 2
  familiar theme sheet --member ginger --out ginger.png
`,
  scheme: `Set Familiar's terminal colour scheme.

Usage:
  familiar scheme set dark|light [--sat N]

Commands:
  set dark|light          Set mode and saturation

Examples:
  familiar scheme set dark
  familiar scheme set light --sat 0.8
`,
  'scheme set': `Set Familiar's terminal colour scheme.

Usage:
  familiar scheme set dark|light [--sat N]

Arguments:
  dark|light      Terminal colour mode

Options:
  --sat N         Positive saturation scale

Examples:
  familiar scheme set dark
  familiar scheme set light --sat 0.8
`,
  install: `Install Familiar integrations.

Usage:
  familiar install <command>

Commands:
  pets            Install every configured theme as Codex pets

Examples:
  familiar install pets
`,
  'install pets': `Compile the active theme into Codex native pets.

Usage:
  familiar install pets [--out DIR] [--sync-projects]

Options:
  --out DIR          Write pets to DIR
  --sync-projects    Select a pet in this project and each identities.yaml path entry

Motion policies:
  full             Duration-sample canonical animation clips where available
  reduced          Install static state roots in every occupied cell
  off              refuses installation and writes no pet files

Without --sync-projects, this command does not change the user-owned [tui] pet setting;
it installs the pet files and prints how to select one.

--sync-projects writes <project>/.codex/config.toml for the current repository and for
each identities.yaml path entry, and adds that file to the repository's local exclusions.
It never rewrites a tracked config, an unmanaged one, or the user-wide config.

Examples:
  familiar install pets
  familiar install pets --sync-projects
  familiar install pets --out ./pets
`,
  setup: `Print agent integration settings.

Usage:
  familiar setup <agent>

Commands:
  claude-code     Print Claude Code integration settings
  relay           Print familiar's relay observer entries

Examples:
  familiar setup claude-code
  familiar setup relay
`,
  'setup claude-code': `Print Claude Code integration settings.

Usage:
  familiar setup claude-code

Prints JSON for you to merge into Claude Code settings; it never reads or writes those settings.

Examples:
  familiar setup claude-code
`,
  'setup relay': `Print familiar's relay observer entries.

Usage:
  familiar setup relay

Prints JSON for you to merge into relay's subscribers.json; it writes nothing.

Examples:
  familiar setup relay
`,
  observe: `Project relay's registry into presentation state.

Usage:
  familiar observe

Reads one relay observer envelope on stdin. Faults exit 1; success, staleness or a refused
event (an invalid FAMILIAR_ROLE) exits 0, a refusal after printing one error line.
`,
  statusline: `Render the Claude Code status line.

Also reads agy's status-line input (product: antigravity) and the pi extension's (product: pi).

Usage:
  familiar statusline [--with CMD]

Options:
  --with CMD      Wrap another status-line command

Examples:
  familiar statusline
  familiar statusline --with "printf ready"
`,
  niri: `Niri desktop actions.

Usage:
  familiar niri <command>

Commands:
  focus ID        Focus a Niri workspace by its stable ID

Run \`familiar niri <command> --help\` for details.
`,
  'niri focus': `Focus a Niri workspace by its stable ID.

Usage:
  familiar niri focus ID

Arguments:
  ID              The workspace's stable Niri ID (a decimal integer), not its index

Speaks to the compositor at NIRI_SOCKET. An already focused workspace is left as it is.
Prints nothing on success; Niri's acknowledgement does not confirm the focus moved.

Examples:
  familiar niri focus 21
`,
  attention: `Desktop attention: which agents need you, shared by the popup, the bar and toasts.

Usage:
  familiar attention <command>

Commands:
  status          Print the desktop attention view
  dismiss ID...   Dismiss attention episodes and diagnostics by ID
  popup           Serve one familiar popup control request

Run \`familiar attention <command> --help\` for details.
`,
  'attention status': `Print the desktop attention view.

Usage:
  familiar attention status

Prints one JSON document in any output mode: the saved attention state plus the
coordinator's health, read live. It changes nothing.

Examples:
  familiar attention status
`,
  'attention dismiss': `Dismiss attention episodes and diagnostics by ID.

Usage:
  familiar attention dismiss ID...

Arguments:
  ID              An episode or diagnostic ID from \`attention status\`

Hides those alerts and cancels their queued popups and toasts. It never answers a
request, grants an approval or stops an agent. Prints {"dismissedIds", "missingIds"}.

Examples:
  familiar attention dismiss e12 e14
`,
  'attention popup': `Serve one familiar popup control request.

Usage:
  familiar attention popup

Reads one JSON request (at most 65536 bytes) on stdin and writes one JSON reply:
  {"op":"initialise","consumerId":ID,"ids":[...]}   history at attachment
  {"op":"claim","consumerId":ID}                    reserve the next moment to play
  {"op":"finish","consumerId":ID,"token":T,"outcome":O}
O is delivered, failed, suppressed or interrupted. A bad request exits 1.
`,
  reap: `Prune relay's registry and reconcile presentation.

Usage:
  familiar reap

Examples:
  familiar reap
  familiar reap && familiar statusline
`,
};

const HELP_ACCENT = '#5f87af';
const HELP_HEADINGS = new Set([
  'Usage:', 'Explore', 'Set up', 'Runtime', 'Desktop', 'Commands:', 'Arguments:', 'Options:', 'Examples:',
]);

export function renderHelp(key, { color = false } = {}) {
  const text = HELP[key];
  if (text === undefined) throw new Error(`no help for resolved command ${JSON.stringify(key)}`);
  if (!color) return text;
  return text.split('\n').map((line) => HELP_HEADINGS.has(line)
    ? `${BOLD}${fg(HELP_ACCENT)}${line}${RESET}` : line).join('\n');
}

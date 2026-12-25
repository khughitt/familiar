# Install

Type: guide; document types 1.

Requires Node.js 22+. Git-backed project identity requires Git 2.31+.
Art installs separately. See
[configuration](configuration.md), [surface support](surfaces.md) and the
[desktop operations guide](runbooks/desktop-attention.md).

## Fresh installation

```sh
git clone https://github.com/khughitt/familiar.git
cd familiar
npm install
npm link
familiar scheme set dark
familiar theme add https://github.com/khughitt/familiar-cats
familiar theme list
familiar whoami
```

`npm link` puts `familiar` on your PATH. If it stops with a permission error, your npm
directory belongs to root: [choose one you own](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally),
or run `./bin/familiar` from the checkout instead.

The README lists [the available themes](../README.md#themes). `cats` is the default id, so
that theme needs no configuration. `theme add` installs any other theme without selecting
it: set `theme: <installed-id>` in `~/.config/familiar/config.yaml`, preserving any other
settings, then run `familiar whoami`. The id comes from the pack's `theme.yaml` and `theme list`.
See [theme selection](configuration.md) for family overrides. A fresh clone
has no art and the default theme name alone cannot make a pet.

Use stable explicit executables throughout harness setup:

```sh
FAMILIAR_BIN="$PWD/bin/familiar"
RELAY_BIN="$PWD/node_modules/.bin/relay"
```

`npm install` installs the relay release `package.json` pins too. The second path is its
CLI. Keep this checkout and its dependencies available to installed commands.
Keep `familiar` installed in a directory on your PATH, for example with the npm link
above. Relay finds subscriber commands only in the directories the subscriber file's
`searchPath` lists, not on the harnesses' PATH, and listing a directory trusts every
command in it.

`theme add` accepts a public HTTPS repository or a local directory. It copies only
`theme.yaml`, licence files and the members' and world's image directories, validates
that copy and atomically installs it under `~/.config/familiar/themes/<id>`. Checkout docs,
workspaces and build output are excluded. A second add refuses unless replacing.

Each install writes a receipt under `~/.config/familiar/theme-receipts/<id>.json`
recording its source: the URL and commit for HTTPS, the directory path for a local
source. A local directory under the home directory is recorded as `~/<rest>`, so a
receipt in a versioned config directory names no one machine's home. An absolute or
`~/` argument is recorded as given rather than where a link under it points; a relative
one resolves against the physical working directory, past any link. A directory outside home is recorded absolute.
`theme add` accepts a `~/` path itself, so the recorded form works quoted or not.

## Themes

```sh
familiar theme add --replace <theme-url-or-directory>   # install a new copy over an installed theme
familiar theme remove <id>                              # remove an installed theme and its receipt
```

`theme remove` deletes the pack under `~/.config/familiar/themes/<id>` and its install
receipt under `~/.config/familiar/theme-receipts/<id>.json`, whichever exist. It
refuses a pack directory that is a symlink, and a shipped theme, which is not
removable. Removing a user theme that shadows a shipped one brings the shipped one
back. A theme that config still names faults wherever it is drawn until config names
another or it is installed again.

When a configured theme is missing from both the user and shipped theme directories,
the error names the theme and its recovery. If an install receipt remains, it names
the recorded local path or HTTPS URL and commit. Remove that receipt, then run
`familiar theme add SOURCE` with the recorded source. This installs the source's
current contents; it does not restore the recorded commit. An invalid receipt is
reported explicitly. With no receipt, choose a source for `familiar theme add SOURCE`;
`familiar theme list` shows the themes that are installed.

`theme add --replace` validates the new copy first, then moves the installed pack
and receipt into a backup directory,
`~/.config/familiar/themes/.replace-backup/<id>-<instant>/`, as `<backup>/pack/` and
`<backup>/receipt.json`. It installs the new pack, writes its receipt, and only then deletes
the backup and, when no other backup remains, the `.replace-backup` directory itself. If the install fails after the old theme was moved aside, the new copy
is removed and the old pack and receipt are moved back; the error names the cause.
`theme add` and `theme remove` share one lock, so neither runs while another is
under way.

After the pack and receipt land, `theme add` lists any Codex homes with compiled
pets for that theme. This covers replacements and a plain add after removal.
The command checks `~/.codex`, `~/.codex-work` and the invoking `CODEX_HOME`
when set. A home that cannot be inspected produces a warning on stderr while
the command checks the other homes.
Claude Code needs no rebuild: every Claude Code profile that shares the Familiar
config reads the installed theme pack directly.

## Theme recovery

If moving the old theme back fails too, the backup stays where it is and nothing
deletes it: not a later `theme add`, whose staging sweep never reaches it, nor
`theme remove`. `theme list` names it as `replacement backup of '<id>' at <path> —
restore or remove it`. The error names it too, together with the moves still to make:

```text
theme add: replacing '<id>' failed (<cause>) and restoring it failed (<error>) — the
previous theme is kept at <path>: move its pack to <themes>/<id> and its receipt.json
to <theme-receipts>/<id>.json, or remove it
```

It names only the entries still in the backup. If the old pack already went back and
only its receipt did not, it names only `<backup>/receipt.json`, and `themes/<id>` then holds
the old pack: leave that directory alone. Make exactly the moves it names. The
commands below make the same moves, each only when the backup still holds that entry:

```sh
B=~/.config/familiar/themes/.replace-backup/<id>-<instant>   # the path theme list names
ls -A "$B"                                                   # pack, receipt.json, or both
if [ -e "$B/pack" ]; then
  # The old pack is still in the backup, so anything at themes/<id> is what is left of
  # the new copy (usually nothing: a failed replace removes it first). Remove that
  # leftover, then move the old pack back.
  rm -rf ~/.config/familiar/themes/<id>
  mv "$B/pack" ~/.config/familiar/themes/<id>
fi
if [ -e "$B/receipt.json" ]; then
  mv "$B/receipt.json" ~/.config/familiar/theme-receipts/<id>.json
fi
rmdir "$B"
# The root too, once no backup is left in it; only its ENOTEMPTY is silenced.
rmdir ~/.config/familiar/themes/.replace-backup 2>/dev/null || true
familiar theme list                                          # the theme is back, the notice gone
```

To keep neither, delete the backup (`rm -r "$B"`) and install the theme you want.

Two other errors leave a backup directory that is not a rollback:

- `theme add: <cause> — theme '<id>' is restored as it was, but its backup directory
  <path> could not be removed (<error>); remove it`. The old theme is back in place,
  and the backup no longer holds any of it: `rm -r "$B"`.
- `theme '<id>' installed; could not remove the replacement backup at <path>: <error>`.
  The replacement worked, and the backup holds the theme it replaced. Delete it
  (`rm -r "$B"`) unless you want that theme back. To go back, `theme add --replace`
  its source rather than following the steps above: those steps would leave the new
  receipt in place when the old theme had none.

The command still prints its installed result and Codex rebuild list when cleanup
fails after the pack and receipt land. It reports the cleanup error on stderr and
exits nonzero. In JSON mode, the stdout result includes `codexHomesToRefresh`,
an array of home paths that can be empty.

After an abrupt interruption, keep copies of the active pack, receipt, and any
backup entries before moving them. The commands above apply when the rollback
error identifies which moves are still needed. A receipt-only backup after an
interruption may be an old orphan receipt while the active directory holds the
new pack. Restore a receipt only after establishing that it describes the pack
being restored. If the pair is uncertain, set the preserved copies aside and
reinstall from a known source so the new receipt describes the installed pack.

With `FAMILIAR_CONFIG_DIR` set, every `~/.config/familiar` above is that directory.

## Relay and harness setup

Relay owns lifecycle hooks, process admission and the agent registry; Familiar
observes events and owns presentation state. Stop the affected harness before
editing its configuration. Choose a new durable private backup directory:

```sh
INSTALL_BACKUP=/absolute/path/to/private-install-backup
mkdir -m 700 "$INSTALL_BACKUP"
SUBSCRIBERS="${XDG_CONFIG_HOME:-$HOME/.config}/relay/subscribers-v3.json"
```

Before every edit, retain exact bytes, permissions and whether the target existed;
retain its postimage too. An absent preimage is restored by removing only the
created file. Stop on drift rather than overwrite subsequent changes. Include
subscribers and any launcher/service changes. Keep artifacts for the rollback window.

Use the relay CLI installed above and follow the hook installation and rollback guide of
that same release (`docs/runbooks/hook-install-rollback.md` at its tag in
https://github.com/khughitt/relay), including the platform evidence gates. Generate Familiar's observer document:

```sh
"$FAMILIAR_BIN" setup relay
```

Review stdout and save the schema-3 document at `$SUBSCRIBERS`. Every relay that reads
it must be 0.7.0 or later: an older relay refuses the file, which fails every guarded
event for every harness. Its `searchPath` is a proposal: the first directory on your
PATH that `familiar` is installed in (or this checkout's `bin/` when there is none), the
directory of the node that ran the command, and the system directories. Relay runs
whatever those directories hold, from every working directory, so list only directories
you trust and keep them in that order.

Check two entries before saving. Familiar's observer runs `tasks`, `git` and `tmux` by
name, and relay gives it no other PATH than this list: add the directory of each that is
missing (`command -v tasks git tmux`). Without `tasks`, registered projects silently
lose their colour and family theme. A version manager's node directory, such as one
under `~/.nvm/versions`, disappears with that version: replace it with a stable
directory that holds node, or rerun setup after changing node.

The document includes an agy observer. agy's hooks give relay a 30-second default;
installing agy's PreToolUse hook with `--outer-ms 10222` or less, or adding a
before-tool guard with a `timeoutMs` over 7750 beside Familiar's observer, overruns the
subscriber budget and refuses every agy tool call. It also includes a pi observer, whose
584 ms is all that pi's 5-second hook leaves: a longer timeout refuses every pi event, and
a second observer refuses each pi event it also takes, including one that names no
harnesses. Merge any other subscribers after
migrating their entries to schema 3, and add the directories of their commands,
interpreters and helpers to the list. Keep the parent directory privately owned with
mode 0700 and the file mode 0600. Each Claude and Codex installer invocation names that
file explicitly. Retain the prior relay and its subscriber file for rollback. Familiar
accepts both envelope versions.
The generated snapshot observers include Claude Stop background facts and
Codex worker events.

For standalone reconciliation with a Relay release that accepts `reap --subscribers`,
use the absolute paths selected above and keep the same Relay state directory.

```sh
"$RELAY_BIN" reap --subscribers "$SUBSCRIBERS"
```

Check stderr for observer failures even on exit 0 and verify Familiar's projection.
Keep the matching file and command together. Older releases including v0.14.0
read `relay/subscribers.json` under their config home and reject the flag.
Keep their previous `XDG_CONFIG_HOME` selection until upgrading. The scheduled
`familiar reap` jobs below use the registry directly and need no subscriber file.

Relay's installer plans by default. Inspect the JSON plan, then repeat the same
arguments with `--apply --artifact <file>` to write the configuration and save a
rollback artifact. Keep that artifact; `"$RELAY_BIN" rollback --artifact <file>` restores
the recorded preimages only while each target still matches its saved before or
after bytes. Later edits to the same file must be reversed first. Relay's artifact
covers only relay's changes, not Familiar's installer, status line, subscribers,
launchers, or services. Follow the coordinated rollback below. The apply command
recomputes the plan from the current configuration, so inspect a fresh plan if anything changed after review. For
hook commands, relay records the Node executable used by its installer; use its
`--node /absolute/stable/node` option when that executable would otherwise live
under a version manager. The installer also needs `--qualification FILE` and
`--session-mode MODE` for each selected Claude or Codex dispatch route. Set
`QUALIFICATION_FILE` and `SESSION_MODE` to those values before each procedure.
Existing guard subscribers may also require `--evidence`.

## Claude Code

Familiar's Claude Code settings fragment carries only its status line:

```sh
"$FAMILIAR_BIN" setup claude-code
```

Create the parent and an empty JSON object if the target is absent; never replace
an existing file with an empty one. Record that absence for rollback.
Save the baseline before merging stdout into `~/.claude/settings.json`; save
that merged result before relay's edit. Then plan and apply relay's hooks,
using the current lifecycle adapter:

```sh
cp -p "$HOME/.claude/settings.json" "$INSTALL_BACKUP/claude.before-familiar"
# Merge the reviewed statusLine fragment now, then:
cp -p "$HOME/.claude/settings.json" "$INSTALL_BACKUP/claude.after-familiar"
"$RELAY_BIN" install --harness claude-code --subscribers "$SUBSCRIBERS" \
  --qualification "$QUALIFICATION_FILE" --session-mode "$SESSION_MODE" \
  --target "$HOME/.claude/settings.json" --json
# After reviewing the plan:
"$RELAY_BIN" install --harness claude-code --subscribers "$SUBSCRIBERS" \
  --qualification "$QUALIFICATION_FILE" --session-mode "$SESSION_MODE" \
  --target "$HOME/.claude/settings.json" \
  --apply --artifact "$INSTALL_BACKUP/claude-code-install.json"
```

## Codex

Plan and apply relay's Codex hooks instead of generating Familiar hooks:

```sh
"$RELAY_BIN" install --harness codex --subscribers "$SUBSCRIBERS" \
  --qualification "$QUALIFICATION_FILE" --session-mode "$SESSION_MODE" \
  --target "$HOME/.codex/hooks.json" --json
# After reviewing the plan:
"$RELAY_BIN" install --harness codex --subscribers "$SUBSCRIBERS" \
  --qualification "$QUALIFICATION_FILE" --session-mode "$SESSION_MODE" \
  --target "$HOME/.codex/hooks.json" \
  --apply --artifact "$INSTALL_BACKUP/codex-install.json"
```

Relay's installer gives Codex SessionEnd 3 seconds. That fits relay's registry
publication and none of Familiar's observers. Familiar reconciles the ended session on the next
observation or scheduled `familiar reap`.

The hook targets must already contain valid configuration. For a fresh target,
create its parent directory and an empty JSON object before planning. Codex asks
for a one-time trust confirmation before it runs hooks. Codex draws its own pet,
so it has no status line entry — see Codex pets below for the art.

When hooks run under Codex's shared app-server daemon (observed with Codex
0.160.1), launch the TUI with `codex --no-daemon`. The daemon has no owning
session terminal in its ancestor chain, so Familiar's observer cannot attribute
terminal presentation or converge the project's pet selection. Disabling daemon
auto-start alone does not detach a TUI from an already-running daemon.

This launch requirement applies to Familiar's presentation and automatic project
selection. Codex's native pet renderer works independently, using the installed
art and `[tui] pet` setting described [below](#codex-pets).

## Codex pets

Install the pets of every configured theme (`theme:` and each `families:` entry)
and select one for the repository you are in, along with every `path:` entry in
`~/.config/familiar/identities.yaml`:

```sh
familiar install pets --sync-projects
```

Run it from inside the project you want a pet in. Codex draws nothing until a
`[tui] pet` setting exists, so on a machine with no `~/.config/familiar/identities.yaml` — which is
what a fresh `familiar theme add` leaves — the current repository is the only
thing to select, and this is what selects it.

Compiling the pets is a prerequisite, not a convenience. After the first
`install pets`, the [relay lifecycle setup](#codex) lets Familiar's
observer maintain a Codex session's project selection from its first turn onward.
It refuses to select a member whose pet has not been compiled for the active
theme, and says so. Re-run `familiar install pets` after switching themes or
adding a family. A configured theme that is not installed, or whose pack does not
load, fails the command by name before any pet is written.

`familiar whoami` shows what Codex will draw in a repository, on its `codex` line
(`codex` in `--json`), without writing anything. The line names the selected pet, or
says why the selection differs from the repository's familiar: the pet is not
compiled, the config is tracked or not Familiar's (the same refusal convergence
gives), there is no selection yet, a managed selection is stale, or the
repository's project config is the user-wide one. Under
`FAMILIAR_ROLE` it still compares the repository's face, the member with no role.

Each pet is named for its theme and member, `familiar-<theme>--<member>`, so two
themes holding a member of the same id each keep their own pet. A project's
selection is the repository's face: the member its family's theme gives it with no
role. A Codex session started with `FAMILIAR_ROLE` set leaves the selection as it is
and says so in one line, so a per-launch role is never written into the repository.

**Single-theme pet ids.** Older builds wrote a managed `<project>/.codex/config.toml`
naming a single-theme id, `custom:familiar-<member>`. Familiar still treats that file as
its own when it holds exactly these three lines, with a `pet` value that has no `--`
after `familiar-`:

```toml
# Managed by Familiar. Run `familiar install pets --sync-projects` to update.
[tui]
pet = "custom:familiar-<member>"
```

Session-start convergence and `install pets --sync-projects` rewrite it to the
per-theme selection, so the next Codex launch shows the member `familiar whoami`
names. A file with anything added or changed is yours: both refuse it with
`refusing unmanaged project config <path>` and leave it as it is.
Pet directories under `~/.codex/pets/` named `familiar-<member>`, with no `--` in
the name, are never selected once their projects converge and can be deleted. Keep every
`familiar-<theme>--<member>` directory: those are the current pets.

Familiar creates managed project `<project>/.codex/config.toml` files and excludes them
from each repository. In a Git worktree the config is written in that worktree
only, with the member its repository's pins choose; the exclusion is one line in
the repository's shared `<git-common-dir>/info/exclude`, so it covers every worktree and is never
duplicated. Pinned paths and the current directory are the only targets: other
worktrees are not discovered. It never overwrites an existing tracked config; review
its printed setting instead. It refuses an existing unmanaged untracked config,
and it leaves the user-wide `~/.codex/config.toml` alone.
To install pets without synchronizing projects, run `familiar install pets`.

After installing new art, run `familiar install pets` with `CODEX_HOME` set to
each home listed by `theme add`. The command rebuilds pets for configured themes.
The rebuild notice appears at install time. Codex can keep drawing the old
compiled art until the rebuild because the existing stamp checks the pet's
completeness and identity. If a replacement removed a member, its compiled
directory is obsolete and the rebuild leaves that directory in place.

Choose a user-wide default in `~/.codex/config.toml`:

```toml
[tui]
pet = "custom:familiar-cats--ginger"
```

For a project-specific pet, use `familiar whoami <project>` to find the assigned
member (`familiar projects <dir>...` draws several at once, each sprite over its
name, and says whether the project colour, a pin or the project's hash chose
each slot), then set `pet = "custom:familiar-<theme>--<member>"` in that trusted project's `<project>/.codex/config.toml`.
Restart an existing Codex session after syncing.

## pi

pi loads each directory under `~/.pi/agent/extensions/` with an `index.ts`. Link
Familiar's extension there, replacing `<checkout>` with the absolute path of your
Familiar checkout:

```sh
ln -s <checkout>/integrations/pi ~/.pi/agent/extensions/familiar
```

The extension runs `familiar` from `PATH`, or the launcher `FAMILIAR_BIN` names.
To try a checkout without installing it, run
`FAMILIAR_BIN=<checkout>/bin/familiar pi --extension <checkout>/integrations/pi`.
Restart pi (or `/reload`) after linking; remove the link to restore pi's own
footer.

That link gives the HUD alone. The pet also needs relay's own pi extension, reading the
subscribers file that holds the `familiar-pi` observer from `familiar setup relay`. Use
relay 0.15.0 or later for it: its `relay/pi` export is a `bind(pi, { bin, subscribersPath })`
that a small extension of yours calls with `$RELAY_BIN` and `$SUBSCRIBERS` as absolute
paths. The extension in 0.14.0, the release installed above, and earlier takes no path and
reads only `relay/subscribers.json`, so a document saved as `subscribers-v3.json` gives no
pet and no error. Before linking it, move every relay hook on the host to 0.7.0 or later
and restart `familiar-niri watch`.
See [pi](surfaces.md#pi) for what it shows.

## Rollback

These commands apply only to the sequence recorded above.

Stop the affected harnesses and Familiar jobs first. Reverse completed operations
in reverse order, using only artifacts and snapshots from this installation. If an
install stopped partway, inspect its artifact and actual files first; do not run
steps for edits that never happened. Preserve any subsequent user edits separately
and reconcile them before restoring snapshots.

For Codex, `"$RELAY_BIN" rollback --artifact "$INSTALL_BACKUP/codex-install.json"`
restores the old hook commands. For Claude, the status line was changed **before**
relay, so reverse relay first, then the status line:

```sh
(
  set -e
  "$RELAY_BIN" rollback --artifact "$INSTALL_BACKUP/claude-code-install.json"
  cmp "$HOME/.claude/settings.json" "$INSTALL_BACKUP/claude.after-familiar"
  cp -p "$INSTALL_BACKUP/claude.before-familiar" "$HOME/.claude/settings.json"
)
```

If the status line was edited after relay instead, restore the exact post-relay
settings bytes first, then roll relay back. See Upgrade for compatible old-checkout
restoration when undoing an upgrade.

For an originally absent Claude target, remove only the file you created after
verifying its saved postimage, instead of copying a nonexistent preimage. Finally
restore subscribers and launcher/service changes from their own preimages. Inspect
restored executables and plugin imports before restarting and smoke-testing harnesses.
Relay's artifact covers relay edits only; it does not cover Familiar, subscribers,
status lines or services. Never bypass its drift refusal.

## Upgrade

When upgrading to explicit subscriber files, save a new private schema-3 document,
update any flagless hook or reaper commands and retain the old executable, settings
and subscriber file together for rollback. Never overwrite the previous deployment.
Restore its command and file selection with its release if you roll back.

Familiar no longer ships an OpenCode renderer. If `familiar install opencode` ran on a
host, first remove the plugin entry ending in `integrations/opencode/sprite-plugin.tsx`
from OpenCode's `tui.json` or `tui.jsonc`: the global one, and any under a project's
`.opencode/` or another directory the installer was pointed at. Omit `familiar-opencode` from new subscriber files.
Relay releases without the v1 adapter reject that selector. Leave historical
registry, session and attention rows intact.
After updating, delete the `familiar-opencode` link `npm link` made, which npm leaves
dangling: `rm "$(npm prefix -g)/bin/familiar-opencode"`.

Retain a working old Familiar checkout and dependencies, old plugin imports, theme
pack, receipt and exact configuration preimages before changing code. Resolve every
old hook/launcher to that retained checkout during the rollback window. An old hook
pointing at the new CLI is not a rollback: the current CLI has no old hook verb.
Use a separate new checkout; keep existing state. Apply the current relay/harness
steps, adding `--retire familiar` to relay's Claude/Codex installation only when
retiring verified old Familiar entries. Preserve the pre/postimages at each stage.

Spec-version 1 packs (`slot`/`slots`, no `roles`) are refused by a version 2 reader.
Retain the old compatible build, pack and receipt; replace the pack with a validated
version 2 pack with exactly one `default` role holder. Keep the build/pack mismatch
window short with harnesses stopped. Install dependencies before launching the new
build, update configured theme/family ids, compile and reselect Codex pets, and restart
loaded desktop consumers. [Desktop restart order](runbooks/desktop-attention.md#restart-and-upgrade)
covers the coordinator, shell and popup. Check each configured theme before resuming.

To roll back a v2 theme upgrade, stop harnesses/jobs and retain every replacement
before removing anything. While the new build is available, remove an **empty**
`.replace-backup` root with `rmdir`; a root still holding a pack needs Theme recovery
first. Older readers reject that root as a theme id. Have the v1 pack locally: use
the saved copy, or clone the receipt's source URL and check out its recorded commit.
Adding an HTTPS URL fetches its current default branch, not that old commit.

Restore the compatible old code and run `npm ci` there **before** restoring the v1
pack. Keep consumers stopped while that old reader sees the installed v2 pack.
Only after confirming the v1 source contains `theme.yaml`, remove the installed v2
pack and receipt and run the old build's `theme add <local-v1-directory>`. The old
build has no theme-remove command. Restart the coordinator using the linked stop/
wait procedure so its in-memory code and theme match. Restore/recompile its native
pets and run that build's `install pets --sync-projects`; per-theme managed ids are
rewritten by the old build, while unmanaged configs remain yours. Old session
validators ignore added family/role/admitted keys, so no state deletion is needed.

For a relay rollback, reverse Familiar's edits and relay's edits in the order under
Rollback, restore saved subscribers/configuration, and restore every old executable
and plugin import to the retained compatible checkout before restarting harnesses.
Keep pack receipts, code/dependencies, configuration and backups through acceptance.

## Platform setup

Harness setup above applies to Linux and macOS. Optional reap jobs reconcile dead
sessions. They also reset the tint and cursor an agent left behind when a surviving
ancestor on its outer terminal, such as the shell behind a pty wrapper that exited with
the agent, is still alive and serves no live session.
[Transport](terminal-rendering.md#transport) gives the conditions. A reap does not
repaint live sessions; a live session's terminal changes at its next state change.

## macOS reap

An agent that exits without `SessionEnd` can leave state behind. `familiar reap`
prunes relay's dead records and reconciles Familiar's presentation files even
when nothing is pruned. It also resets an abandoned terminal's tint under the
conditions in [Platform setup](#platform-setup). Keep the reap job when cutting over
hooks to relay. First run `command -v node` and record its absolute output. To reap
abandoned sessions every minute, replace both absolute paths below—the Node executable and this
checkout's `bin/familiar`—then save the file as
`~/Library/LaunchAgents/dev.familiar.reap.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.familiar.reap</string>
  <key>ProgramArguments</key>
  <array>
    <string>/absolute/path/to/node</string>
    <string>/absolute/path/to/familiar/bin/familiar</string>
    <string>reap</string>
  </array>
  <key>StartInterval</key>
  <integer>60</integer>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
```

Activate it:

```sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.familiar.reap.plist
launchctl kickstart gui/$(id -u)/dev.familiar.reap
```


Inspect with `launchctl print gui/$(id -u)/dev.familiar.reap`; stop with
`launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/dev.familiar.reap.plist`.

## Linux desktop

The following integrations are Linux-only and do not apply to macOS.

### Niri

Start the desktop coordinator once per Niri session:

```kdl
spawn-sh-at-startup "familiar-niri watch"
```

It holds `$FAMILIAR_STATE_DIR/attention-coordinator.lock`, so a second copy refuses to start. It writes the
session map (`$FAMILIAR_STATE_DIR/niri-windows.json`), the workspace feed (`$FAMILIAR_STATE_DIR/niri-workspaces.json`) and the
heartbeat (`$FAMILIAR_STATE_DIR/attention-health.json`), attributes agent attention to the workspace that
hosts each agent, and sends generic desktop toasts through
`noctalia msg notification-show`. On niri-material it also sets each terminal's
`familiar` window signal, which a glass ring whose color source is `familiar` draws in
that session's hue. Run it as a supervised user service with restart-on-failure when
native agent toasts are turned off, so a dead coordinator is noticed:
[desktop operations](runbooks/desktop-attention.md).

Optionally start the focused-output moments:

```kdl
spawn-sh-at-startup "qs -d -p /path/to/familiar/integrations/niri-desktop"
```

The popup plays one short, click-through moment per episode the coordinator made
eligible, on the focused output. It is off until `~/.config/familiar/config.yaml` turns
it on with `popup: { enabled: true }`; `popup.kinds` chooses which episodes play
([configuration](configuration.md#desktop-popup)). It reserves each moment through
`familiar attention popup`, so `familiar` must be on its `PATH`, as must `qs`.
`motion: full`, `reduced`, or `off` sets whether it moves, and `popup.style` how.

### Noctalia

`integrations/noctalia-plugin` is a Noctalia 5.3 plugin (`khughitt/familiar`): link it
into `~/.local/share/noctalia/plugins/`, enable it, and use
`khughitt/familiar:workspaces` in a bar section in place of the built-in `workspaces`.
Left click focuses a workspace, right click dismisses its alerts, middle click opens the
widget's settings, and the Alerts button opens the Alerts panel. `familiar` must be on
Noctalia's `PATH`. Behaviour: [attention](attention.md).

### Keep the scheme aligned with Noctalia

Set Noctalia's dark-mode hook to:

```sh
familiar-noctalia scheme-sync
```

The adapter reads Noctalia's dark/light setting and writes Familiar's scheme file.

### Reap abandoned sessions with systemd

Run `familiar reap` periodically with a user systemd timer, including after the
relay cutover. It prunes relay's dead records and reconciles presentation files
even when nothing is pruned. It also resets an abandoned terminal's tint under the
conditions in [Platform setup](#platform-setup). Replace only the binary path in this
service file:

```ini
# ~/.config/systemd/user/familiar-reap.service
[Service]
Type=oneshot
ExecStart=/absolute/path/to/familiar/bin/familiar reap
```

```ini
# ~/.config/systemd/user/familiar-reap.timer
[Timer]
OnBootSec=1min
OnUnitActiveSec=1min

[Install]
WantedBy=timers.target
```

Enable it:

```sh
systemctl --user daemon-reload
systemctl --user enable --now familiar-reap.timer
```

Inspect with `systemctl --user status familiar-reap.timer`; stop with
`systemctl --user disable --now familiar-reap.timer` and restore/remove only your
own unit files. For desktop use, prefer the supervised coordinator in the linked
runbook over an unsupervised startup command. These host edits need the host owner's approval.

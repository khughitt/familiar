# Surfaces

Type: guide; document types 1. Understand which process owns each rendering
surface, supported combinations and diagnosis. See [install](install.md),
[configuration](configuration.md), [terminal rendering](terminal-rendering.md)
and [desktop attention](attention.md) for procedures and contracts.

## Surfaces

Relay owns lifecycle hooks, process admission and its registry. Familiar observes
that registry and publishes presentation intent; renderers own the space they draw.

| Surface | Owner and input |
| --- | --- |
| Terminal | Observer transmits the resolved image on lifecycle changes to a supported terminal. |
| Claude Code | Familiar statusline prints owned cells; the observer replaces the image underneath. |
| agy | The same statusline arrangement; agy configuration is managed outside Familiar's installer. |
| Codex | Native pet renderer; Familiar installs sheets and maintains eligible project selections. |
| pi | Familiar's pi extension replaces pi's footer with the statusline's lines and cells; the observer transmits the image through relay's pi extension. |
| Niri moments | Quickshell reserves eligible episodes from attention.json on the focused output. |
| Noctalia pills | Plugin reads attention.json and niri-workspaces.json, with trusted health. |
| Niri window signals | familiar-niri watch maps intent to each terminal's niri-material signal slot. |
| Remote question cards | A host adapter reads current agent metadata and optional PNG bytes through the [identity feed](identity-feed.md). |

Themes supply six full-colour state images and a member row count. Cast roles and
an optional world resolve through [family, role and world](configuration.md#family-role-and-world).
Terminal surfaces draw one member. Composed surfaces use the home locale and
admission order to choose its places; the theme package owns the asset contract.

## Platform support

Linux and macOS on Apple Silicon are supported targets; macOS terminal rendering
has narrower measured evidence. Live-hook ancestry was checked on a physical Mac
on 2026-08-23 for Claude Code, Codex and OpenCode in Kitty/Ghostty. A physical gate
on 2026-08-24 through 2026-08-28 confirmed Familiar terminal output for **Claude
Code and Codex**, Kitty 0.46.2/Ghostty 1.3.1, macOS 26.6.2, Node 22/25 only.
Those observations do not qualify newer versions or another terminal/platform.
Current [capability policy](terminal-rendering.md#capabilities) uses Kitty animation
and Ghostty static graphics, with separate retransmission and visual-acceptance limits.
Intel Macs, macOS 13 and other terminal combinations remain unclaimed.

Fixtures and current CI establish portable rules, not physical rendering or gestures.
Use the [terminal acceptance checklist](terminal-rendering.md#acceptance) before
relying on an unclaimed combination. Dated raw measurements remain private evidence.

## Terminal and statusline

Claude owns and lays out the placeholder cells in its statusline; Familiar does
not inject cells into transcript content. The observer transmits a changed image
without printing the box; the statusline prints the stable box. Its one transmit
exception settles a provisional SessionStart image under the same terminal locks.
The historical Claude observation was that permission prompts, autocomplete and
some menus hide the statusline, including its approval pose. Treat this as a
bounded frontend observation, not a universal promise for every future version.

Inside tmux, rendering requires `allow-passthrough all` and a Kitty/Ghostty client.
`on` loses hidden-pane writes. Each graphics command has its own DCS wrapper.
Known limits: tmux through 3.7c needs full-width panes for placeholder redraw;
Claude's statusline is reduced to 256 colours there (`FORCE_COLOR=3` is an untested
workaround). Attaching shows the pet on the next state change, not immediately.
Mixed-terminal multiple clients remain unaddressed; the ledger follows the client
the probe selected. [Transport and failures](terminal-rendering.md) gives the rules.

### Render cache

Claude Code's configured refresh interval is 5 seconds. Each session's line is cached under `$FAMILIAR_STATE_DIR/statusline-render/`.
The key covers payload HUD fields, git, the claimed/retained task and stage, the
session bus row (including agent count/family/role), config, scheme, identities,
every installed user/shipped theme.yaml and the transmit ledger. A changed theme
roster, roles, rows or world descriptor is a cache miss.
Entries expire with a decaying done/error intent and after 30 seconds at most.
Changes to image bytes, Familiar code, symlinks under a pin/record, and another
session's malformed bus entry can therefore take up to 30 seconds to appear.
`--with`, a visual fault, unresolved settle and absent session_id bypass the cache.
`familiar reap` removes dead sessions' entries. New HUD inputs must reach
`readFields` in src/render/term/statusfields.js to be covered by the key.

The task stage is a recorded flow gate, task status or park, not a verification of
the current tree. Agent counts are relay's reported work refreshed on Stop, not
proof of a wait. Done/parked tasks stay visible until another claim or session reap.
The stage reader predicts tasks' private park-store path. After a tasks upgrade,
the separate installed-tool maintenance check `node tests/host/tasks-park-store.mjs`
compares that prediction to the installed binary. This is not a portable suite run.
Each poll, cached or otherwise, starts a stale stage-cache refresher when needed.

agy uses Claude-shaped stdin with product antigravity and its conversation id;
relay uses that id prefixed agy:. agy creates the conversation, and so the id,
only when the first prompt is sent: until then there are no image cells, only the
uncoloured HUD, and the pet first appears once agy starts answering. Observed in
kitty and Ghostty with agy 1.5.19. Its custom line's ESC colour-reset rewriting leaves the
placeholder cells intact. On Linux the observer and statusline settle open agy's
stdin as a terminal device for writing, since agy redirects stdout and stderr to
its log. agy detects alternate-screen support in kitty and Ghostty and runs its
TUI there (the earlier scrollback returns on quit), so the provisional SessionStart
settle applies to agy too. The pose changes with the session's state in both
terminals. agy under tmux, overlays and resize is not yet observed.

## Statusline diagnostics

A cold macOS `git symbolic-ref` can exceed the 250 ms branch-field budget and show
a short commit id instead of a branch; it corrects itself once git is warm.
A missing bus identity still gives an uncoloured HUD. A named model uses HQ's
model identity colour when the payload identifies it and the HUD is styled. A malformed theme/world is
reported as a visual fault rather than guessed away. Diagnose config and theme
installation before assuming a frontend problem.

## Codex

Familiar emits no pet graphics into Codex: the native renderer chooses animation
tracks. `familiar install pets` compiles all configured themes into per-member
sheets; see [Codex setup](install.md#codex-pets). The compiler makes 1536×1872 sheets
with an 8×9 grid of 192×208 frames. Declarations and observed native selections
are different evidence; see [the native boundary](terminal-rendering.md#native-pet-boundary).

## Codex selection

Trusted project `<project>/.codex/config.toml` can override the user config. Familiar uses
stable `custom:familiar-<theme>--<member>` ids, separating theme/member to avoid
collisions. The compiler stamps the sheet hash; convergence refuses missing,
incomplete or differently compiled pets, and tracked/unmanaged project configs.
An exact single-theme managed file is still Familiar's and is rewritten ([single-theme ids](install.md#codex-pets)).

On relay session-start, an unroled session converges its repository's managed
selection to the resolved theme/member. A session with FAMILIAR_ROLE leaves that
repository face unchanged. A worktree updates only its own config using inherited
pins; info/exclude is shared. Settings are read when the TUI starts, before the
first-turn SessionStart hook, so the correction takes effect on the **next launch**.
A session that never takes a turn never converges. `install pets --sync-projects`
forces current/pinned-path selections without waiting for a hook. Closer config
layers and explicit overrides still win, and project trust is required.
The daemon-hosted hook ancestry observed in Codex 0.160.1 requires `codex --no-daemon`
for attribution/convergence; native drawing does not depend on Familiar's observer.

## OpenCode

Familiar has no OpenCode renderer. Existing process rows remain readable alongside
active sessions in `agents.json`, `sessions.json` and `attention.json`. They can
still contribute to desktop attention during reconciliation. Relay releases that
retire the v1 adapter no longer publish these events. Omit `familiar-opencode`
from new files and use [standalone reconciliation](install.md) with the matching release.

## pi

`integrations/pi/` is a pi extension that replaces pi's footer with the lines
`familiar statusline` prints for a Claude-shaped payload: product `pi`, pi's bare
session id, pi's working directory, the model as pi's footer names it (id, then the
thinking level for a reasoning model) and pi's context usage. pi redraws its footer every
frame, so the extension keeps the last lines and reruns familiar on pi's events
(agent and turn boundaries, tool results, model or thinking changes, compaction,
`/tree` moves, a git branch change) and every 10 seconds. Only terminal (`tui`)
sessions get the footer; RPC, JSON and print modes never run familiar. A run past
2 seconds, a non-zero exit, a missing launcher, or an exit 0 with nothing on stdout
(how familiar reports its own errors under `statusline`) shows as a
`familiar statusline:` line under the last good HUD. Another extension replacing
the footer stops the refreshes. Other extensions' `setStatus` texts follow on one
sanitised line, as in pi's own footer.

The pet needs relay's own pi extension linked beside this one and a `familiar-pi`
observer in the subscribers file it reads ([install](install.md#pi)). Relay then publishes
the session's start, each run's start and end, and the session's end (agent id `pi:<id>`,
bus key `<id>`); the observer transmits the pose and the footer prints the placeholder
cells. pi does not wait for relay's hook, whose change reached the bus 230-470 ms after
the event on an idle host, so after each of those events the footer refreshes again at 0.6
and 2 seconds; the state word followed the bus by about half a second. A slower hook is
picked up by the poll.
Every relay hook on the host must be 0.7.0 or later, and `familiar-niri watch` must have
started on code that knows pi: an older relay refuses a registry holding a pi row. Without
relay's extension the HUD is uncoloured, its state slot reads as absent, there is no image,
`familiar reap` removes pi sessions' render-cache entries, and the task segment stays
empty, since `tasks` records a `pi:<id>` claim only for a session with a relay row.

Observed with pi 1.1.0 and relay 0.16.0 in its default fullscreen mode, in kitty 0.51.1 and Ghostty 1.4.0
under a headless compositor: the pet appears before the first prompt, changes pose with
the run, and returns after `/new`, `/reload` and `/resume`. pi deletes all images on its
first frame and on every size change; the pet's image survives that in both terminals
(the size was changed in a pty between pi and the terminal, not by resizing the window).
On exit the image goes and pi's printed transcript keeps the HUD's text. pi's `regular`
mode, a resized terminal window, tmux and a heavily loaded host are not yet observed.

## Desktop

`familiar-niri watch` is the sole session-to-window/workspace map writer; windows
can move after startup. It publishes niri-windows.json for external consumers.
The popup does not depend on that retained feed. On niri-material, the watcher
sets the terminal's familiar signal slot: identity hue, state level/motion, with
highest level then newest session winning a shared terminal. Transient done/error
signals carry successor/time-left and a pulse. Closed/moved windows are cleared;
per-window command failures are isolated so the next pass can recover.
Desktop requests, popups, pills and toasts use [attention](attention.md), with
[supervised setup and recovery](runbooks/desktop-attention.md). These integrations
are Linux-only. Native urgency is separate from Familiar's attention markers.

## Interaction limits

Graphics placements provide no Familiar hit-testing or independent mouse input.
Claude and Codex own stdin; Familiar does not enable mouse capture there.

## Scope

Familiar separates lifecycle observation, identity/theme resolution and rendering.
It does not provide an image filter pipeline or arbitrary frontend animation UI.
The core takes an explicit [scheme input](configuration.md#scheme-and-motion);
Noctalia's adapter is optional. Proposed animation/filter/dashboard directions
and dated upstream-issue tracking are historical research, not shipped behavior.

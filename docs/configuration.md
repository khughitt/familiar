# Configuration

Type: guide; document types 1. Configure theme selection, project identity,
motion and the desktop popup. Start with [installation](install.md); [surfaces](surfaces.md) describes
where those choices appear. Theme formats belong to the
[familiar-theme package](https://github.com/khughitt/familiar-theme), not this guide.

## Files and defaults

Use a YAML mapping for `config.yaml`. A scalar or a sequence produces a configuration error.
Familiar reads `~/.config/familiar/config.yaml`, `~/.config/familiar/scheme.json` and `~/.config/familiar/identities.yaml`.
`FAMILIAR_CONFIG_DIR` replaces that directory; `FAMILIAR_STATE_DIR` replaces the
state directory and must be absolute and nonempty. `FAMILIAR_THEMES_DIR` overrides
the shipped-theme search directory. User themes shadow shipped themes by id.
This engine ships no art. With no config file the default theme id is `cats`;
installing another theme does not select it. Set `theme:` explicitly to its id.

```yaml
theme: cats
families:
  guild: cats
  verifiably: plant-nooks
motion: full
popup:
  enabled: true
  kinds: [error, needs-approval]
```

Only `full`, `reduced` and `off` are valid motion policies; default is `full`.
`popup:` is described under [Desktop popup](#desktop-popup).
Family keys and theme ids are validated; a family must map to a theme id, not an
array or another map. A configured but absent theme faults when that family is
resolved, rather than failing unrelated projects. Inspect with `familiar whoami`
(which also shows a repository's [Codex pet selection](install.md#codex-pets))
and `familiar theme list`; [theme recovery](install.md#theme-recovery) explains
missing packs and receipts. Editing config is separate from theme installation.

The theme list wraps long entries and their descriptions at the terminal width,
using 100 columns when the width is unknown.

## Project identity

A registered project's colour chooses its familiar as described below. Without
a project colour, a hash of the project's identity chooses its familiar;
`~/.config/familiar/identities.yaml` pins one deliberately by `remote:`, `path:`
or `project:` (basename). A Git worktree follows its repository: a pin on the main checkout applies to every
worktree of it, including one stored outside the checkout or reached through a
symlink, while an unrelated repository nested inside it never inherits. The
pin that wins is the first matching entry of the first tier that matches:

1. the effective `remote:` (normalized origin) of the checkout you are in;
2. `path:` of the current checkout;
3. `path:` of the repository's main checkout;
4. `project:` naming the current checkout's directory;
5. `project:` naming the main checkout's directory;
6. otherwise, the hash.

A matching `remote:` pin already covers every worktree and wins over any path
pin. To give one worktree its own familiar, pin that worktree by path; a
`project:` pin never beats a path. The winning pin is the whole choice: its slot
and its `members:` map.

- **Labels and keys.** A worktree keeps its own directory name as its label, so
  several working contexts stay distinguishable. Without a remote, the hash key
  is the main checkout's path or, for a bare-backed worktree, the bare
  repository's path. Moving or renaming a linked worktree preserves that key.
- **Bare repositories.** A worktree of a bare repository takes the bare
  directory as its repository. Its name is kept verbatim (`familiar.git`
  matches `project: familiar.git`, not `project: familiar`), and a bare
  directory named just `.git` contributes no repository name.
- **Separated Git metadata.** A main checkout whose metadata lives elsewhere
  (`git init --separate-git-dir`) works as is. Its worktrees need the real main
  checkout declared with `git config core.worktree <main checkout>`; until then
  every hook that discovers identity reports an error naming `core.worktree`
  (session-end hooks skip discovery). Metadata stored in a directory named
  `.git` elsewhere, as in `<example-store>/.git`, looks to Git like a repository at
  `store` and is not always detectable: declare `core.worktree` there too.
- **After upgrading.** Records from before the identity upgrades may lack a
  repository anchor, `projectColor`, `family` or `role`. They leave the bus until each session's
  next hook re-admits it; a status line may show no identity until then. Pins
  are untouched.

## Family, role and world

A family is a named set of projects. A project declares its family in a family file at
its registered root (the `root` that `tasks resolve` returns, so a worktree whose branch
predates the file still has the family): `tools/family.toml`, else `family.toml`, the
first that exists. Familiar reads one key, `name`, an id (lowercase letters and digits
joined by single hyphens). A project with no family file has no family. A file that
cannot be parsed, a `name` that is not an id, a file over 65536 bytes, or a symlink or
path that leaves the root is an error: the hook prints one line and writes nothing.
The family is read once per session and checkout, with the colour.

The family selects the theme. `~/.config/familiar/config.yaml` names the default theme and maps families to
themes:

```yaml
theme: cats
families:
  guild: cats
  verifiably: plant-nooks
motion: full
```

A family named under `families:` uses the theme it names; an unnamed family, or a
project with no family, uses `theme:`. Config is not checked against the installed
themes: a named theme that is not installed faults for that family's projects only.
A pin's `members:` map is keyed by theme id, so a pin applies to whichever theme the
family resolves to, and an entry for another theme is inert.

The theme's cast then gives the member. A member declares `roles:` in the pack, and one
member holds the reserved role `default`. A session's role is the environment variable
`FAMILIAR_ROLE`, an id, set by whatever launches the agent
(`FAMILIAR_ROLE=reviewer claude`); unset or empty means no role. An invalid value, or
`default` itself, is a refused event: the observer prints one error line, exits 0 and
writes nothing, so the session keeps its previous record. The member is:

| role | the theme holds the role | pin names a member of this theme | member | source shown |
| --- | --- | --- | --- | --- |
| none | not applicable | no | the project's hashed member | `auto` |
| none | not applicable | yes | the pinned member | `pin` |
| set | yes | either | the role's member | `role` |
| set | no | no | the project's hashed member | `unmapped` |
| set | no | yes | the pinned member | `pin` |

The hashed member is drawn from a hash of the project key (the same key the
[slot](#project-colour) hash reads, mixed separately), so unpinned projects show
different members with no configuration, and a project keeps its member across sessions
and hosts. Only members that hold no role other than `default` are drawn, so a role's
member stays that role's face alone. A theme whose every member holds a real role leaves
nothing to draw: its `default` holder is used and shown as `default`. Adding, removing or
reordering a theme's role-free members can move projects to other members; pin the ones
that matter.

A pin replaces the hashed member for its project and never overrides a role the theme
covers. A role the theme does not cover is not a fault; `familiar whoami` shows
`unmapped` so a theme author sees which roles the cast lacks. The hue is the project's,
as in [Project colour](#project-colour); roles never change it.

```text
$ FAMILIAR_ROLE=reviewer familiar whoami
<project>
  family  guild · theme cats (family)
  role    reviewer · member <label> (role)
```

`family` shows `—` when there is none and `role` shows `—` when unset. A theme may
also carry a world: a background per locale, with places where members stand. Every
session shows the `home` locale. `familiar theme validate <dir>` prints a theme's roles
and the default member, and its world's locales with their place counts (or
`world none`). The identity in `$FAMILIAR_STATE_DIR/intent.json` carries the family, theme, role, member
source and, when the theme has a world, the locale image and its places.

## Project colour

A registered project's colour comes from `tasks resolve`, so every Git worktree
shows the registered colour. The project label uses that exact colour, the
chrome uses its hue, and the pet uses the nearest hue slot (greys use the grey
familiar). A matching pin on a registered project with a colour must name that
slot; a conflict is an error naming both the pinned slot and the colour's slot.

Unregistered checkouts, projects without a colour, and hosts without `tasks` (or
whose relay subscriber file does not list its directory in `searchPath`) keep
pins and the hash. When tasks returns no colour, its warnings appear as
`familiar: tasks:` lines. Familiar reads the colour once per session and
checkout: an edit in tasks reaches a running session at its next checkout change
or next session.
Use `familiar --color auto projects` for coloured swatches in a TTY; the CLI
defaults to plain output.


## Scheme and motion

```sh
familiar scheme set dark          # or light
familiar scheme set dark --sat 1
familiar-noctalia scheme-sync
```

`scheme set` writes `~/.config/familiar/scheme.json` with `mode` and `satScale`. The Noctalia adapter
is a separate writer of that same input; set its dark-mode hook to the final
command when Noctalia should choose the scheme. Missing/invalid scheme data is
an explicit error. The core never asks a bar for its colours.
Motion policy controls presentation, not relay's lifecycle or attention state.
Desktop DND and unknown coordinator trust can further suppress transient effects;
see [attention](attention.md#delivery).

## Desktop popup

The desktop popup is the animated familiar the Niri popup shell plays on the focused
output: it falls down the screen for an error and peeks up from the bottom edge for
a request or a finished turn ([attention](attention.md#delivery)). It is off by default.

```yaml
popup:
  enabled: true                    # default false
  kinds: [error, needs-approval]   # the default when enabled
  style: plain                     # the default; or lively
```

`kinds` names the attention episodes that play: `needs-input`, `needs-approval`,
`error` and `completion` (a finished turn). An empty list plays nothing. `popup` must
be a map with only those three keys; a non-boolean `enabled`, a `kinds` that is not a
list, a key left without a value (such as `kinds:` with every item commented out),
an unknown or repeated kind and an unknown `style` are configuration errors.

`style` chooses how the popup moves under `motion: full`:

- `plain` (the default): the sprite slides up to a peek, holds still and slides out;
  an error falls tilted through the screen and a smaller sprite then peeks.
- `lively`: the peek overshoots its place and settles, sways while it shows and rises
  a little before it drops; an error tumbles down, lands on the bottom edge with a
  squash and a bounce, shivers and drops out. A sway leans the sprite from where it
  stands, so its base stays put, and the sprite is turned only while it is in the air.

How well `lively` suits a theme depends on its art, so it is opt-in;
[the preview](#previewing-a-popup) plays either style without changing config.yaml.
The coordinator stamps the style on each episode it presents, so a change of `style`
reaches the popup with the coordinator's next pass. Restart `familiar-niri watch` after
upgrading to a version that has this setting, and before adding `style`: a coordinator
started earlier stamps no style, which fails each popup it presents, and refuses the key.

The coordinator reads this block each time it classifies new episodes, so an edit
applies to the next episodes; an episode already classified keeps its decision. An
episode whose kind is not enabled has its popup suppressed. Toasts and workspace
markers do not depend on `popup:`.

A popup error is a config.yaml error like any other: every reader of config.yaml
refuses until it is fixed, including the `familiar` commands, the hooks that draw the
terminal pets, and the coordinator's toast art. The coordinator still classifies new
episodes: it logs the error once per distinct message, plays no popup, and sends
toasts without art until config.yaml loads again.
`motion:` still sets whether an enabled popup moves: `reduced` fades in place in
either style, and `off` draws nothing.

### Previewing a popup

`bin/familiar-popup-preview`, run by its path in a checkout, plays popup moments on
demand on the live desktop. It draws through the popup's own overlay, stage and
choreography table, so it shows what an episode of that kind would, and it neither
reads nor changes attention state: nothing is reserved, delivered or dismissed, and
`popup.enabled`, `popup.kinds`, `popup.style`, Do Not Disturb and `motion:` do not apply.

```sh
bin/familiar-popup-preview --member ginger                       # every kind, most urgent first
bin/familiar-popup-preview --member ginger --kind error --loop   # one kind until interrupted
bin/familiar-popup-preview --member ginger --style lively          # the lively style, without enabling it
bin/familiar-popup-preview --member ginger --kind completion --choreography peek --choreography peek-and-sway
bin/familiar-popup-preview --member fern --theme houseplants --motion reduced --output DP-1
```

`--member` is required; `--theme` defaults to config.yaml's `theme:`. Each `--kind`
(`needs-input`, `needs-approval`, `error`, `completion`) plays with that member's art
for it, in the order given. `--choreography` plays one entry of
`integrations/niri-desktop/choreography.js` in place of each kind's own, and repeated
it plays each named entry for a kind before the next kind, so alternatives for one
pose are seen back to back. `--motion`
is `full` (the default) or `reduced`, `--style` is `plain` (the default) or `lively`,
`--output` names the output in place of niri's
focused one, and `--loop` repeats until interrupted. Quickshell's log, on the
terminal, names each moment as it starts. The preview exits 0 after the last moment
and 1 naming the first that failed: missing art, an unknown choreography or output,
or a moment that outran its budget. The copy run is the copy previewed: a worktree's `bin/familiar-popup-preview`
plays that worktree's table and stage without touching the installed popup. It needs
`qs` (Quickshell) and, without `--output`, `niri` on `PATH`.

## Upgrade notes

For old hook/theme installations use [Upgrade](install.md#upgrade), not the fresh
setup commands as a rollback recipe. [Project identity](#project-identity) covers
session records from before the identity upgrades.

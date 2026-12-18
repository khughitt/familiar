# Terminal rendering

Type: protocol, guide; document types 1. The emission format is currently
unversioned. This describes Familiar's terminal writers and acceptance limits.
Read [surfaces](surfaces.md) for platform claims and [testing](testing.md) for the
automated test front door.

## Participants and emission ownership

Relay supplies ordered lifecycle observations. Familiar resolves presentation
intent; the emitter owns terminal writes and its per-session transmit ledger.
Claude's frontend owns statusline cells.
Codex draws its own pet and receives no Familiar pet graphics stream.

The intent is what Familiar wants; the ledger records what reached the terminal.
Every create/update/no-op decision and terminal byte is serialized under the same
session lock. The critical section reads the ledger, checks event sequence and
fresh owner liveness, decides the action, clears old evidence, writes, then
publishes evidence. Required terminal, sequence, ledger, lock and owner-alive
inputs are explicit; missing protection is an error, not an unprotected write.
A suppressed or failed transmission must not pretend an image exists.

SessionStart can race the frontend's switch to the alternate screen. A provisional
write therefore ignores held evidence and marks its own evidence provisional.
Once the statusline is up, its settle operation reacquires the same ownership and
transmit locks and creates the image; an intervening event can create it first.
A teardown can write its tombstone and reset without loading theme/image modules.

`writeAllSync` retries EINTR and handles short writes. Non-integer/zero progress,
negative counts and overruns fail; two processes must not interleave image chunks.
See [emit.js](../src/render/term/emit.js), [ledger.js](../src/render/term/ledger.js),
[io.js](../src/render/term/io.js) and [the section tests](../tests/emit-section.test.js).

## Transport

The [Kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/)
is raster transport. Familiar encodes image data and emits complete chunked
programs; it cannot apply native shaders, vector effects or image hit-testing.
Encoded APC chunks are bounded at 4096 bytes. One image upload must finish before
another program can write to that terminal. Each graphics command names its session's
one image id (a continuation chunk inherits it), and a placement's column and row
counts are the sprite box's. Avoid retransmitting unchanged state.
File/shared-memory transport is not assumed across SSH or containers. Proposed
filters, preload strategies and performance measurements are not shipped features.

Tint uses OSC 11 (background) and OSC 12 (cursor), terminated with ST, not BEL.
BEL is reserved for an actual bell: needs-input, needs-approval and error ring;
other presentation states do not. An event that leaves the presented state unchanged
writes neither tint nor bell. Normal session-end reset emits both OSC 111
and OSC 112. When an agent dies without a session end, the next `familiar reap` or
observer reconcile writes the same reset through the nearest surviving recorded holder:
the agent's direct parent process when that parent has a terminal, plus every contiguous
ancestor on that same outer terminal. An agent started through a pty wrapper that exits
with it therefore falls through to the surviving shell behind the wrapper. It writes the
reset only while that holder is the same live process and none of the session's recorded
holders serves a live session. With no holder recorded, every recorded holder gone or a
live session sharing any of them, nothing is written, and the terminal can stay tinted
until a later live event or a manual terminal reset. A reap writes no other terminal
bytes. See [orphan-reset.js](../src/observe/orphan-reset.js).
Familiar does not own the terminal title.

## Capabilities

This table describes current Familiar policy, not the latest upstream feature set.
It applies to Familiar's terminal emitter, not Codex's native pet renderer.

| Identified terminal | Capability | Playback with motion full |
| --- | --- | --- |
| Kitty | kitty-animation | Animated packs may animate; static packs remain static. |
| Ghostty | static-graphics | Static pose, even for an animated pack. |
| Unknown or unsupported transport | none | No pet graphics. |

Outside tmux, explicit `TERM_PROGRAM=ghostty` wins over inherited Kitty markers.
Inside tmux, the probed attached client's identity and passthrough setting determine
capability; the server's inherited terminal variables cannot establish it. Reduced
motion selects a static pose; motion off suppresses pet graphics for every capability.
See [the classifier](../src/render/term/capability.js) and
[playback selection](../src/animation/program.js).

Familiar reserves Kitty animation/frame-composition commands for its Kitty path.
Ghostty is not a portable animation path under this policy: do not rely on
retransmitting a displayed image ID as an in-place update. The emitter permits
update only with animation capability and valid held evidence; static output uses
a fresh create instead. Changing that policy needs a cross-terminal probe, not an
inference from current upstream issue status. See [emission](../src/render/term/emit.js).

Visual acceptance must judge transparent art in both terminals on light and dark
backgrounds: byte-level agreement does not establish identical alpha/gamma blending
across renderers or platforms. Record or pin terminal and frontend versions for
that comparison, especially when a frontend auto-updates. These retained portability
cautions add no new physical result; [platform support](surfaces.md#platform-support)
keeps the exact measured version/date boundaries.

## Tmux

Probe the server/pane and attached outer client before drawing. The pane must
have `allow-passthrough all`; `on` drops hidden-pane escapes. Require Kitty or
Ghostty client identity. The probe includes allow-passthrough, client terminal
name/type/TTY/pid/creation time; its chosen client is part of transmit evidence.
Each APC is wrapped separately as a tmux DCS, with inner ESC bytes doubled.
Wrapping a whole large program as one DCS can exceed tmux's input buffer.

Enable passthrough with `tmux set -g allow-passthrough all`. Through tmux 3.7c,
full-width panes avoid the known combining-character redraw problem. The
statusline can have 256-colour output; FORCE_COLOR=3 is only an untested workaround.
A newly attached client gets a pet at the next state change. Mixed outer-terminal
multiple clients remain unaddressed. These limits do not qualify Codex's native
renderer; see [native ownership](surfaces.md#codex).

## Native pet boundary

The Codex compiler makes an 8×9 grid of 192×208 frames, 1536×1872 overall.
It fills cells 0–5 idle, 6 running, 7 waiting, 8–13 review and 14–19 failed;
20–71 are transparent. Review/failed are one-shot tracks with final-cell holds.
These declarations do not prove which tracks a native frontend selects.
Historical test-card probes observed the idle loop, running/waiting phases, no
pet during approval and no distinct completion pose. New frame allocation needs
its own version-bound native probe, not inference from track names.
See [compiler source](../src/render/codex/pets.js) and [installation](install.md#codex-pets).

## Acceptance

For physical acceptance, record exact OS/Node/agent/terminal versions and a separate
human observation of position, tint and bell. Keep a second terminal open throughout:
it must not change, which shows that writes reached the launched window alone. Exercise
launch/idle, work, input/approval where exposed, done/error, clean session-end reset and
abnormal-death reap. When a recorded holder of the session (see [Transport](#transport))
survives — including the shell behind a pty wrapper that exited with the agent — and
none of its recorded holders serves a live session, the reap must reset tint and cursor
without a bell. When every recorded holder is gone or any serves a live session, the
reap must leave the terminal as it was, tint included.
Record unavailable states as limitations rather than marking undriven states passed.
Drive a graphics-disabled negative control by removing capability markers: no pet and no
stray escape text may appear, while valid TTY tint/bell still follows its contract.
Include background/daemon ancestry cases.

Check tmux passthrough/full-width/colour and next-state-after-attach behavior.
Observe cells around menus/dialogs and resize. A checklist pass does not qualify an
untested combination.
Native acceptance needs the host owner's authorization; this guide does not run it.

## Failure and evidence gaps

Familiar has no byte capture or offline trace check, so acceptance rests on the
observations above. Portable [tests](testing.md) cover engine behavior; they do not
supply fresh physical Mac or live desktop evidence.

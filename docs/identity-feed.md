# Identity feed for remote clients

Type: guide, data model; document types 1. This page covers schema 1 of the feed's JSON document. Use the host's Familiar CLI to give a question card its asker's current colours, pose and motion cue. Pass Transponder's complete `question.from.agentId` as a single argument. A question may outlive its asker, so keep the question's own labels available. For theme and motion settings, see [configuration](configuration.md).

```sh
familiar identity-feed --tone light
familiar identity-feed --agent codex:example --tone light
```

The first command lists metadata for all registered agents. The second looks up one exact ID and includes its current portrait. Both write one JSON document to stdout, including with `--pretty`. Check the exit status before consuming the document. An empty registry or an absent ID returns `{"schema":1,"agents":[]}`.

## Appearance

Pass the client's light or dark tone to both reads. Omitting the option uses the host mode. Familiar always uses the host's saturation setting. The five ramp colours and the full-figure sprite follow the effective mode. A configured project colour passes through unchanged. Close-ups and hue are independent of tone.

Each call computes the displayed state at the time of that read. Replace the whole appearance with the point response. A list and a later point read can legitimately show different states or members.

The document is an object with `schema` (the integer 1) and `agents` (an array of the entries below). A point read returns at most one entry.

| Field | Schema 1 value |
| --- | --- |
| `agentId` | Complete Relay ID. Entries are sorted by this ID. |
| `state` | `idle`, `working`, `needs-input`, `needs-approval`, `error` or `done`. |
| `identity` | Object with `theme` and `member` IDs, member display `label`, numeric `hue` in degrees (from 0 up to but not including 360, possibly fractional), and a `color` object. Null if the identity is unavailable. |
| `identity.color` | Lowercase `#rrggbb` strings named `project`, `shadow`, `base`, `light`, `highlight` and `backdrop`. Without a project colour, `project` equals `light`. |
| `motion` | Idle breathes, working and needs-input pulse, needs-approval and error flash, and done is static. The values are `breathe`, `pulse`, `flash` and `static`. |
| `motionPolicy` | The host's `full`, `reduced` or `off` preference. Apply this independently of the state cue. |
| `portrait` | Omitted on lists. A point read gives null or an object with `form` (`profile` or `sprite`), `mediaType` (`image/png`) and `data` (standard base64 of the PNG). |
| `issue` | Null on success. `identity-unavailable` means the root matches no saved session, shares its session ID with another root, or has a theme, pin or saved record that does not resolve; the state and motion stay usable. `portrait-unavailable` means the image could not be read; the resolved identity and colours stay usable. |

A worker has its own state and inherits the identity of its named root. A root shows a worker's state when that worker has the newest update. A tie with the root keeps the root state. A tie between newer workers keeps the first worker in registry order. A Claude root that is done while a background shell or monitor still runs reads as idle; [attention](attention.md#episodes) gives the full rule. At expiry, done (8 seconds) and error (30 seconds) return to idle.

A point read prefers the member's close-up for the displayed state. If the member has no profile directory, light tone uses that state's light sprite when present, and otherwise the base sprite. Dark tone uses the base sprite. A missing or invalid image in a present profile set, or a missing or invalid sprite without one, yields a portrait fault. A theme replacement during the read can also yield a portrait fault. A later read resolves the current installation afresh. If the host filesystem cannot provide a stable reference to the installed directory, the card still receives its identity and motion cue.

## Adapter handoff

Join the returned rows to questions by exact agent ID. Familiar matches a root to its saved session using the registry generation, agent ID, working directory and process identity. If Relay recreates its registry, each agent shows no identity until Familiar observes another hook for its root. A restart that preserves the registry and process identity keeps the match.

Invoke the CLI on the host. Authenticate the browser before serving metadata or decoded PNG bytes from the adapter's guarded origin. Allow enough stdout capacity for a maximum-size theme PNG (8 MiB before base64, roughly 11 MiB after encoding) plus JSON. Keep CLI stderr on the host. Invalid options, unreadable or malformed stores and unusable global settings, including a missing scheme with an explicit tone, produce a nonzero exit, a diagnostic on stderr and empty stdout.

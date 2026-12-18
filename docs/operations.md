# Operations

## Stream Deck+ layout

Linking the plugin only makes its actions available in Stream Deck. Place them manually so the
existing profile is preserved:

| Position | Action |
|---|---|
| Key 1 | Session Slot 1 |
| Key 2 | Session Slot 2 |
| Key 3 | Session Slot 3 |
| Key 4 | Session Slot 4 |
| Key 5 | Existing dictation action, unchanged |
| Key 6 | Focus T3 (or Launch T3) |
| Key 7 | New Session |
| Key 8 | Open Workspace |
| Dial 1 | Reasoning |
| Dials 2-4 | Unassigned |

The plugin no longer has Focus Pi or Focus Claude actions. If they are still placed in your profile,
Stream Deck shows them as missing; delete those keys.

Session keys refresh every three seconds. The first line shows a state mark plus the provider
(`Codex`, `Claude`, `Pi`); the second line is the T3 project name. The marks are:

| Mark | Meaning |
|---|---|
| `!` | Waiting for input, approval, or a ready plan |
| `×` | Blocked or failed |
| `▶` | Running |
| `✓` | Completed, not yet settled |
| `·` | Idle |
| `◆` | Pinned in T3 |

## Controls

- A session key opens its thread by clicking the matching row in T3's sidebar, then records it as
  the selected session.
- Focus T3 brings the existing window forward; Launch T3 starts the app when it is not running.
- New Session focuses T3 and sends `Ctrl+N`.
- Open Workspace opens the last pressed session's worktree or project folder in VS Code, otherwise
  the top-ranked session's.
- The Reasoning dial steps through the open thread's model levels; pressing it resets to the
  model's default. Each step takes roughly 1.5 to 3 seconds because it opens and closes the picker.

See [controller behavior](behavior.md) for the rules.

## Recovery

Start with:

```powershell
agentctl.cmd doctor --json
agentctl.cmd sessions --json
```

- **Every key shows `agentctl Offline`:** run `npm.cmd run build` in the checkout the plugin is
  linked from, so `dist/cli.js` exists. The plugin starts the bridge from there with Stream Deck's
  own Node, so `node` and `agentctl.cmd` do not need to be on Stream Deck's `PATH`.
- **`AUTH_REQUIRED`:** keep T3 running and run `agentctl.cmd authorize t3` again.
- **"T3 answered with a web page" or a protocol warning in doctor:** T3 changed its API. Compare
  `doctor`'s `serverVersion` and `protocol` with [discovery](discovery.md).
- **A key alerts with `not-in-sidebar`:** the thread is settled, or the T3 window is showing a
  different backend.
- **The dial shows `Unknown`:** no T3 window with a composer is open.
- **Workspace open fails:** confirm `code.cmd` is on `PATH`, or change `editor.command` in config.

The bridge exits when its compiled CLI changes; the next plugin request starts the new build.

Local files live under `%LOCALAPPDATA%\agentctl`. `secrets.json` holds the T3 token; do not share
it. `agentctl.log` records operational metadata only, never prompt text or token values.

## Testing without the hardware

`npm.cmd run plugin:simulate` builds the bridge and plugin, then plays the Stream Deck app's side
of the plugin protocol. It starts the real plugin bundle, places every action on a simulated
Stream Deck+, and prints what each key and the dial draw. The plugin talks to this checkout's
bridge on a private pipe (`AGENTCTL_PIPE`), so a bridge already serving the physical deck is not
involved. Both read the same token and slot state under `%LOCALAPPDATA%\agentctl`.

With no steps it only reads. Steps after `--` run in order, each waiting until the plugin finishes:

```powershell
npm.cmd run plugin:simulate
npm.cmd run plugin:simulate -- press:focus turn:1 turn:-1
npm.cmd run plugin:simulate -- press:slot2 dial-press --verbose
```

| Step | Effect |
|---|---|
| `press:<key>` | Presses `slot1`-`slot4`, `focus`, `launch`, `new`, or `workspace` |
| `turn:<n>` | Turns the Reasoning dial `n` ticks, negative to go down |
| `dial-press` | Presses the Reasoning dial |
| `wait:<ms>` | Keeps watching, for example to see a poll update |

Presses and turns act on the real T3 window, exactly like the hardware. `--verbose` adds the
plugin's background polls and its own output. The run exits with code 1 when a key or the dial
alerts, a key shows `Offline`, the plugin crashes, or a step takes longer than 45 seconds.

The simulator cannot show how titles fit on the physical keys; check those on the device.

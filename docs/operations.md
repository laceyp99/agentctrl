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
  model's default. Each step takes about a second because it opens and closes the picker.

See [controller behavior](behavior.md) for the rules.

## Recovery

Start with:

```powershell
agentctl.cmd doctor --json
agentctl.cmd sessions --json
```

- **Every key shows `agentctl Offline`:** confirm `agentctl.cmd` is on `PATH`. The plugin starts
  `agentctl serve` itself and retries once.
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

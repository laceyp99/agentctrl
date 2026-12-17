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
| Key 6 | Built-in folder containing Focus Pi, Focus T3, and Focus Claude |
| Key 7 | New Session |
| Key 8 | Open Workspace |
| Dial 1 | Reasoning |
| Dials 2-4 | Unassigned |

Session keys refresh every three seconds. Their first line shows pin/state plus harness or provider;
their second line is a short safe repository or session identifier. The state marks are:

| Mark | Meaning |
|---|---|
| `!` | Waiting for input or approval |
| `x` | Blocked or failed |
| `>` | Running |
| check mark | Recently completed |
| middle dot | Idle |
| diamond | Manually pinned within its state class |

The four keys are one global ranking. Pin from the CLI with `agentctl pin --slot N`; unpin with
`agentctl unpin --slot N`. Completed and non-actionable failed sessions cycle out after about ten
minutes. Overflow remains available through `agentctl sessions` and the harness applications.

## Selection and controls

- A session-key press records that session as selected before trying to open it.
- Launch T3 starts the installed T3 Code executable even when no T3 window or process exists. Focus
  T3 remains a separate action for bringing an already-running window forward.
- Open Workspace prefers the last pressed session, then a session in the focused harness, then the
  globally top-ranked session. It opens an exact worktree before a working directory or repo root.
- New Session uses an explicit `--harness` when supplied, otherwise the focused harness, otherwise
  the top-ranked session's harness.
- Reasoning uses the selected session when it belongs to the focused harness. Otherwise it uses the
  most relevant session in the focused harness, preventing an older selection in another app from
  receiving dial changes.
- Reasoning rotation walks Low, Medium, High, and XHigh. A dial press always requests Medium.
- The reasoning display refreshes every two seconds and shows the adapter's effective readback;
  rapid dial events are applied in order.
- When T3 is the foreground app, reasoning reads and changes use its visible composer control, so
  the dial follows the current thread or new-thread draft. Stored thread metadata is the fallback
  when T3 is not foreground.
- Unsupported operations show the Stream Deck alert overlay and leave the current state intact.
- OpenAI Fast mode is outside the command surface; T3 Codex model updates explicitly retain
  Standard service tier.

## Harness notes

### Pi

Run `agentctl install pi` once, then restart or reload Pi. The extension publishes redacted local
heartbeats and a per-process named pipe. Opening a live Pi session focuses its existing Windows
Terminal tab through UI Automation; it never relies on tab order or mouse coordinates. Closed Pi
history can still provide a workspace but cannot reopen a terminal tab.

### T3 Code

Run `agentctl authorize t3` while T3 is running. Session identity, provider state, approvals,
worktrees, and Codex model options come from T3's authenticated orchestration API.

T3 does not expose a thread deep link. Agentctl maps the nine most recently updated active threads
to T3's visible sidebar shortcuts and sends `Ctrl+1` through `Ctrl+9` after focusing the app. Threads
outside those first nine remain visible in session status and workspace controls, but exact opening
returns typed feedback instead of guessing.

Focusing T3 preserves its current normal or maximized window size and placement. A minimized window
is restored before the shortcut is sent because Windows cannot focus it while it remains minimized.

### Claude Code

Claude support is intentionally minimal: New starts a marked Windows Terminal tab and Focus finds
that controller-launched tab. Claude session inventory, exact reopen, workspace discovery, and
reasoning are not claimed.

## Recovery

Start with:

```powershell
agentctl.cmd doctor --json
agentctl.cmd sessions --json
```

- If every Stream Deck action shows offline, confirm `agentctl.cmd` is on `PATH`. A plugin action
  starts `agentctl serve` automatically and retries the named pipe once.
- The bridge exits automatically when its compiled CLI changes; the next plugin request starts the
  updated build.
- If Pi has no live heartbeat, reload Pi after installing the extension and re-run doctor.
- If T3 reports authorization required, keep T3 running and run `agentctl authorize t3` again.
- If workspace open fails, confirm `code.cmd` is on `PATH` or change `editor.command` in config.
- If a stale session is still selected, press another session key or use an explicit `--slot` or
  `--session` command.

Local files live under `%LOCALAPPDATA%\agentctl` by default. `secrets.json` contains credentials;
do not share it. `agentctl.log` records structured operational metadata but excludes prompt bodies
and token values.

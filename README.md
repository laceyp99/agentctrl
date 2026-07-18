# agentctl

`agentctl` is a local Windows control bridge for a Stream Deck+ and coding-agent harnesses. It
discovers and ranks sessions from Pi and T3 Code, provides minimal Claude Code focus/new support,
opens the right VS Code workspace, and keeps Stream Deck actions independent of local paths,
window coordinates, and credentials.

The bridge owns discovery and routing; the Stream Deck plugin is a thin named-pipe client:

```text
Stream Deck plugin -> \\.\pipe\agentctl -> controller -> Pi / T3 / Claude / VS Code
```

## Requirements

- Windows 11, Windows Terminal, and VS Code with `code.cmd` on `PATH`.
- Node.js 22 or newer for the controller.
- Stream Deck 7.1 or newer for the Node 24 plugin runtime.
- Pi, T3 Code, and Claude Code are optional; `agentctl doctor` reports what is available.

## Install

From PowerShell in this repository:

```powershell
npm.cmd install
npm.cmd run check
npm.cmd link

agentctl.cmd install pi --json
agentctl.cmd authorize t3 --json

npm.cmd install --prefix streamdeck/plugin
npm.cmd run plugin:check
npm.cmd run plugin:link
```

Restart or reload Pi after installing its extension. T3 authorization creates a scoped local
orchestration token; the token is stored in the agentctl data directory and is never printed.
`plugin:link` installs a development link for the plugin but does not modify an existing Stream
Deck profile. Follow [the operations guide](docs/operations.md) to place its actions safely.

## Commands

```text
agentctl focus pi|t3|claude
agentctl launch t3
agentctl new [--harness pi|t3|claude]
agentctl sessions --json
agentctl session-slot 1 open
agentctl open-session <global-session-id>
agentctl pin --slot 1
agentctl unpin --session <global-session-id>
agentctl workspace open [--slot 1|--session <global-session-id>]
agentctl reasoning up|down|press|get
agentctl reasoning set low|medium|high|xhigh
agentctl execution-mode get|enforce-standard
agentctl doctor --json
agentctl serve
```

Every command emits a structured success or failure envelope. Reasoning and OpenAI execution
speed are separate: reasoning defaults to Medium, while execution mode is constrained to Standard
and Fast is never enabled.

## Configuration and local data

Defaults work without a config file. To customize them, copy
[`config.example.json`](config.example.json) to `%LOCALAPPDATA%\agentctl\config.json`. The same
directory contains controller state, logs, Pi heartbeats, and the local secret file. Logs and
session labels are normalized to avoid prompt text and credentials.

See [controller behavior](docs/behavior.md), [installed interface discovery](docs/discovery.md),
and [operations](docs/operations.md) for ranking, routing, limitations, and recovery.

## Development

```powershell
npm.cmd run check
npm.cmd run plugin:check
```

The root suite covers contracts, ranking, state, routing, adapter timeouts, Pi, T3, and controller
commands. The plugin check type-checks, bundles, and validates the Stream Deck manifest.

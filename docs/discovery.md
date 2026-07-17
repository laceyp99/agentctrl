# Installed environment and adapter discovery

Discovery date: 2026-07-17

This document records the installed interfaces that `agentctl` targets. It intentionally uses
portable paths and omits credentials, prompt text, and session titles.

## Host

- Windows 11 Home, build 26200, x64.
- Windows PowerShell 5.1 is available. PowerShell 7 is not on `PATH`.
- Windows Terminal 1.24.11911.0 is installed. Its default profile is Windows PowerShell.
- VS Code 1.129.0 is installed and `code.cmd` is on `PATH`.
- Elgato Stream Deck 7.4.2.22730 is installed. The connected Stream Deck+ reports a 4 x 2 key
  layout.
- The current PowerShell user profile files do not exist, so the bridge must not depend on profile
  aliases or activation scripts.

## Pi 0.80.3

- Command: `pi.cmd`, installed from `@earendil-works/pi-coding-agent`.
- Persistent sessions are JSONL files below `%USERPROFILE%\.pi\agent\sessions`.
- Session headers contain a stable UUID and working directory. Entries expose model, reasoning,
  timestamps, messages, and session names without requiring terminal scraping.
- The extension API exposes `session_start`, `session_shutdown`, `agent_start`, `agent_end`, model
  and thinking-level events, `getThinkingLevel()`, and `setThinkingLevel()`.
- Pi may clamp unsupported thinking levels. The bridge must read the effective value after a set
  and return a structured `clamped` result instead of claiming the requested value was applied.
- RPC mode is a stable JSONL interface, but it applies to bridge-owned RPC processes. The first
  release observes user-started interactive sessions instead.

### Attach design

The bundled Pi extension publishes a redacted heartbeat for each live process and accepts local
commands over a per-process named pipe. It also assigns the Windows Terminal tab a unique,
non-secret title marker. `agentctl` maps the heartbeat to the existing tab and selects that tab via
Windows UI Automation. No tab position or mouse coordinate is stored.

Historical sessions remain discoverable from JSONL when no heartbeat exists, but they cannot be
mistaken for verified live sessions.

## T3 Code Alpha 0.0.28

- Installed build: 0.0.28, commit `fda6486233e0`.
- The desktop process starts a local provider-aware server. The current instance advertises itself
  through `%USERPROFILE%\.t3\userdata\server-runtime.json` and the environment descriptor endpoint.
- Stable authenticated endpoints:
  - `GET /api/orchestration/snapshot`
  - `POST /api/orchestration/dispatch`
- Standard client scopes include orchestration read and operate permissions. `agentctl` uses a
  scoped bearer token and never reads T3 signing secrets or browser credentials.
- The snapshot contains projects, workspace roots, threads, provider instance identity, model
  selections, worktree paths, latest turns, pending approvals, pending user input, session status,
  and errors.
- Codex reasoning is model option `reasoningEffort`. OpenAI execution speed is the independent
  `serviceTier` option. `agentctl` always writes `serviceTier: "default"` when it changes a Codex
  model selection, preventing Fast mode from being inherited accidentally.
- T3 exposes explicit approval and user-input signals. Provider errors, rate limits, and outages
  remain blocked/error states.
- T3 registers the `t3code:` protocol, but this build's second-instance handler only reveals the
  existing window; it does not navigate to a supplied thread route.
- T3 provides configurable `thread.jump.1` through `thread.jump.9` commands. Exact thread opening
  uses the configured shortcut only when the target is in the current visible-sidebar order.
  Targets outside that stable surface return a typed degraded-capability error.

## Claude Code 2.1.114

`claude.exe` is on `PATH`. Claude support remains deliberately minimal until Pi and T3 behavior is
stable: process detection, focus, recent session listing when locally observable, and new-session
launch. Unsupported reasoning or exact reopen operations report their limitations.

## Stream Deck boundary

The profile/plugin calls only stable `agentctl` commands. Application paths, workspace paths,
terminal identifiers, secrets, and coordinates remain in bridge discovery or configuration.

# T3 interface discovery

Discovery date: 2026-12-17

This records the installed T3 interfaces `agentctrl` depends on, so the next T3 change is quick to
diagnose. It omits credentials, prompt text, and thread titles.

## T3 Code Nightly 0.1.17

- Installed per user as `%LOCALAPPDATA%\Programs\t3code\T3 Code (Nightly).exe`; the Windows process
  name is `T3 Code (Nightly)`.
- The server CLI lives in `resources\server.asar\apps\server\dist\bin.mjs` and runs under the app's
  Electron binary with `ELECTRON_RUN_AS_NODE=1`.
- The running server advertises itself in `%USERPROFILE%\.t3\userdata\server-runtime.json`.
- `GET /.well-known/t3/environment` needs no token and reports `label` (the backend name the sidebar cards
  show), `serverVersion`, and `orchestrationProtocolVersion` (2 at discovery). `agentctrl doctor`
  warns when the protocol changes.

### Authorization

`t3 auth session issue` issues bearer tokens. Its default scopes include filesystem, terminal, and
settings writes, so `agentctrl authorize t3` passes `--scope orchestration:read --scope
orchestration:operate` explicitly. Revoked tokens return `401` with `session_revoked`.

### Reading threads

- `GET /api/orchestration/shell?omitOlderSettled=true&omitIdleSubagents=true` returns all projects
  and threads. It requires the `x-t3-orchestration-protocol: 2` header and answers `400` without it.
  At discovery it returned about 1.6 MB for 674 threads in roughly 300 to 400 ms; agentctrl caches it
  for two seconds and reads the keys from the sidebar instead while T3 has a window.
- Thread fields used: `status`, `pendingRuntimeRequest`, `hasActionableProposedPlan`,
  `lastErrorClass`, `usageLimitResetAt`, `settledOverride`, `settledAt`, `snoozedUntil`, `pinnedAt`,
  `lineage.parentThreadId`, `worktreePath`, `providerInstanceId`, `updatedAt`.
- The old `GET /api/orchestration/snapshot` and `POST /api/orchestration/dispatch` routes are gone.
  T3 answers unknown routes with its web page (`200 text/html`), so the client treats any non-JSON
  answer as a moved route. Writes now go over T3's WebSocket RPC; agentctrl does not use them.

### Desktop window

- Thread links (`t3-thread://v2/<environment>/<thread>`) exist, but the desktop app only forwards
  launch URLs for backend pairing, files, and web previews. There is no thread deep link, and
  `Ctrl+1` through `Ctrl+9` follow a sidebar order (pins, groups, manual reordering) that the API
  does not expose. agentctrl clicks sidebar rows instead.
- Chromium exposes the window to UI Automation once a client asks. Useful elements:
  - Window: named `<project title> / <thread title>` for the thread it is showing. After a sidebar
    click it changes in roughly 0.3 to 0.5 seconds, and the composer follows up to about 0.35
    seconds later.
  - Sidebar rows (thread cards): `Button` named `<thread title>, <project title>` with the Invoke
    pattern and a class starting `group/sidebar-row`; the open thread's class also contains
    `bg-sidebar-row-active`. Cards with a status read `<thread title>, <status>, <project title>`.
    The statuses in T3's client are Working, Goal, Setting up, Waiting (on its own subagents or
    background tasks), Approval, Input, Needs you, Request, Limited, Failed, Woke (from snooze), Done
    (finished and not opened yet), Connecting, Reconnecting, Offline, Pending, and Unsent draft. T3
    has longer names too, such as Pending Approval, but does not use them on these rows.
  - Inside a card, only the raw view has the card's `Text` parts: project, title, then the backend
    name (this PC's name, or a remote such as `dev-vm`). Pinned cards also hold an `Unpin thread`
    button. PR links are `Hyperlink`s holding their number as more `Text`.
  - Remote backends' threads appear in the sidebar but not in this PC's
    `/api/orchestration/shell`.
  - Card icons are not in the UI Automation tree. The project icon is about 18 CSS pixels wide,
    centered 22 CSS pixels in from the card's left edge and level with the project name. The
    provider icon is the same size, 22 CSS pixels in from the right edge and level with the backend
    name. `PrintWindow` with `PW_RENDERFULLCONTENT` renders the window, covered or not, in about
    40 ms.
  - Sidebar sections: `Button` named like `Working 2` or `Settled 695` with ExpandCollapse. A thread
    group's button is named `<group> 2` (or `<group> Pull requests: 1 2` with open PRs) and is
    followed by a `Group actions for <group>` button.
  - Section buttons and thread cards are siblings in one list. Groups come among the inbox cards, and
    the cards of an expanded group are indented under its button. Those cards are shorter: their only
    `Text` parts are the title and the backend, and the project icon is 24 CSS pixels in, level with
    the title. A collapsed section's cards are not in the tree, except the open thread's.
  - T3's server lists a thread's `group`, but only for this PC's threads.
  - The Workflows page hides the sidebar; the `Toggle main sidebar` button has the Toggle pattern and
    reads Off meanwhile. The Workflows page has no key command, sidebar button, or link. The command
    palette (`Ctrl+K`) lists it as a `ListItem` named `Open workflows` while workflows are turned on.
  - Composer model picker: `Button` named `<model>, <level>` (Codex appends ` · Standard` or
    ` · Fast`) with ExpandCollapse. Expanded, it contains a `Group` named `Reasoning` of
    `RadioButton`s (the default is named like `Medium Default`) and a `Fast Mode` group with
    `Standard` and `Fast`. Codex also lists a lowercase `persistent` entry, which agentctrl skips.
- `Ctrl+N` (`chat.new`) opens a modal **Command palette** listing projects to start a thread in.
  While it, or any dialog, is open, Chromium hides the rest of the window from UI Automation: the
  sidebar reads as empty. `Ctrl+Shift+N` (`chat.newLocal`) starts a draft in the current project
  without a dialog, and `Ctrl+Alt+N` (`chat.newWithoutProject`) starts one with no project. All
  apply when the terminal does not have focus.
- A new-thread draft also shows a `Run context: <backend>, <workspace>` button with ExpandCollapse,
  shaped like the model picker; agentctrl skips names with a `Label: ` prefix.
- A thread linked to an issue shows the issue in a panel with an `Issue state, <state>` menu
  button (for example `Issue state, Backlog`), also shaped like the model picker. agentctrl only
  takes a picker inside the composer, whose outer `Group` has `group/composer-surface` in its class.
- T3 has `composer.increaseEffort` and `composer.decreaseEffort` keybinding commands with no default
  keys. They step the level without opening the picker, which agentctrl prefers when the user's
  `keybindings.json` binds both. Keys only reach the foreground window, so each step brings T3 to the
  front. T3's key names accept `f1` through `f24`; SendKeys stops at `F16`.
- `~/.t3/caches/<provider>.json` holds each model's `capabilities.optionDescriptors`; the one labeled
  `Reasoning` lists the levels in picker order, with `isDefault` on the default. The `name` matches
  the model name on the picker button.
- The picker refuses to expand while its previous menu is still closing (`InvalidOperationException`
  for a few hundred milliseconds); the window helper retries.

### Provider reasoning options (for reference)

Stored in each thread's `modelSelection.options`: Codex `reasoningEffort`, Claude `effort`, Pi
`thinking`, OpenCode `variant`. agentctrl matches levels by their labels, so it does not depend on
these names.

## Known limit

The T3 window can show threads from other backends. agentctrl lists only threads from the local
server in `server-runtime.json`; a key for a thread the window is not showing reports
`not-in-sidebar`.

# Controller behavior

These rules resolve the plan's open behavior questions and are part of the public contract.

## Session slots

- All four slots are selected from one global ranking across enabled adapters.
- An optional pin raises a session within its state class; pinning does not allow stale or
  ineligible sessions to displace actionable work indefinitely.
- Explicit input and approval requests are `waiting`.
- Rate limits, transient provider outages, and other external impediments are `blocked`.
- Running work follows waiting and blocked work.
- Completed and non-actionable failed sessions remain eligible for 10 minutes.
- Slot assignments use a short stability window so equal-priority timestamp changes do not churn
  the physical keys.

The default ordering is:

1. Waiting for input or approval.
2. Blocked or failed and still actionable.
3. Running.
4. Recently completed.
5. Recently failed and no longer actionable.

Within a class, pinned sessions sort first and then most recently updated sessions. Sessions beyond
the four top-level keys remain available through the harness folder and `agentctl sessions`.

## Selected context and workspace routing

Pressing or explicitly opening a session stores it as the last selected session. `workspace open`
resolves context in this order:

1. Last pressed session, when it still exists and has a workspace.
2. The most relevant session belonging to the focused harness.
3. The globally top-ranked session.

The target path resolves in this order:

1. Exact worktree path.
2. Session working directory.
3. Repository root.

The selected target is passed to the configured editor launcher, which defaults to `code`.

## Reasoning and execution mode

- Reasoning levels are ordered `low`, `medium`, `high`, `xhigh`.
- The default requested level is `medium`.
- Pressing the reasoning dial always requests `medium`.
- Unsupported levels are rejected or visibly clamped with requested and effective values in the
  result.
- OpenAI execution mode is a separate field and is always `standard`; Fast mode is never enabled.

## Opening sessions

- Pi reopening focuses the existing Windows Terminal tab identified by the live Pi extension. It
  does not resume in a new tab in the first release.
- T3 reopening reveals the existing app and uses T3's own configured jump shortcut when the exact
  thread is addressable by that stable interface.
- Historical or otherwise non-addressable sessions remain visible with `canOpen: false` and an
  explicit degradation reason.

# Controller behavior

## Which threads get keys

The four session keys show **active top-level T3 threads**, the same set T3's sidebar shows outside
its Settled group:

- not settled, snoozed, archived, or deleted;
- not a subagent (child) thread;
- in a project that is not archived.

They are ranked into one list:

1. Waiting: T3 has a pending approval or question, or a plan is ready to implement.
2. Blocked or failed and still actionable: usage limits and provider errors.
3. Running, starting, or queued.
4. Completed but not yet settled.
5. Interrupted or cancelled.
6. Idle.

Within a class, threads pinned in T3 come first, then the most recently updated. Updates inside a
20-second window keep their previous key so the keys do not reshuffle on every timestamp change.
Threads beyond the first four stay available through `agentctl sessions` and T3 itself.

Settling a thread in T3 removes it from the keys; there is no separate agentctl pin.

## Opening a thread

A key press opens the thread the key was showing, using the slot assignment from the last refresh
(up to five seconds old) so a reshuffle cannot redirect the press. The bridge then:

1. Restores and focuses the T3 window.
2. Finds the sidebar row named `<title>, <project>` and clicks it through UI Automation.
3. If the row is hidden in a collapsed group such as **Working**, expands that group, clicks the row,
   and collapses the group again. The **Settled** group is never expanded.

If no row matches, or two rows share the same title and project, the key shows an alert instead of
guessing.

## Workspace routing

Pressing or opening a session records it as the last selected session. `workspace open` uses, in
order, an explicit `--slot`/`--session`, the last selected session, then the top-ranked session. The
thread's worktree wins over the project folder.

## Reasoning dial

The dial acts on the thread the T3 window is showing, through the composer's model picker:

- The picker button is named `<model>, <level>`, for example `Claude Opus 5.5, Medium` or
  `GPT-6.3-Astra, Medium · Standard`. Reading it does not open anything.
- Turning the dial opens the picker, selects the next or previous entry in its **Reasoning** group,
  closes it, and reads the button again to confirm. The levels come from the model itself, so
  Claude's `Max` or a model with only three levels work without configuration.
- Pressing the dial selects the entry T3 marks as the model's **Default**.
- When agentctl changes reasoning and the picker shows **Fast** selected, it switches to
  **Standard**. agentctl never turns Fast on.
- If no composer is visible, or the model has no reasoning levels, the dial shows `Unknown` or `N/A`
  and an alert.

# Controller behavior

## Which threads get keys

The four session keys show **the first four thread cards of one section of T3's sidebar**, top to
bottom. That includes threads on a remote backend (a card whose backend line reads, for example,
`dev-vm`), which this PC's T3 server does not list. The Section dial picks the section:

| Section | Threads |
|---|---|
| Inbox | Every card outside the other sections, pinned ones first. The keys start here |
| Working | T3's **Working** section: running threads that are not pinned or in a group. It is only there while something runs |
| Each thread group | The group's threads, in the order T3 lists the groups |

T3 moves a thread from Working to the top of the inbox when it needs you. Threads under **Snoozed**
and **Settled**, and groups there, never get keys.

T3 leaves the cards of a collapsed section out of its window. Choosing one therefore expands it in T3,
and leaving it collapses it again; a section you had open stays open. A bridge restart forgets which
sections it expanded, so one it had open then stays open. While a group is collapsed,
nothing on the deck shows that one of its threads needs you. When the chosen section is collapsed in
T3 or goes away, the keys return to the inbox. The choice lasts as long as the bridge runs.

The keys are drawn from the cards alone: title, project, backend, pin, and the status word on the
card, which sets the color of the key's top bar. The bridge does not ask T3's server for them,
because the server sends every thread it has on each request:

| Card status | Key state |
|---|---|
| Working, Goal, Setting up, Connecting, Reconnecting, Waiting (on its own subagents or background tasks) | Running |
| Approval, Input, Needs you, Request | Waiting |
| Limited (stopped by a usage limit) | Blocked, drawn like Failed |
| Failed | Failed |
| Done | Completed |
| none, or any other | Idle |

An interrupted or cancelled thread takes whatever status its card shows, or Idle when it shows none.

`agentctrl sessions` still asks the server, so its list has every active thread on this PC with its
provider, state, folders, and T3 thread id. `--slots` returns only the four keys, as the Stream Deck
plugin asks for them.

Each key shows its card's project icon at the top left and provider icon at the top right, cut out
of the card so they sit on the key's black background.

While a dialog is open, such as the project picker T3's `Ctrl+N` shows, T3 hides the rest of its
window from UI Automation, and pages such as Workflows and Settings replace or hide the thread list.
The keys then keep the last cards they read, dimmed together with the Section dial, and light up with
fresh cards within about a second of the list coming back. A session key press closes the dialog with `Esc`, or
brings the list back with T3's sidebar toggle or **Go back** button, before it opens the thread. The
Section dial only alerts until the list is back.

### Without a T3 window

When the sidebar cannot be read, for example while T3 has no window, the keys fall back to this
PC's **active top-level T3 threads**, the same set T3's sidebar shows outside its Settled group:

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
Threads beyond the first four stay available through `agentctrl sessions` and T3 itself.

Settling a thread in T3 removes it from the keys; there is no separate agentctrl pin.

## Opening a thread

A key press opens the thread the key is showing, by an id made from its backend, project, and title,
so a reshuffle cannot redirect the press. Keys ranked without a T3 window use the T3 thread id, which
`agentctrl open-session` also takes. The bridge looks
the id up in the list the keys were drawn from (refreshing it first only when it is more than five
seconds old), and the key's tan open-thread bar moves to it at once. The bridge then:

1. Restores and focuses the T3 window.
2. Finds the sidebar row named `<title>, <project>` (`<title>, Working, <project>` while the thread
   is busy) and clicks it through UI Automation.
3. If the row is hidden in a collapsed section, such as **Working** or a thread group, expands the
   collapsed sections, clicks the row, and collapses them again. The **Settled** section is never expanded.
4. Waits until T3's window title reads `<project> / <title>` and the composer has switched, so a dial
   turn right after the press reaches the opened thread. T3 takes roughly 0.3 to 0.7 seconds to show
   a thread; agentctrl's own part takes a few milliseconds.

If no row matches, or two rows share the same title and project, the key shows an alert instead of
guessing. A thread with the same title in another project does not count as a match. T3 can name a
project after its repository, such as `owner/name`, when it groups several copies of it; the bridge
knows both names.

## Window helper

The bridge keeps one PowerShell UI Automation process (`scripts/windows/t3-ui-host.ps1`) running
for as long as it runs, and starts it as soon as the bridge launches. Starting PowerShell costs about
half a second, and finding elements in T3's window another few hundred milliseconds; the helper does
both once and remembers the window, the composer's picker, and the sidebar. Reads take a few
milliseconds, reading the sidebar cards a few dozen, and actions are limited by how fast T3 redraws.

UI Automation does not expose the icons on a card, so the helper renders T3's window into an image
(this works while other windows cover T3, not while it is minimized), crops each icon from its
place on the card, and makes the card's background transparent. It keeps each card's icons for 15
seconds, so most sidebar reads skip the capture. An icon is cut only while it is fully on screen,
so a card partly scrolled under the sidebar's header or footer can come back without one. The
bridge saves the last project icon seen for each project and backend in `%LOCALAPPDATA%\agentctrl\icons`
and shows it on such a card, also after a restart; a fresh capture replaces it. A request that gets
no answer within eight seconds stops the helper, and the next request starts a fresh one.

## Reasoning dial

The dial acts on the thread the T3 window is showing, through the composer:

- The composer's model picker button is named `<model>, <level>`, for example
  `Claude Opus 5.5, Medium` or `GPT-6.3-Astra, Medium · Standard`. Reading it does not open
  anything, so the dial rereads it every second and follows changes made in T3 itself.
- Each model's levels come from T3's provider caches (`~/.t3/caches/*.json`), the same list the
  picker shows, so Claude's `Max` or a model with only three levels work without configuration.
  A model missing from the caches, such as one on a remote backend, learns its levels from the
  picker on its first turn.
- Turning the dial draws the new level on the dial at once. Turns made meanwhile only move the
  target; only the latest one is applied, so a fast spin becomes one change.
- **With step keys bound** (see [Operations](operations.md#reasoning-without-the-picker)), the bridge
  brings T3 to the front and presses the increase or decrease key once per level, which changes the
  level without opening any menu, in about 0.1 seconds.
- **Otherwise**, or when T3 ignores the keys (for example while its terminal has focus), the bridge
  opens the picker, selects the level in its **Reasoning** group, closes it, and reads the button
  again to confirm, which takes T3 about half a second.
- Pressing the dial selects the model's default level.
- When the picker changes reasoning and shows **Fast** selected, it switches to **Standard**. The
  step keys leave Fast as it is. agentctrl never turns Fast on.
- If no composer is visible, or the model has no reasoning levels, the dial shows `Unknown` or `N/A`
  and an alert.

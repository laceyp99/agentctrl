# Operations

## Stream Deck+ layout

Linking the plugin only makes its actions available in Stream Deck. Place them yourself, so the
rest of your profile is preserved. This layout is a starting point; any key works:

![Stream Deck+ with Launch, Focus, New and the murmur dictation key above four thread keys showing selected, running, waiting and idle states. The rightmost dial shows GPT-6.3-Astra set to Medium.](images/deck.svg)

| Position | Action |
|---|---|
| Key 1 | Launch T3 |
| Key 2 | Focus T3 |
| Key 3 | New Session |
| Key 4 | Open Workflows, or an optional Murmur dictation hotkey (configured separately in Stream Deck) |
| Keys 5-8 | Session Slots 1 to 4 |
| Dials 1-2 | Unassigned |
| Dial 3 | Section |
| Dial 4 | Reasoning |

The deck illustration uses a saved set of thread keys with example status bars.
The plugin draws the session keys and reasoning gauge. Run
`npm run docs:images` redraws them after the artwork changes.

Session keys follow the first four thread cards of the chosen section of T3's sidebar and refresh every
three seconds. They start on the inbox, and stay on the last section you chose
when the deck shows no Section dial; collapsing that section in T3 returns them to the inbox.
Each key is drawn by the plugin on black: the card's project icon (top left) and provider icon (top
right), then two lines of text raised off the bottom edge: the project name, then the thread's
title. A long project name is cut to fit. A title that does not fit scrolls left: it holds for two
seconds, scrolls to its end, holds again, and starts over. Stream Deck's own title settings do not
apply to these keys.

![Three frames of one key whose long title slides left: the start, partway, and the end](images/title-scroll.svg)

A bar across a key's top edge shows the thread's state from a distance. A key shows one color, so
when several apply, the one higher in this list wins:

![Session keys with a red, yellow, tan, green, and blue top bar, an idle key with none, and the Empty and Offline faces](images/session-keys.svg)

| Bar | Meaning |
|---|---|
| Red | Failed or blocked |
| Yellow, flashing | Waiting on you: input, an approval, or a ready plan |
| Tan | T3 is showing this thread |
| Green | Finished a run you have not opened yet, the same rule as the green Completed label on its T3 card; opening the thread clears it |
| Blue | Running |
| None | Idle |

Failed and waiting beat tan because you may be looking at another app. Pinned threads have no color
of their own; they fill the first slots. A slot with no thread shows **Empty**, and every key shows
**Offline** while the plugin cannot reach the bridge.

While T3 hides its thread list, as on its Settings page or a Workflows page opened in T3 itself, the keys and the Section dial
dim and keep the last threads. Pressing a dimmed key still opens its thread.

## Controls

![Each control: a session key, the Focus, New, Launch, and Workflows keys, and the two dials' touch strips](images/controls.svg)

- A session key moves the tan bar to itself at once, opens its thread by clicking the matching card
  in T3's sidebar, then records it as the selected session. T3 shows the thread within about a
  second. The tan bar is the confirmation, except on a failed or waiting thread, which keeps its red
  or yellow bar; a key only flashes an alert when the thread could not be opened.
- Focus T3 brings the existing window forward; Launch T3 starts the app when it is not running.
- New Session focuses T3 and sends `Ctrl+Shift+N`, which starts a thread in the current project.
  T3's `Ctrl+N` opens a project picker instead, and while any dialog like it is open T3 hides its
  sidebar, so the session keys keep showing the last cards they read. Pressing a session key closes
  the dialog first.
- Open Workflows opens T3's Workflows page. T3 has no shortcut for it, so the bridge brings T3 forward
  and picks **Open workflows** in the command palette, which shows for a moment. T3 hides its sidebar on
  that page, so the key shows it again and the session keys stay usable. The key alerts when a
  T3 terminal has focus, which keeps `Ctrl+K` for itself, or when workflows are turned off in T3.
- The Section dial picks the threads the session keys show: the inbox, Working, or one of your thread
  groups. Turning moves the wheel on its touch strip at once, and the keys follow when the dial rests,
  so a spin only opens the last group. Pressing it returns to the inbox. A collapsed group opens in
  T3's sidebar while the keys show it.

![The section dial's strip on Inbox, Working, and a group, dimmed while T3 catches up, fully dimmed while T3 hides its list, and offline](images/section-dial.svg)

- The Reasoning dial steps through the open thread's model levels and shows each new level at once.
  With step keys bound (below), T3 follows in about 0.1 seconds without opening its model picker;
  otherwise the picker flashes open and T3 follows about half a second later. Pressing the dial resets
  to the model's default.
- The dial's touch strip shows the model, the level, and an arc gauge whose needle points at the
  level's place among the model's levels. The gauge is green for light levels (Low, Medium),
  orange for High, red for Extra High and Max, and purple for Ultra and Ultrathink. A level still
  waiting for T3 is dimmed. On T3 pages without a message box, such as Usage, Issues, PRs, and
  Settings, the whole strip dims and keeps the last model and level until the chat is back. For a
  model T3's caches do not list, until the dial has learned its levels, the needle uses T3's usual
  Low to Max span, with Ultra at the top.

![The dial's touch strip in green at Medium, orange at High, red at Max, purple at Ultra, with the level dimmed while T3 catches up, and fully dimmed while T3 shows no chat](images/reasoning-dial.svg)

The Focus, Launch, New, and Workflows keys are black with one accent color each, to
match the session keys. Stream Deck reads the plugin's images and the dial layout when the
app starts, so restart the Stream Deck app after updating the plugin to see changed artwork.

### Reasoning without the picker

T3 can step the reasoning level with two commands that have no keys by default. Bind them in T3's
`~/.t3/userdata/keybindings.json` (T3's Settings also has **Open keybindings.json**) and the dial
uses them instead of opening the model picker:

```json
{ "key": "f13", "command": "composer.increaseEffort", "when": "!terminalFocus" },
{ "key": "f14", "command": "composer.decreaseEffort", "when": "!terminalFocus" }
```

F13 and F14 are not on most keyboards, so they do not collide with typing. Any key T3 accepts works
up to F16, with `mod`, `ctrl`, `shift`, or `alt`. agentctrl reads the file again within ten seconds of
a change.

Keys only reach the window in front, so a dial turn brings T3 to the front. If T3 ignores the keys,
for example while its terminal has focus, that turn falls back to the picker.

See [controller behavior](behavior.md) for the rules.

## Recovery

Start with:

```powershell
agentctrl.cmd doctor --json
agentctrl.cmd sessions --json
```

- **Every key shows `agentctrl Offline`:** run `npm.cmd run build` in the checkout the plugin is
  linked from, so `dist/cli.js` exists. The plugin starts the bridge from there with Stream Deck's
  own Node, so `node` and `agentctrl.cmd` do not need to be on Stream Deck's `PATH`.
- **`AUTH_REQUIRED`:** keep T3 running and run `agentctrl.cmd authorize t3` again.
- **"T3 answered with a web page" or a protocol warning in doctor:** T3 changed its API. Compare
  `doctor`'s `serverVersion` and `protocol` with [discovery](discovery.md).
- **A key alerts with `not-in-sidebar`:** the thread is settled, or the T3 window is showing a
  different backend.
- **The dial shows `Offline`:** the plugin could not reach the bridge. The dial shows a dimmed
  `–` when no T3 page with a message box has been open since the plugin started.

The bridge exits when its compiled CLI changes; the next plugin request starts the new build.

Local files live under `%LOCALAPPDATA%\agentctrl`. `secrets.json` holds the T3 token; do not share
it. `agentctrl.log` records operational metadata only, never prompt text or token values;
at 1 MB it moves to `agentctrl.log.old`, replacing the previous one. `icons`
holds the last project icon seen for each project; deleting it is safe, and the keys fill it again
as the icons show in T3's sidebar.

## Testing a checkout on the deck

`npm.cmd run deck` builds the checkout it runs in, including uncommitted changes, points Stream
Deck's plugin link at it, and restarts the plugin and bridge. It installs npm packages first
when they are missing or the lockfile has changed. The deck keeps its old version when the install or
build fails. Give another checkout's path to switch to that one:

```powershell
npm.cmd run deck
npm.cmd run deck -- C:\path\to\agentctrl
```

Switch back before deleting a worktree the deck runs from; without its files the plugin cannot start.

`streamdeck restart` needs Stream Deck's developer mode. Without it, it reports success and the old
plugin keeps running.

## Testing without the hardware

`npm.cmd run plugin:simulate` builds the bridge and plugin, then plays the Stream Deck app's side
of the plugin protocol. It starts the real plugin bundle, places every action on a simulated
Stream Deck+, and prints what each key and the dial draw. The plugin talks to this checkout's
bridge on a private pipe (`AGENTCTRL_PIPE`), so a bridge already serving the physical deck is not
involved. Both read the same token and slot state under `%LOCALAPPDATA%\agentctrl`.

With no steps it only reads. Steps after `--` run in order, each waiting until the plugin finishes:

```powershell
npm.cmd run plugin:simulate
npm.cmd run plugin:simulate -- press:focus turn:1 turn:-1
npm.cmd run plugin:simulate -- press:slot2 dial-press --verbose
```

| Step | Effect |
|---|---|
| `press:<key>` | Presses `slot1`-`slot4`, `focus`, `launch`, `new`, or `workflows` |
| `turn:<n>` | Turns the Reasoning dial `n` ticks in one event, negative to go down |
| `spin:<n>` | Sends `n` one-tick turns 30 ms apart, like a fast spin |
| `dial-press` | Presses the Reasoning dial |
| `section:<n>` | Turns the Section dial `n` ticks, 30 ms apart |
| `section-press` | Presses the Section dial |
| `wait:<ms>` | Keeps watching, for example to see a poll update |

Presses and turns act on the real T3 window, exactly like the hardware. `--verbose` adds the
plugin's background polls and its own output. `--save-images=<folder>` writes each key image the
plugin sends as `slot1.png` through `slot4.png`. The run exits with code 1 when a key or a dial
alerts, a key shows `Offline`, the plugin crashes, or a step takes longer than 45 seconds.

The simulator cannot show how titles fit on the physical keys; check those on the device.

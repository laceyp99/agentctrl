# agentctrl

`agentctrl` is a local Windows bridge between a Stream Deck+ and **T3 Code Nightly**. It shows your
active T3 threads on four keys, opens the one you press, and turns the reasoning dial for whatever
model the open thread uses (Codex, Claude, Pi, or any other T3 provider). A second dial picks which
threads the keys show: the inbox, Working, or one of your thread groups.

![Stream Deck+ with Launch, Focus, New and the murmur dictation key above four thread keys showing selected, running, waiting and idle states. The third dial shows the Inbox section, and the fourth GPT-6.3-Astra set to Medium.](docs/images/deck.svg)

Every control is pictured in [Operations](docs/operations.md).

The bridge does the T3 work; the Stream Deck plugin is a thin named-pipe client:

```text
Stream Deck plugin -> \\.\pipe\agentctrl -> controller -> T3 window (UI Automation) + T3 server (read)
```

- **Reading** the keys comes from T3's sidebar. The full thread list, and the keys while T3 has no
  window, come from T3's local orchestration API (`/api/orchestration/shell`).
- **Acting** goes through the T3 window: a key press clicks the thread's sidebar row, and the dial
  changes the composer's reasoning level with T3's step keys or its model picker.
  agentctrl never writes to T3's API.

## Requirements

- Windows 11.
- T3 Code Nightly installed per user (`%LOCALAPPDATA%\Programs\t3code\T3 Code (Nightly).exe`).
- Node.js 22 or newer for the bridge, or 22.6 or newer to run the tests.
- Stream Deck 7.1 or newer for the Node 24 plugin runtime.

## Install

From PowerShell in this repository:

```powershell
npm.cmd install
npm.cmd run check
npm.cmd link

agentctrl.cmd authorize t3 --json

npm.cmd install --prefix streamdeck/plugin
npm.cmd run plugin:check
npm.cmd run plugin:link
```

`authorize t3` asks T3 for a token limited to reading and operating threads, stores it in the
agentctrl data directory, and never prints it. `plugin:link` makes the actions available in Stream
Deck without touching your profile. Follow [the operations guide](docs/operations.md) to place them.

## Commands

```text
agentctrl sessions --json [--slots] [--images]
agentctrl session-slot 1 open
agentctrl workflows
agentctrl open-session <t3-thread-id>
agentctrl focus
agentctrl launch
agentctrl new
agentctrl reasoning get|set <level>|up|down|press
agentctrl doctor --json
agentctrl authorize t3
agentctrl serve
```

Every command prints a structured success or failure envelope.

## Configuration and local data

Defaults work without a config file. To change the T3 timeout, copy
[`config.example.json`](config.example.json) to `%LOCALAPPDATA%\agentctrl\config.json`. The same
directory holds controller state, logs, and `secrets.json` (the T3 token).

See [controller behavior](docs/behavior.md), [T3 interface discovery](docs/discovery.md), and
[operations](docs/operations.md) for ranking, routing, limitations, and recovery.

## Development

```powershell
npm.cmd run check
npm.cmd run plugin:check
```

GitHub runs both on every pull request. `npm.cmd run deck` puts the checkout you are in on your
Stream Deck; see [operations](docs/operations.md#testing-a-checkout-on-the-deck).

The root suite covers the T3 client and adapter, ranking, state, the T3 window
helper client, controller commands, and the plugin's pipe client. The plugin check type-checks, bundles, and validates the
Stream Deck manifest.

`npm.cmd run plugin:simulate` runs the real plugin against live T3 without the hardware. See
[Testing without the hardware](docs/operations.md#testing-without-the-hardware).

`npm.cmd run docs:images` redraws the pictures in `docs/images` with the plugin's drawing code
(`streamdeck/plugin/src/drawing.ts`) and made-up demo threads. Run it after changing key or dial
artwork.

## License

MIT; see [LICENSE](LICENSE).

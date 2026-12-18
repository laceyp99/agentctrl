# agentctrl

`agentctrl` is a local Windows bridge between a Stream Deck+ and **T3 Code Nightly**. It shows your
active T3 threads on four keys, opens the one you press, opens its folder in VS Code, and turns the
reasoning dial for whatever model the open thread uses (Codex, Claude, Pi, or any other T3 provider).

![agentctrl on a Stream Deck+: four thread keys with colored status bars, four action keys, and the reasoning gauge](docs/images/deck.svg)

Every control is pictured in [Operations](docs/operations.md).

The bridge does the T3 work; the Stream Deck plugin is a thin named-pipe client:

```text
Stream Deck plugin -> \\.\pipe\agentctrl -> controller -> T3 server (read) + T3 window (UI Automation)
```

- **Reading** comes from T3's local orchestration API (`/api/orchestration/shell`).
- **Acting** goes through the T3 window: a key press clicks the thread's sidebar row, and the dial
  changes the composer's reasoning level with T3's step keys or its model picker.
  agentctrl never writes to T3's API.

## Requirements

- Windows 11, VS Code with `code.cmd` on `PATH`.
- T3 Code Nightly installed per user (`%LOCALAPPDATA%\Programs\t3code\T3 Code (Nightly).exe`).
- Node.js 22 or newer for the bridge.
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
agentctrl sessions --json [--images]
agentctrl session-slot 1 open
agentctrl open-session <t3-thread-id>
agentctrl focus
agentctrl launch
agentctrl new
agentctrl workspace open [--slot 1|--session <t3-thread-id>]
agentctrl reasoning get|set <level>|up|down|press
agentctrl doctor --json
agentctrl authorize t3
agentctrl serve
```

Every command prints a structured success or failure envelope.

## Configuration and local data

Defaults work without a config file. To change the editor or T3 timeout, copy
[`config.example.json`](config.example.json) to `%LOCALAPPDATA%\agentctrl\config.json`. The same
directory holds controller state, logs, and `secrets.json` (the T3 token).

See [controller behavior](docs/behavior.md), [T3 interface discovery](docs/discovery.md), and
[operations](docs/operations.md) for ranking, routing, limitations, and recovery.

## Development

```powershell
npm.cmd run check
npm.cmd run plugin:check
```

The root suite covers the T3 client and adapter, ranking, state, workspace routing, the T3 window
helper client, and controller commands. The plugin check type-checks, bundles, and validates the
Stream Deck manifest.

`npm.cmd run plugin:simulate` runs the real plugin against live T3 without the hardware. See
[Testing without the hardware](docs/operations.md#testing-without-the-hardware).

`npm.cmd run docs:images` redraws the pictures in `docs/images` with the plugin's drawing code
(`streamdeck/plugin/src/drawing.ts`) and made-up demo threads. Run it after changing key or dial
artwork.

## License

MIT; see [LICENSE](LICENSE).

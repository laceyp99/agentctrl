# Stream Deck plugin

The plugin exposes four dynamic session actions, three harness-focus actions, a full T3 launcher,
New Session, Open Workspace, and one Reasoning encoder action. It calls the local `agentctl`
named-pipe bridge and starts `agentctl.cmd serve` when the bridge is not already running.

Build and validate from the repository root:

```powershell
npm.cmd install --prefix streamdeck/plugin
npm.cmd run plugin:check
```

Link the development plugin into Stream Deck:

```powershell
npm.cmd run plugin:link
```

Linking does not install or overwrite a profile. Place the actions using
[`docs/operations.md`](../docs/operations.md), leaving the existing dictation action untouched.

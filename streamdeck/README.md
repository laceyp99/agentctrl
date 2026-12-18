# Stream Deck plugin

The plugin exposes four T3 session keys, Focus T3, Launch T3, New Session, Open Workspace, and one
Reasoning encoder action. It calls the local `agentctrl` named-pipe bridge. When no bridge is running, it starts
`dist/cli.js serve` from the linked checkout with Stream Deck's own Node, so it does not depend on
`PATH`.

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

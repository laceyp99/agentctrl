param(
    # The checkout the deck should run; by default the one this script is in.
    [string]$Checkout = (Join-Path $PSScriptRoot '..\..')
)

# Builds a checkout and makes the Stream Deck run it. Stream Deck loads the plugin through a link in
# its Plugins folder, and the plugin starts the bridge from the checkout that link points into, so
# moving the link and restarting both processes switches everything.
#
# `streamdeck link` refuses to replace a link to another folder, and `streamdeck restart` does
# nothing unless Stream Deck's developer mode is on, although it reports success. Stream Deck
# starts a plugin again when its process ends, so this script ends it.

$ErrorActionPreference = 'Stop'
$PluginId = 'com.patrick.agentctrl'
$Checkout = (Resolve-Path -LiteralPath $Checkout).Path.TrimEnd('\')
$plugin = Join-Path $Checkout "streamdeck\$PluginId.sdPlugin"
$link = Join-Path $env:APPDATA "Elgato\StreamDeck\Plugins\$PluginId.sdPlugin"

function Invoke-Npm {
    & npm.cmd --prefix $args[0] @($args | Select-Object -Skip 1)
    if ($LASTEXITCODE -ne 0) { throw "npm $($args[1..9] -join ' ') failed; the deck was not changed." }
}

function Get-NodeProcess([string]$Text) {
    @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Text) })
}

function Get-Plugin { Get-NodeProcess "\Plugins\$PluginId.sdPlugin\" }

if (-not (Test-Path -LiteralPath $plugin)) { throw "$Checkout is not an agentctrl checkout." }
$existing = Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue
if ($existing -and -not $existing.LinkType) { throw "$link is a real folder, not a link; it was left alone." }

foreach ($package in $Checkout, (Join-Path $Checkout 'streamdeck\plugin')) {
    # npm writes this file at the end of an install, so an older or missing one means the lockfile
    # has changed since, for example after a pull or a branch switch.
    $installed = Get-Item -LiteralPath (Join-Path $package 'node_modules\.package-lock.json') -Force -ErrorAction SilentlyContinue
    $lockfile = Get-Item -LiteralPath (Join-Path $package 'package-lock.json')
    if (-not $installed -or $installed.LastWriteTimeUtc -lt $lockfile.LastWriteTimeUtc) { Invoke-Npm $package ci }
}
Invoke-Npm $Checkout run build
Invoke-Npm $Checkout run plugin:build

$bridge = "$Checkout\dist\cli.js serve"
$oldBridge = if ($existing) { (Split-Path (Split-Path @($existing.Target)[0])) + '\dist\cli.js serve' }
if ($existing) { $existing.Delete() }
[void](New-Item -ItemType Junction -Path $link -Target $plugin)

$running = @(Get-Plugin) + @($oldBridge, $bridge | Where-Object { $_ } | ForEach-Object { Get-NodeProcess $_ })
$running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

if (-not (Get-Process StreamDeck -ErrorAction SilentlyContinue)) {
    Write-Host "Linked $Checkout. Start Stream Deck to use it."
    exit 0
}
$deadline = (Get-Date).AddSeconds(25)
do {
    Start-Sleep -Milliseconds 500
    $ready = (Get-Plugin) -and (Get-NodeProcess $bridge)
} until ($ready -or (Get-Date) -gt $deadline)
if (-not $ready) { throw "Linked $Checkout, but the plugin did not come back. Quit Stream Deck from the tray and open it again." }

$branch = git -C $Checkout branch --show-current
$commit = git -C $Checkout log -1 --format='%h %s'
Write-Host "The deck now runs $Checkout" -ForegroundColor Green
Write-Host "  $(if ($branch) { $branch } else { 'detached' }) at $commit$(if (git -C $Checkout status --porcelain) { ', plus uncommitted changes' })"

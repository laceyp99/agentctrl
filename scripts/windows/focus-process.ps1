param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9._-]+$')]
    [string]$ProcessName
)

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgentctlWindow {
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}
'@

$candidate = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Sort-Object StartTime |
    Select-Object -Last 1

if ($null -eq $candidate) {
    Write-Output 'false'
    exit 3
}

[void][AgentctlWindow]::ShowWindowAsync($candidate.MainWindowHandle, 9)
$focused = [AgentctlWindow]::SetForegroundWindow($candidate.MainWindowHandle)
Write-Output $focused.ToString().ToLowerInvariant()
if (-not $focused) { exit 4 }

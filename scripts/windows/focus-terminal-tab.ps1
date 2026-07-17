param(
    [Parameter(Mandatory = $true)]
    [ValidateLength(1, 160)]
    [string]$Marker
)

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgentctlTerminalWindow {
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}
'@

$terminal = Get-Process -Name WindowsTerminal -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Sort-Object StartTime |
    Select-Object -Last 1

if ($null -eq $terminal) {
    Write-Output 'false'
    exit 3
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($terminal.MainWindowHandle)
$elements = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
)

$match = $null
foreach ($element in $elements) {
    if ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::TabItem -and
        $element.Current.Name.Contains($Marker)) {
        $match = $element
        break
    }
}

if ($null -eq $match) {
    Write-Output 'false'
    exit 3
}

$selection = $match.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
$selection.Select()
[void][AgentctlTerminalWindow]::ShowWindowAsync($terminal.MainWindowHandle, 9)
$focused = [AgentctlTerminalWindow]::SetForegroundWindow($terminal.MainWindowHandle)
Write-Output $focused.ToString().ToLowerInvariant()
if (-not $focused) { exit 4 }

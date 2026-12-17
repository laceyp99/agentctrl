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

$terminalProcessIds = @(Get-Process -Name WindowsTerminal -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty Id)

if ($terminalProcessIds.Count -eq 0) {
    Write-Output 'false'
    exit 3
}

$desktop = [System.Windows.Automation.AutomationElement]::RootElement
$windows = $desktop.FindAll(
    [System.Windows.Automation.TreeScope]::Children,
    [System.Windows.Automation.Condition]::TrueCondition
)
$tabCondition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::TabItem
)

$match = $null
$matchWindow = $null
foreach ($window in $windows) {
    if ($terminalProcessIds -notcontains $window.Current.ProcessId) { continue }
    $elements = $window.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        $tabCondition
    )
    foreach ($element in $elements) {
        if ($element.Current.Name.Contains($Marker)) {
            $match = $element
            $matchWindow = $window
            break
        }
    }
    if ($null -ne $match) { break }
}

if ($null -eq $match -or $null -eq $matchWindow) {
    Write-Output 'false'
    exit 3
}

$selection = $match.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
$selection.Select()
$windowHandle = [IntPtr]$matchWindow.Current.NativeWindowHandle
[void][AgentctlTerminalWindow]::ShowWindowAsync($windowHandle, 9)
$focused = [AgentctlTerminalWindow]::SetForegroundWindow($windowHandle)
Write-Output $focused.ToString().ToLowerInvariant()
if (-not $focused) { exit 4 }

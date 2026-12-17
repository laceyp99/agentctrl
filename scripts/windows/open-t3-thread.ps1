param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9._() -]+$')]
    [string]$ProcessName,
    # Base64 UTF-8 keeps quotes and other title characters out of argument parsing.
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9+/=]+$')]
    [string]$TitleBase64,
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9+/=]+$')]
    [string]$ProjectBase64
)

# Opens a T3 thread by invoking its sidebar row, which T3 names "<title>, <project>".
# Collapsed sidebar groups such as "Working 2" are expanded for the search and
# collapsed again afterwards. The large "Settled" group is never expanded.

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgentctlT3Open {
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);
}
'@

$Title = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TitleBase64))
$Project = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ProjectBase64))
$Automation = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]
$ExpandPattern = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
$Collapsed = [System.Windows.Automation.ExpandCollapseState]::Collapsed
$ButtonCondition = New-Object System.Windows.Automation.PropertyCondition(
    $Automation::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)

function Write-Result([bool]$Opened, [string]$Reason) {
    [PSCustomObject]@{ opened = $Opened; reason = $Reason } | ConvertTo-Json -Compress
}

function Find-Rows([System.Windows.Automation.AutomationElement]$Window) {
    $buttons = @($Window.FindAll($Scope::Descendants, $ButtonCondition))
    $exact = @($buttons | Where-Object { $_.Current.Name -eq "$Title, $Project" })
    if ($exact.Count -gt 0) { return $exact }
    return @($buttons | Where-Object { $_.Current.Name.StartsWith("$Title, ") })
}

$process = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1
if ($null -eq $process) { Write-Result $false 'no-window'; exit 0 }

$handle = [IntPtr]$process.MainWindowHandle
if ([AgentctlT3Open]::IsIconic($handle)) {
    [void][AgentctlT3Open]::ShowWindowAsync($handle, 9)
    Start-Sleep -Milliseconds 150
}
[void][AgentctlT3Open]::SetForegroundWindow($handle)
$window = $Automation::FromHandle($handle)

$rows = Find-Rows $window
$expanded = @()
if ($rows.Count -eq 0) {
    $groups = @($window.FindAll($Scope::Descendants, $ButtonCondition) | Where-Object {
        $_.Current.Name -match '^[A-Z][A-Za-z]+ \d+$' -and $_.Current.Name -notmatch '^Settled ' -and
        (@($_.GetSupportedPatterns() | ForEach-Object { $_.Id }) -contains $ExpandPattern.Id)
    })
    foreach ($group in $groups) {
        $pattern = $group.GetCurrentPattern($ExpandPattern)
        if ($pattern.Current.ExpandCollapseState -eq $Collapsed) {
            $pattern.Expand()
            $expanded += $pattern
        }
    }
    if ($expanded.Count -gt 0) {
        Start-Sleep -Milliseconds 150
        $rows = Find-Rows $window
    }
}

$result = if ($rows.Count -eq 0) { @($false, 'not-in-sidebar') }
    elseif ($rows.Count -gt 1) { @($false, 'ambiguous') }
    else {
        $rows[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        @($true, $null)
    }
foreach ($pattern in $expanded) { $pattern.Collapse() }
Write-Result $result[0] $result[1]

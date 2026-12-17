param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('low', 'medium', 'high', 'xhigh')]
    [string]$Level
)

Add-Type -AssemblyName UIAutomationClient

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgentctlT3ReasoningForeground {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
}
'@

function Get-ForegroundT3Window {
    $foregroundHandle = [AgentctlT3ReasoningForeground]::GetForegroundWindow().ToInt32()
    $t3ProcessIds = @(Get-Process -Name 'T3 Code (Nightly)' -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty Id)
    if ($t3ProcessIds.Count -eq 0) { return $null }
    $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition
    )
    return @($windows | Where-Object {
        $t3ProcessIds -contains $_.Current.ProcessId -and
        $_.Current.NativeWindowHandle -eq $foregroundHandle
    }) | Select-Object -First 1
}

function Find-ReasoningButton([System.Windows.Automation.AutomationElement]$Window) {
    $descendants = $Window.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition
    )
    return @($descendants | Where-Object {
        $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and
        $_.Current.Name -match '^(Low|Medium|High|Extra High|XHigh)\s+[^A-Za-z0-9]+\s+(Standard|Fast(?: \(default\))?)$'
    }) | Select-Object -First 1
}

$window = Get-ForegroundT3Window
if ($null -eq $window) {
    Write-Output 'null'
    exit 0
}
$reasoningButton = Find-ReasoningButton $window
if ($null -eq $reasoningButton) {
    Write-Output 'null'
    exit 0
}

$label = @{
    low = 'Low'
    medium = 'Medium (default)'
    high = 'High'
    xhigh = 'Extra High'
}[$Level]
$expand = $reasoningButton.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
$expand.Expand()
Start-Sleep -Milliseconds 100

$descendants = $window.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
)
$option = @($descendants | Where-Object {
    $_.Current.ControlType.ProgrammaticName -eq 'ControlType.RadioButton' -and
    $_.Current.Name -eq $label
}) | Select-Object -First 1
if ($null -eq $option) { throw "T3 did not expose the '$label' reasoning option." }
$option.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()

for ($attempt = 0; $attempt -lt 10; $attempt++) {
    Start-Sleep -Milliseconds 100
    $updated = Find-ReasoningButton $window
    if ($null -ne $updated) {
        $expected = if ($Level -eq 'xhigh') { '^(Extra High|XHigh)\s+[^A-Za-z0-9]+\s+' } else { "^$([cultureinfo]::InvariantCulture.TextInfo.ToTitleCase($Level))\s+[^A-Za-z0-9]+\s+" }
        if ($updated.Current.Name -match $expected) {
            $parts = $updated.Current.Name -split '\s+[^A-Za-z0-9]+\s+', 2
            [PSCustomObject]@{
                title = 'T3 Code'
                reasoning = $Level
                executionMode = if ($parts[1] -like 'Fast*') { 'fast' } else { 'standard' }
            } | ConvertTo-Json -Compress
            exit 0
        }
    }
}
throw "T3 did not verify '$Level' reasoning in the foreground composer."

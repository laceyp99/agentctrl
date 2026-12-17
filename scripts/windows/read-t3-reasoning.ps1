Add-Type -AssemblyName UIAutomationClient

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgentctlT3Foreground {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
}
'@

function Get-T3ReasoningState {
    $foregroundHandle = [AgentctlT3Foreground]::GetForegroundWindow().ToInt32()
    $t3ProcessIds = @(Get-Process -Name 'T3 Code (Nightly)' -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty Id)
    if ($t3ProcessIds.Count -eq 0) { return $null }

    $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition
    )
    $window = @($windows | Where-Object {
        $t3ProcessIds -contains $_.Current.ProcessId -and
        $_.Current.NativeWindowHandle -eq $foregroundHandle
    }) | Select-Object -First 1
    if ($null -eq $window) { return $null }

    $descendants = $window.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition
    )
    $title = @($descendants | Where-Object {
        $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Text' -and
        $_.Current.ClassName -match 'truncate text-sm font-medium text-foreground' -and
        -not [string]::IsNullOrWhiteSpace($_.Current.Name)
    } | Select-Object -First 1 -ExpandProperty Current).Name
    $reasoningButton = @($descendants | Where-Object {
        $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and
        $_.Current.Name -match '^(Low|Medium|High|Extra High|XHigh)\s+[^A-Za-z0-9]+\s+(Standard|Fast(?: \(default\))?)$'
    }) | Select-Object -First 1
    if ($null -eq $reasoningButton) {
        return [PSCustomObject]@{
            title = if ($title) { $title } else { 'T3 Code' }
            reasoning = $null
            executionMode = $null
        }
    }
    $parts = $reasoningButton.Current.Name -split '\s+[^A-Za-z0-9]+\s+', 2
    $level = switch ($parts[0]) {
        'Low' { 'low' }
        'Medium' { 'medium' }
        'High' { 'high' }
        { $_ -in @('Extra High', 'XHigh') } { 'xhigh' }
        default { throw "Unsupported T3 reasoning label '$($parts[0])'." }
    }
    $executionMode = if ($parts[1] -like 'Fast*') { 'fast' } else { 'standard' }
    return [PSCustomObject]@{
        title = if ($title) { $title } else { 'T3 Code' }
        reasoning = $level
        executionMode = $executionMode
    }
}

$state = Get-T3ReasoningState
if ($null -eq $state) {
    Write-Output 'null'
} else {
    $state | ConvertTo-Json -Compress
}

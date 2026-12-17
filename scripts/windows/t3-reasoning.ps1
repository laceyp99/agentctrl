param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9._() -]+$')]
    [string]$ProcessName,
    [ValidateSet('read', 'up', 'down', 'default')]
    [string]$Action = 'read'
)

# Reads or changes the reasoning level in T3's composer model picker.
# The picker button is named "<model>, <level>"; expanding it shows a
# "Reasoning" radio group listing the levels the current model supports.

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgentctlT3Reasoning {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
}
'@

$Automation = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]
$ExpandPattern = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
$SelectionItemPattern = [System.Windows.Automation.SelectionItemPattern]::Pattern

function New-TypeCondition([System.Windows.Automation.ControlType]$Type) {
    New-Object System.Windows.Automation.PropertyCondition($Automation::ControlTypeProperty, $Type)
}

function Get-T3Windows {
    $processIds = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
    if ($processIds.Count -eq 0) { return @() }
    $foreground = [AgentctlT3Reasoning]::GetForegroundWindow().ToInt64()
    $windows = @($Automation::RootElement.FindAll($Scope::Children, [System.Windows.Automation.Condition]::TrueCondition) |
        Where-Object { $processIds -contains $_.Current.ProcessId -and $_.Current.NativeWindowHandle -ne 0 })
    # Prefer the foreground T3 window when there is more than one.
    return @($windows | Sort-Object @{ Expression = { if ($_.Current.NativeWindowHandle -eq $foreground) { 0 } else { 1 } } })
}

function Find-PickerButton([System.Windows.Automation.AutomationElement]$Window) {
    $buttons = $Window.FindAll($Scope::Descendants, (New-TypeCondition ([System.Windows.Automation.ControlType]::Button)))
    # Claude shows "<model>, <level>"; Codex adds a speed: "<model>, <level> · Standard".
    # The composer is below the sidebar, so the last match is the composer picker.
    return @($buttons | Where-Object {
        $_.Current.Name -match '^.+, [A-Z][A-Za-z]*( [A-Z][A-Za-z]*)?(\s+[^A-Za-z0-9\s]\s+(Standard|Fast))?$' -and
        (@($_.GetSupportedPatterns() | ForEach-Object { $_.Id }) -contains $ExpandPattern.Id)
    }) | Select-Object -Last 1
}

function Split-PickerName([string]$Name) {
    $index = $Name.LastIndexOf(', ')
    $parts = $Name.Substring($index + 2) -split '\s+[^A-Za-z0-9\s]\s+', 2
    $speed = if ($parts.Count -gt 1) { $parts[1].ToLowerInvariant() } else { $null }
    return @{ model = $Name.Substring(0, $index); level = $parts[0]; fastMode = $speed }
}

function Get-RadioGroup([System.Windows.Automation.AutomationElement]$Window, [string]$GroupName) {
    $groups = $Window.FindAll($Scope::Descendants, (New-TypeCondition ([System.Windows.Automation.ControlType]::Group)))
    $group = @($groups | Where-Object { $_.Current.Name -eq $GroupName }) | Select-Object -First 1
    if ($null -eq $group) { return @() }
    return @($group.FindAll($Scope::Descendants, (New-TypeCondition ([System.Windows.Automation.ControlType]::RadioButton))))
}

function Get-OptionLabel([string]$Name) {
    return ($Name -replace '\s+Default$', '')
}

function Write-State($Model, $Level, $Levels, $FastMode) {
    [PSCustomObject]@{ model = $Model; level = $Level; levels = $Levels; fastMode = $FastMode } | ConvertTo-Json -Compress
}

foreach ($window in Get-T3Windows) {
    $picker = Find-PickerButton $window
    if ($null -eq $picker) { continue }
    $current = Split-PickerName $picker.Current.Name
    if ($Action -eq 'read') {
        Write-State $current.model $current.level $null $current.fastMode
        exit 0
    }

    $expand = $picker.GetCurrentPattern($ExpandPattern)
    $expand.Expand()
    try {
        $options = @()
        for ($attempt = 0; $attempt -lt 10 -and $options.Count -eq 0; $attempt++) {
            Start-Sleep -Milliseconds 50
            # Levels are capitalized; Codex also lists a lowercase 'persistent' modifier.
            $options = @(Get-RadioGroup $window 'Reasoning' | Where-Object { $_.Current.Name -cmatch '^[A-Z]' })
        }
        if ($options.Count -eq 0) { $labels = @(); $target = -1 } else {
        $labels = @($options | ForEach-Object { Get-OptionLabel $_.Current.Name })
        $selected = [Array]::FindIndex([object[]]$options, [Predicate[object]]{ param($o) $o.GetCurrentPattern($SelectionItemPattern).Current.IsSelected })
        if ($selected -lt 0) { $selected = [Array]::IndexOf([object[]]$labels, $current.level) }
        $target = switch ($Action) {
            'up' { [Math]::Min($options.Count - 1, [Math]::Max(0, $selected + 1)) }
            'down' { [Math]::Max(0, $selected - 1) }
            'default' {
                $defaultIndex = [Array]::FindIndex([object[]]$options, [Predicate[object]]{ param($o) $o.Current.Name -match '\s+Default$' })
                if ($defaultIndex -ge 0) { $defaultIndex } else { [Math]::Max(0, $selected) }
            }
        }
        if ($target -ne $selected) {
            $options[$target].GetCurrentPattern($SelectionItemPattern).Select()
        }
        }

        # agentctl never leaves Fast mode on when it changes reasoning.
        $fastMode = $null
        $speed = Get-RadioGroup $window 'Fast Mode'
        if ($speed.Count -gt 0) {
            $fast = @($speed | Where-Object { $_.Current.Name -eq 'Fast' }) | Select-Object -First 1
            $standard = @($speed | Where-Object { $_.Current.Name -eq 'Standard' }) | Select-Object -First 1
            if ($null -ne $fast -and $null -ne $standard -and $fast.GetCurrentPattern($SelectionItemPattern).Current.IsSelected) {
                $standard.GetCurrentPattern($SelectionItemPattern).Select()
            }
            $fastMode = 'standard'
        }
    } finally {
        if ($expand.Current.ExpandCollapseState -ne [System.Windows.Automation.ExpandCollapseState]::Collapsed) {
            $expand.Collapse()
        }
    }

    if ($target -lt 0) {
        Write-State $current.model $null @() $null
        exit 0
    }

    # Read back what T3 actually shows instead of trusting the click.
    $wanted = $labels[$target]
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        $updated = Find-PickerButton $window
        if ($null -ne $updated) {
            $state = Split-PickerName $updated.Current.Name
            if ($state.level -eq $wanted) {
                Write-State $state.model $state.level $labels $(if ($state.fastMode) { $state.fastMode } else { $fastMode })
                exit 0
            }
        }
        Start-Sleep -Milliseconds 50
    }
    $state = Split-PickerName (Find-PickerButton $window).Current.Name
    Write-State $state.model $state.level $labels $(if ($state.fastMode) { $state.fastMode } else { $fastMode })
    exit 0
}

Write-Output 'null'

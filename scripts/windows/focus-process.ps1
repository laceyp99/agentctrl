param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9._() -]+$')]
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
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);
}
'@

Add-Type -AssemblyName UIAutomationClient

for ($attempt = 0; $attempt -lt 5; $attempt++) {
    $processIds = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty Id)

    if ($processIds.Count -gt 0) {
        $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
            [System.Windows.Automation.TreeScope]::Children,
            [System.Windows.Automation.Condition]::TrueCondition
        )
        $candidates = @($windows | Where-Object {
            $processIds -contains $_.Current.ProcessId -and $_.Current.NativeWindowHandle -ne 0
        })
        $candidate = $candidates |
            Sort-Object @{ Expression = {
                if ($_.Current.Name.Contains($ProcessName)) { 0 } else { 1 }
            } } |
            Select-Object -First 1

        if ($null -ne $candidate) {
            $windowHandle = [IntPtr]$candidate.Current.NativeWindowHandle
            if ([AgentctlWindow]::IsIconic($windowHandle)) {
                [void][AgentctlWindow]::ShowWindowAsync($windowHandle, 9)
            }
            [void][AgentctlWindow]::SetForegroundWindow($windowHandle)
            Start-Sleep -Milliseconds 100
            if ([AgentctlWindow]::GetForegroundWindow() -eq $windowHandle) {
                Write-Output 'true'
                exit 0
            }
        }
    }

    Start-Sleep -Milliseconds 100
}

Write-Output 'false'
exit 4

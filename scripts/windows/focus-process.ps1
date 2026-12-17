param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9._() -]+$')]
    [string]$ProcessName,
    [ValidatePattern('^[A-Za-z0-9+^%{}()~ -]+$')]
    [string]$Shortcut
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

for ($attempt = 0; $attempt -lt 2; $attempt++) {
    $candidate = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 } |
        Sort-Object @{ Expression = {
            if ($_.MainWindowTitle.Contains($ProcessName)) { 0 } else { 1 }
        } } |
        Select-Object -First 1

    if ($null -ne $candidate) {
        $windowHandle = [IntPtr]$candidate.MainWindowHandle
        if ([AgentctlWindow]::IsIconic($windowHandle)) {
            [void][AgentctlWindow]::ShowWindowAsync($windowHandle, 9)
        }
        [void][AgentctlWindow]::SetForegroundWindow($windowHandle)
        Start-Sleep -Milliseconds 50
        if ([AgentctlWindow]::GetForegroundWindow() -eq $windowHandle) {
            if ($Shortcut) {
                Add-Type -AssemblyName System.Windows.Forms
                [System.Windows.Forms.SendKeys]::SendWait($Shortcut)
            }
            Write-Output 'true'
            exit 0
        }
    }

    Start-Sleep -Milliseconds 50
}

Write-Output 'false'
exit 4

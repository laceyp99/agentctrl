param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9+^%{}()~ -]+$')]
    [string]$Shortcut
)

Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($Shortcut)

param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9._() -]+$')]
    [string]$ProcessName
)

# Long-running UI Automation host for the agentctrl bridge. It reads one JSON request per line on
# stdin and answers with one JSON line on stdout: {"id":1,"ok":true,"data":...}.
# Staying alive skips PowerShell's ~0.5 s startup on every key press and lets it remember the T3
# window and the composer's model picker, so most requests take milliseconds.
#
# T3 names sidebar rows "<title>, <project>" and the composer picker "<model>, <level>"; Codex
# adds a speed: "<model>, <level> · Standard". Expanding the picker shows a "Reasoning" radio
# group with the levels the model supports.
#
# Sidebar cards are Buttons whose class starts with "group/sidebar-row". Their Text children are,
# in order, the project, the thread title, and the backend the thread runs on ("dev-vm" for a
# remote backend). The open thread's card carries "bg-sidebar-row-active". Card icons are drawn
# images that UI Automation does not expose, so they are cropped from a window capture.
#
# The sidebar is one flat list: a section's header ("Working 2", or "<group> 2" followed by a
# "Group actions for <group>" button) comes before its cards. Cards in a group are indented; a card
# level with the headers after a group is back in the inbox. A group's cards are shorter and leave
# out the project, so their Text children are only the title and the backend. The cards of a
# collapsed section are not in the list, except the thread T3 is showing.

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AgentctrlUi {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
# Physical pixels everywhere, so UI Automation rectangles line up with window captures.
[void][AgentctrlUi]::SetProcessDPIAware()
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
public static class AgentctrlIcons {
    // Crops a square from the window capture, scales it, and makes the card's background
    // transparent, so the icon sits cleanly on any key color. Returns a base64 PNG.
    public static string Crop(Bitmap shot, Rectangle source, int size) {
        Color card = shot.GetPixel(source.X, source.Y);
        using (Bitmap icon = new Bitmap(size, size, PixelFormat.Format32bppArgb)) {
            using (Graphics graphics = Graphics.FromImage(icon))
            using (ImageAttributes edges = new ImageAttributes()) {
                graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                edges.SetWrapMode(WrapMode.TileFlipXY);
                graphics.DrawImage(shot, new Rectangle(0, 0, size, size), source.X, source.Y, source.Width, source.Height, GraphicsUnit.Pixel, edges);
            }
            for (int y = 0; y < size; y++) {
                for (int x = 0; x < size; x++) {
                    icon.SetPixel(x, y, Unblend(icon.GetPixel(x, y), card));
                }
            }
            using (MemoryStream stream = new MemoryStream()) {
                icon.Save(stream, ImageFormat.Png);
                return Convert.ToBase64String(stream.ToArray());
            }
        }
    }

    // The least opaque color that, drawn over the card, gives the captured pixel. A small floor
    // drops the card's faint grain texture.
    static Color Unblend(Color pixel, Color card) {
        double alpha = Math.Max(Channel(pixel.R, card.R), Math.Max(Channel(pixel.G, card.G), Channel(pixel.B, card.B)));
        alpha = Math.Min(1, Math.Max(0, (alpha - 0.06) / 0.94));
        if (alpha <= 0) return Color.Transparent;
        return Color.FromArgb((int)Math.Round(alpha * 255), Solve(pixel.R, card.R, alpha), Solve(pixel.G, card.G, alpha), Solve(pixel.B, card.B, alpha));
    }

    static double Channel(int value, int background) {
        if (value > background) return (value - background) / (255.0 - background);
        if (value < background) return (background - value) / (double)background;
        return 0;
    }

    static int Solve(int value, int background, double alpha) {
        return (int)Math.Max(0, Math.Min(255, Math.Round((value - background * (1 - alpha)) / alpha)));
    }
}
'@

$Automation = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]
$ControlType = [System.Windows.Automation.ControlType]
$ExpandPattern = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
$SelectionItemPattern = [System.Windows.Automation.SelectionItemPattern]::Pattern
$InvokePattern = [System.Windows.Automation.InvokePattern]::Pattern
$Collapsed = [System.Windows.Automation.ExpandCollapseState]::Collapsed
# New-thread drafts also show "Run context: <backend>, <workspace>", the same shape; a model name
# never starts with a "Label: " prefix.
$PickerName = '^(?![^,]*: ).+, [A-Z][A-Za-z]*( [A-Z][A-Za-z]*)?(\s+[^A-Za-z0-9\s]\s+(Standard|Fast))?$'

function New-Condition($Property, $Value) {
    New-Object System.Windows.Automation.PropertyCondition($Property, $Value)
}
function New-And($Left, $Right) {
    New-Object System.Windows.Automation.AndCondition($Left, $Right)
}
$ButtonCondition = New-Condition $Automation::ControlTypeProperty $ControlType::Button
$RadioCondition = New-Condition $Automation::ControlTypeProperty $ControlType::RadioButton
$ReasoningGroup = New-And (New-Condition $Automation::ControlTypeProperty $ControlType::Group) (New-Condition $Automation::NameProperty 'Reasoning')
$RawWalker = [System.Windows.Automation.TreeWalker]::RawViewWalker
# Fetches a card's whole subtree in one call; T3 hides the card's Text parts from the control view.
$CardCache = New-Object System.Windows.Automation.CacheRequest
$CardCache.TreeScope = $Scope::Subtree
$CardCache.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition
foreach ($property in @($Automation::NameProperty, $Automation::ClassNameProperty, $Automation::ControlTypeProperty, $Automation::BoundingRectangleProperty)) {
    $CardCache.Add($property)
}
$DialogCondition = New-Condition $Automation::ControlTypeProperty $ControlType::Window
$RowCache = New-Object System.Windows.Automation.CacheRequest
$RowCache.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition
foreach ($property in @($Automation::NameProperty, $Automation::ClassNameProperty, $Automation::ControlTypeProperty, $Automation::BoundingRectangleProperty, [System.Windows.Automation.ExpandCollapsePattern]::ExpandCollapseStateProperty)) {
    $RowCache.Add($property)
}
$GroupActions = 'Group actions for '
$CardStatus = '^(Working|Connecting|Waiting|Pending Approval|Awaiting Input|Plan Ready|Guest Request|Failed|Completed|Done), (.+)$'
$FastModeGroup = New-And (New-Condition $Automation::ControlTypeProperty $ControlType::Group) (New-Condition $Automation::NameProperty 'Fast Mode')

$script:handle = [IntPtr]::Zero
$script:window = $null
$script:picker = $null
$script:rows = @{}
$script:sidebar = $null
# Levels are only visible while the picker is open, so remember them per model once seen.
$script:levelsByModel = @{}
# Key images per card, so most sidebar reads skip the window capture.
$script:cardImages = @{}
# The last cards read, shown again while a dialog or a page such as Workflows hides the sidebar.
$script:lastSidebar = $null
$CardImageMaxAge = [TimeSpan]::FromSeconds(15)

function Get-T3Window {
    if ($null -ne $script:window) {
        try {
            if ([long]$script:window.Current.NativeWindowHandle -eq $script:handle.ToInt64()) { return $script:window }
        } catch { }
        $script:window = $null
        $script:picker = $null
        $script:rows = @{}
        $script:sidebar = $null
        $script:lastSidebar = $null
    }
    $process = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 } |
        Select-Object -First 1
    if ($null -eq $process) { return $null }
    $script:handle = [IntPtr]$process.MainWindowHandle
    $script:window = $Automation::FromHandle($script:handle)
    return $script:window
}

function Set-T3Foreground {
    if ($null -eq (Get-T3Window)) { return $false }
    if ([AgentctrlUi]::IsIconic($script:handle)) {
        [void][AgentctrlUi]::ShowWindowAsync($script:handle, 9)
        Start-Sleep -Milliseconds 100
    }
    for ($attempt = 0; $attempt -lt 3; $attempt++) {
        if ($attempt -eq 1) {
            # Windows only lets the process that received the last input take the foreground.
            # A mouse move of zero distance counts as input and lifts that lock. A key would reach
            # the app in front: Alt opens its menu or shows its shortcut letters.
            [AgentctrlUi]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero)
        }
        [void][AgentctrlUi]::SetForegroundWindow($script:handle)
        if ([AgentctrlUi]::GetForegroundWindow() -eq $script:handle) { return $true }
        Start-Sleep -Milliseconds 30
    }
    return $false
}

function Invoke-Focus($Request) {
    $focused = Set-T3Foreground
    if ($focused -and $Request.shortcut) { [System.Windows.Forms.SendKeys]::SendWait([string]$Request.shortcut) }
    return $focused
}

# Rows are named "<title>, <project>", or "<title>, <status>, <project>" with a status. Only T3's own
# status labels count as one, so "Fix" does not match a thread called "Fix, tests".
function Test-RowName([string]$Name, [string]$Title, [string]$Project) {
    if (-not $Name.StartsWith("$Title, ", [StringComparison]::Ordinal)) { return $false }
    $rest = $Name.Substring($Title.Length + 2)
    return $rest -ceq $Project -or ($rest -cmatch $CardStatus -and $Matches[2] -ceq $Project)
}

function Test-Row($Row, [string]$Title, [string]$Project) {
    try { return Test-RowName $Row.Current.Name $Title $Project } catch { return $false }
}

function Find-Rows([string]$Title, [string]$Project) {
    $key = "$Title|$Project"
    $cached = $script:rows[$key]
    if ($null -ne $cached -and (Test-Row $cached $Title $Project)) { return ,@($cached) }
    $script:rows.Remove($key)
    $found = @(Find-Buttons $script:window $Scope::Descendants | Where-Object { Test-RowName $_.Cached.Name $Title $Project })
    if ($found.Count -eq 1) { $script:rows[$key] = $found[0] }
    return ,$found
}

function Invoke-Open($Request) {
    if ($null -eq (Get-T3Window)) { return @{ opened = $false; reason = 'no-window' } }
    [void](Set-T3Foreground)
    $rows = Find-Rows $Request.title $Request.project
    if ($rows.Count -eq 0) {
        Close-Dialog
        Show-ThreadList
        $rows = Find-Rows $Request.title $Request.project
    }
    $expanded = @()
    try {
        if ($rows.Count -eq 0) {
            # Collapsed sections hide their rows; the large "Settled" section is skipped. All of them
            # are searched at once, so a thread with the same title in another one is not taken for it.
            foreach ($section in @(Get-Sections | Where-Object { -not $_.expanded -and $_.id -ne 'settled' })) {
                $expanded += $section.id
                [void](Set-Section $section.id $true)
            }
            if ($expanded.Count -gt 0) { $rows = Find-Rows $Request.title $Request.project }
        }
        if ($rows.Count -eq 0) { return @{ opened = $false; reason = 'not-in-sidebar' } }
        if ($rows.Count -gt 1) { return @{ opened = $false; reason = 'ambiguous' } }
        $previous = Get-PickerName
        $rows[0].GetCurrentPattern($InvokePattern).Invoke()
        # T3 takes a few hundred milliseconds to show the thread. Its window title becomes
        # "<project> / <title>" when it does, and the composer follows within ~100 ms. Waiting
        # for both means the next dial turn reaches the opened thread, not the previous one.
        # Two threads on the same model and level look identical, hence the short cap.
        $expected = "$($Request.project) / $($Request.title)"
        for ($attempt = 0; $attempt -lt 100 -and $script:window.Current.Name -ne $expected; $attempt++) {
            Start-Sleep -Milliseconds 10
        }
        for ($attempt = 0; $attempt -lt 25 -and $null -ne $previous -and (Get-PickerName) -eq $previous; $attempt++) {
            Start-Sleep -Milliseconds 10
        }
        return @{ opened = $true; reason = $null }
    } finally {
        foreach ($id in $expanded) { [void](Set-Section $id $false) }
    }
}

function Get-Picker {
    if ($null -ne $script:picker) {
        try {
            if ($script:picker.Current.Name -match $PickerName) { return $script:picker }
        } catch { }
        $script:picker = $null
    }
    if ($null -eq (Get-T3Window)) { return $null }
    # Only a button inside the composer counts: T3's issue panel has an "Issue state, <state>" menu
    # button of the same shape.
    $script:picker = @($script:window.FindAll($Scope::Descendants, $ButtonCondition) | Where-Object {
        $_.Current.Name -match $PickerName -and
        (@($_.GetSupportedPatterns() | ForEach-Object { $_.Id }) -contains $ExpandPattern.Id) -and
        (Test-InComposer $_)
    }) | Select-Object -Last 1
    return $script:picker
}

# The composer's outer group carries "group/composer-surface"; the picker sits about eight levels in.
function Test-InComposer($Element) {
    $parent = $RawWalker.GetParent($Element)
    for ($depth = 0; $depth -lt 12 -and $null -ne $parent; $depth++) {
        if (([string]$parent.Current.ClassName).Contains('group/composer-surface')) { return $true }
        $parent = $RawWalker.GetParent($parent)
    }
    return $false
}

function Get-PickerName {
    $picker = Get-Picker
    if ($null -eq $picker) { return $null }
    return $picker.Current.Name
}

function Get-ComposerState([string]$Name) {
    $index = $Name.LastIndexOf(', ')
    $model = $Name.Substring(0, $index)
    $parts = $Name.Substring($index + 2) -split '\s+[^A-Za-z0-9\s]\s+', 2
    $known = $script:levelsByModel[$model]
    return [ordered]@{
        model = $model
        level = $parts[0]
        # The comma keeps a one-level list an array instead of letting PowerShell unwrap it.
        levels = if ($known) { ,$known.levels } else { $null }
        defaultLevel = if ($known) { $known.defaultLevel } else { $null }
        fastMode = if ($parts.Count -gt 1) { $parts[1].ToLowerInvariant() } else { $null }
    }
}

function Add-CardParts($Element, $Card) {
    foreach ($child in $Element.CachedChildren) {
        $cached = $child.Cached
        if ($cached.ControlType -eq $ControlType::Text) {
            $Card.texts.Add($cached)
        } elseif ($cached.ControlType -eq $ControlType::Button) {
            if ($cached.Name -eq 'Unpin thread') { $Card.pinned = $true }
        } elseif ($cached.ControlType -ne $ControlType::Hyperlink) {
            # Hyperlinks hold PR numbers; other groups hold the card's own text.
            Add-CardParts $child $Card
        }
    }
}

# The element whose children are the section headers and thread cards; null on pages that replace the
# list, such as Workflows and Settings, and while a dialog is open.
function Get-ThreadList {
    if ($null -ne $script:sidebar) {
        try { if ($null -ne $RawWalker.GetFirstChild($script:sidebar)) { return $script:sidebar } } catch { }
        $script:sidebar = $null
    }
    $row = Find-Buttons $script:window $Scope::Descendants | Where-Object {
        $_.Cached.ClassName.StartsWith('group/sidebar-row') -or $_.Cached.Name -match '^(Working|Snoozed|Settled) \d+$' -or $_.Cached.Name.StartsWith($GroupActions)
    } | Select-Object -First 1
    # Searching only the list that holds the cards skips the much larger thread view next time.
    if ($null -ne $row) { $script:sidebar = $RawWalker.GetParent($row) }
    return $script:sidebar
}

# The buttons under an element with their RowCache properties. T3 replaces rows as it redraws, and
# one that went away during the search comes back without a name; it is left out.
function Find-Buttons($Element, $In) {
    $active = $RowCache.Activate()
    try { $found = $Element.FindAll($In, $ButtonCondition) } finally { $active.Dispose() }
    return @($found | Where-Object { $null -ne $_.Cached.Name -and $null -ne $_.Cached.ClassName })
}

function New-Section([string]$Id, [string]$Name, $Header) {
    $count = 0
    if ($null -ne $Header -and $Header.Cached.Name -match '(\d+)\D*$') { $count = [int]$Matches[1] }
    return @{
        id = $Id
        name = $Name
        count = $count
        header = $Header
        expanded = $null -eq $Header -or $Header.GetCachedPropertyValue([System.Windows.Automation.ExpandCollapsePattern]::ExpandCollapseStateProperty) -ne $Collapsed
        rows = New-Object System.Collections.Generic.List[object]
    }
}

# The sidebar's sections, each with the cards it shows: the inbox, Working, then the rest in T3's order. Nothing without a thread list.
function Get-Sections {
    $list = Get-ThreadList
    if ($null -eq $list) { return }
    $items = @(Find-Buttons $list $Scope::Children)
    $inbox = New-Section 'inbox' 'Inbox' $null
    $sections = New-Object System.Collections.Generic.List[object]
    $sections.Add($inbox)
    $shelf = $null
    $group = $null
    for ($index = 0; $index -lt $items.Count; $index++) {
        $cached = $items[$index].Cached
        if ($cached.ClassName.StartsWith('group/sidebar-row')) {
            if ($null -ne $group -and $cached.BoundingRectangle.X -le $group.header.Cached.BoundingRectangle.X + 10) { $group = $null }
            $section = if ($null -ne $group) { $group } elseif ($null -ne $shelf) { $shelf } else { $inbox }
            $section.rows.Add($items[$index])
        } elseif ($index + 1 -lt $items.Count -and $items[$index + 1].Cached.Name.StartsWith($GroupActions)) {
            $name = $items[$index + 1].Cached.Name.Substring($GroupActions.Length)
            $id = "group:$name"
            for ($copy = 2; @($sections | Where-Object { $_.id -eq $id }).Count -gt 0; $copy++) { $id = "group:$name#$copy" }
            $group = New-Section $id $name $items[$index]
            # A group under Snoozed or Settled is put away like the threads there.
            if ($null -eq $shelf -or $shelf.id -eq 'working') { $sections.Add($group) }
        } elseif ($cached.Name -match '^(Working|Snoozed|Settled) \d+$') {
            $group = $null
            $shelf = New-Section $Matches[1].ToLowerInvariant() $Matches[1] $items[$index]
            if ($shelf.id -eq 'working') { $sections.Insert(1, $shelf) } else { $sections.Add($shelf) }
        }
    }
    $inbox.count = $inbox.rows.Count
    return $sections.ToArray()
}

# Expands or collapses a section, and waits until T3's list shows it.
function Set-Section([string]$Id, [bool]$Expanded) {
    $changed = $false
    $pressed = [DateTime]::MinValue
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        $section = Get-Sections | Where-Object { $_.id -ceq $Id } | Select-Object -First 1
        if ($null -eq $section) { return @{ found = $false; changed = $changed } }
        if ($section.expanded -eq $Expanded) {
            if (-not $changed -or -not $Expanded -or $section.rows.Count -ge $section.count) { break }
        } elseif ([DateTime]::UtcNow - $pressed -gt [TimeSpan]::FromMilliseconds(300)) {
            $pattern = $section.header.GetCurrentPattern($ExpandPattern)
            # T3 rejects or ignores the call while it still redraws from the last one.
            try {
                if ($Expanded) { $pattern.Expand() } else { $pattern.Collapse() }
                $changed = $true
                $pressed = [DateTime]::UtcNow
            } catch [System.InvalidOperationException] { }
        }
        Start-Sleep -Milliseconds 15
    }
    return @{ found = $true; changed = $changed }
}

function Invoke-Section($Request) {
    if ($null -eq (Get-T3Window)) { return @{ found = $false; changed = $false } }
    return Set-Section $Request.section $Request.expanded
}

# T3 draws the project icon left of the project name and the provider icon at the right end of
# the backend line. Both are about 18 CSS pixels wide and centered 22 CSS pixels in from the card's
# edges, so a 22-pixel square around each center holds the icon and a little of the card. The
# plugin places them at 52 and 34 pixels on a 144-pixel key, so they are scaled to those sizes here.
# A card in a group has its project icon left of the title instead, 24 CSS pixels in.
function New-CardIcons($Shot, $Card, $Visible) {
    $scale = $Shot.scale
    $box = [int][Math]::Round(22 * $scale)
    $project = $Card.texts[0].BoundingRectangle
    $backend = $Card.texts[$Card.backend].BoundingRectangle
    $projectInset = if ($Card.grouped) { 24 } else { 22 }
    $projectSource = New-Object System.Drawing.Rectangle ([int]($Card.rect.X + $projectInset * $scale - $box / 2 - $Shot.left)), ([int]($project.Y + $project.Height / 2 - $box / 2 - $Shot.top)), $box, $box
    $providerSource = New-Object System.Drawing.Rectangle ([int]($Card.rect.Right - 22 * $scale - $box / 2 - $Shot.left)), ([int]($backend.Y + $backend.Height / 2 - $box / 2 - $Shot.top)), $box, $box
    # A card partly scrolled under the sidebar's header or footer would crop something else, so
    # each icon is cut only when it is fully on screen; the bridge remembers project icons.
    $top = [Math]::Max(0, $Visible.Top - $Shot.top)
    $bottom = [Math]::Min($Shot.bitmap.Height, $Visible.Bottom - $Shot.top)
    $crop = {
        param($Source, $Size)
        if ($Source.X -lt 0 -or $Source.Right -gt $Shot.bitmap.Width -or $Source.Y -lt $top -or $Source.Bottom -gt $bottom) { return $null }
        return [AgentctrlIcons]::Crop($Shot.bitmap, $Source, $Size)
    }
    return @{
        project = & $crop $projectSource 52
        provider = & $crop $providerSource 34
    }
}

# Icons are cut out of the card, so hover and the open card's lighter background do not matter.
function Get-CardKey($Card) { return "$($Card.name)|$($Card.texts[$Card.backend].Name)|$($Card.grouped)" }

# Any dialog, such as the project picker Ctrl+N opens, hides the rest of the window from UI
# Automation until it closes.
function Test-Dialog {
    return $null -ne $script:window.FindFirst($Scope::Descendants, $DialogCondition)
}

function Close-Dialog {
    if (-not (Test-Dialog)) { return }
    # Esc goes to the window in front, and the user may have clicked on another one.
    if (-not (Set-T3Foreground)) { return }
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
    for ($attempt = 0; $attempt -lt 30 -and (Test-Dialog); $attempt++) { Start-Sleep -Milliseconds 15 }
}

function Find-Button([string]$Name) {
    return $script:window.FindFirst($Scope::Descendants, (New-And $ButtonCondition (New-Condition $Automation::NameProperty $Name)))
}

# Turns the sidebar on where it is hidden, as T3's Workflows page does. False when it already shows.
function Show-Sidebar {
    $toggle = Find-Button 'Toggle main sidebar'
    if ($null -eq $toggle) { return $false }
    $toggle = $toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    if ($toggle.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off) { return $false }
    $toggle.Toggle()
    return $true
}

# Waits for the list and its last card's text: T3 adds the cards first and fills them in after.
function Wait-ThreadList {
    $deadline = [DateTime]::UtcNow.AddMilliseconds(600)
    do {
        $row = Get-Sections | ForEach-Object { $_.rows } | Select-Object -Last 1
        if ($null -ne $row) {
            $card = @{ texts = New-Object System.Collections.Generic.List[object] }
            try { Add-CardParts $row.GetUpdatedCache($CardCache) $card } catch [System.Windows.Automation.ElementNotAvailableException] { }
            if ($card.texts.Count -ge 2) { return }
        }
        Start-Sleep -Milliseconds 20
    } while ([DateTime]::UtcNow -lt $deadline)
}

# Brings the thread list back. Pages such as Settings put their own menu in the sidebar, and the
# Go back button leaves them.
function Show-ThreadList {
    for ($step = 0; $step -lt 5 -and $null -eq (Get-ThreadList); $step++) {
        if (-not (Show-Sidebar)) {
            $back = Find-Button 'Go back'
            if ($null -eq $back -or -not $back.Current.IsEnabled) { return }
            $back.GetCurrentPattern($InvokePattern).Invoke()
        }
        Wait-ThreadList
    }
}

# T3 has no key or link for its Workflows page, so this picks "Open workflows" in the command
# palette by its exact name. T3 only lists it while workflows are turned on.
function Invoke-OpenWorkflows {
    if (-not (Set-T3Foreground)) { return @{ opened = $false; reason = 'no-window' } }
    Close-Dialog
    # The next dialog to show is taken for the palette, so one that ignores Esc must not be typed into.
    if (Test-Dialog) { return @{ opened = $false; reason = 'no-palette' } }
    # Shown first, so that finding it hidden further down means the page has hidden it.
    [void](Show-Sidebar)
    if (-not (Set-T3Foreground)) { return @{ opened = $false; reason = 'no-window' } }
    [System.Windows.Forms.SendKeys]::SendWait('^k')
    $palette = Wait-Element $DialogCondition
    if ($null -eq $palette) { return @{ opened = $false; reason = 'no-palette' } }
    try {
        # Filled in directly: typed keys would go to another app if the user clicks on it meanwhile.
        $search = Wait-Element (New-Condition $Automation::ControlTypeProperty $ControlType::ComboBox) $palette
        if ($null -eq $search) { return @{ opened = $false; reason = 'no-palette' } }
        $search.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('Open workflows')
        # T3 replaces the entries as it filters them, and a click on one it is about to replace does
        # nothing. Only the palette closing shows that the click counted.
        $workflows = New-And (New-Condition $Automation::ControlTypeProperty $ControlType::ListItem) (New-Condition $Automation::NameProperty 'Open workflows')
        $entry = $null
        for ($attempt = 0; $attempt -lt 3 -and (Test-Dialog); $attempt++) {
            $entry = Wait-Element $workflows $palette
            if ($null -eq $entry) { break }
            try { $entry.GetCurrentPattern($InvokePattern).Invoke() } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
            $deadline = [DateTime]::UtcNow.AddMilliseconds(800)
            while ([DateTime]::UtcNow -lt $deadline -and (Test-Dialog)) { Start-Sleep -Milliseconds 20 }
        }
        if ($null -eq $entry -or (Test-Dialog)) { return @{ opened = $false; reason = 'not-listed' } }
    } finally {
        # An open palette hides the thread list.
        Close-Dialog
    }
    # The page hides the sidebar a moment after it opens. Showing it again keeps the threads in reach
    # and the keys live. It stays shown when the page was open with it already.
    $deadline = [DateTime]::UtcNow.AddMilliseconds(1500)
    do {
        if (Show-Sidebar) { Wait-ThreadList; break }
        Start-Sleep -Milliseconds 20
    } while ([DateTime]::UtcNow -lt $deadline)
    return @{ opened = $true; reason = $null }
}

# Renders the window, covered or not; a minimized window has nothing to render.
function Get-WindowShot {
    if ([AgentctrlUi]::IsIconic($script:handle)) { return $null }
    $bounds = $script:window.Current.BoundingRectangle
    if ($bounds.Width -lt 1 -or $bounds.Height -lt 1) { return $null }
    $bitmap = New-Object System.Drawing.Bitmap ([int]$bounds.Width), ([int]$bounds.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $context = $graphics.GetHdc()
    try { $rendered = [AgentctrlUi]::PrintWindow($script:handle, $context, 2) } finally {
        $graphics.ReleaseHdc($context)
        $graphics.Dispose()
    }
    if (-not $rendered) { $bitmap.Dispose(); return $null }
    return @{ bitmap = $bitmap; left = $bounds.X; top = $bounds.Y; scale = [AgentctrlUi]::GetDpiForWindow($script:handle) / 96.0 }
}

# The sections of T3's sidebar and the first thread cards of one of them, top to bottom.
function Invoke-Sidebar($Request) {
    if ($null -eq (Get-T3Window)) { return $null }
    $sections = @(Get-Sections)
    if ($sections.Count -eq 0) {
        if ($null -eq $script:lastSidebar) { return [ordered]@{ stale = $true; sections = @(); cards = @() } }
        $script:lastSidebar.stale = $true
        return $script:lastSidebar
    }
    $limit = if ($Request.count) { [int]$Request.count } else { 4 }
    $wanted = if ($Request.section) { [string]$Request.section } else { 'inbox' }
    $cards = New-Object System.Collections.Generic.List[object]
    foreach ($row in @($sections | Where-Object { $_.id -ceq $wanted -and $_.expanded } | ForEach-Object { $_.rows })) {
        if ($cards.Count -ge $limit) { break }
        try { $row = $row.GetUpdatedCache($CardCache) } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
        $cached = $row.Cached
        if ($null -eq $cached.Name -or $null -eq $cached.ClassName) { continue }
        $card = @{ name = $cached.Name; rect = $cached.BoundingRectangle; texts = New-Object System.Collections.Generic.List[object]; pinned = $false; active = $cached.ClassName.Contains('bg-sidebar-row-active'); grouped = $wanted.StartsWith('group:') }
        Add-CardParts $row $card
        $card.backend = if ($card.grouped) { $card.texts.Count - 1 } else { 2 }
        if ($card.texts.Count -ge $(if ($card.grouped) { 2 } else { 3 })) { $cards.Add($card) }
    }

    $now = [DateTime]::UtcNow
    foreach ($key in @($script:cardImages.Keys)) {
        if ($now - $script:cardImages[$key].at -gt [TimeSpan]::FromMinutes(5)) { $script:cardImages.Remove($key) }
    }
    $stale = @($cards | Where-Object {
        $cached = $script:cardImages[(Get-CardKey $_)]
        $null -eq $cached -or $now - $cached.at -gt $CardImageMaxAge
    })
    if ($Request.images -and $stale.Count -gt 0) {
        $shot = Get-WindowShot
        if ($null -ne $shot) {
            try {
                $visible = $script:sidebar.Current.BoundingRectangle
                foreach ($card in $stale) {
                    $script:cardImages[(Get-CardKey $card)] = @{ at = $now; data = New-CardIcons $shot $card $visible }
                }
            } finally { $shot.bitmap.Dispose() }
        }
    }

    $result = foreach ($card in $cards) {
        # Cards are named "<title>, <project>", or "<title>, <status>, <project>" with a status.
        if ($card.grouped) {
            $title = $card.texts[0].Name
            $project = if ($card.name.StartsWith("$title, ")) { $card.name.Substring($title.Length + 2) } else { '' }
            $status = if ($project -cmatch $CardStatus) { $Matches[1] } else { $null }
            if ($status) { $project = $Matches[2] }
        } else {
            $project = $card.texts[0].Name
            $title = $card.texts[1].Name
            $middle = $card.name.Length - $title.Length - $project.Length - 4
            $status = if ($middle -gt 0 -and $card.name.StartsWith("$title, ") -and $card.name.EndsWith(", $project")) {
                $card.name.Substring($title.Length + 2, $middle)
            } else { $null }
        }
        $icons = if ($Request.images) { $script:cardImages[(Get-CardKey $card)].data } else { $null }
        [ordered]@{
            title = $title
            project = $project
            environment = $card.texts[$card.backend].Name
            status = $status
            pinned = $card.pinned
            active = $card.active
            projectIcon = if ($null -ne $icons) { $icons.project } else { $null }
            providerIcon = if ($null -ne $icons) { $icons.provider } else { $null }
        }
    }
    $sidebar = [ordered]@{
        stale = $false
        sections = @($sections | Where-Object { $_.id -notin 'snoozed', 'settled' } | ForEach-Object {
            [ordered]@{ id = $_.id; name = $_.name; count = $_.count; expanded = $_.expanded }
        })
        cards = @($result)
    }
    $script:lastSidebar = $sidebar
    return $sidebar
}

function Invoke-ReadReasoning {
    $picker = Get-Picker
    if ($null -eq $picker) { return $null }
    return Get-ComposerState $picker.Current.Name
}

function Wait-Element($Condition, $In = $script:window) {
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        $element = $In.FindFirst($Scope::Descendants, $Condition)
        if ($null -ne $element) { return $element }
        Start-Sleep -Milliseconds 10
    }
    return $null
}

# T3's menu animates. Closing takes about 300 ms, during which the old Reasoning group lingers in
# the tree, and the picker's reported expand state lags by up to that long in both directions.
# Acting on a stale state reopens the menu, so the only signal trusted here is a fresh search for
# the Reasoning group, and Collapse is only retried when T3 rejected the previous call.
function Test-MenuOpen {
    return $null -ne $script:window.FindFirst($Scope::Descendants, $ReasoningGroup)
}

function Wait-MenuClosed {
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if (-not (Test-MenuOpen)) { return $true }
        Start-Sleep -Milliseconds 15
    }
    return $false
}

function Open-Picker($Expand) {
    # A previous menu may still be closing; expanding now would reuse it as it disappears.
    [void](Wait-MenuClosed)
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        try { $Expand.Expand(); break } catch [System.InvalidOperationException] { Start-Sleep -Milliseconds 25 }
    }
    # No group within the wait means the menu did not open or the model has no reasoning levels.
    return Wait-Element $ReasoningGroup
}

# Starts closing the menu without waiting for the animation; Open-Picker waits for it instead, so
# a single change answers as soon as T3 shows the new level.
function Close-Picker($Expand) {
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        try { $Expand.Collapse(); return } catch [System.InvalidOperationException] {
            if (-not (Test-MenuOpen)) { return }
            Start-Sleep -Milliseconds 25
        }
    }
}

function Invoke-SetReasoning($Request) {
    $picker = Get-Picker
    if ($null -eq $picker) { return $null }
    $before = Get-ComposerState $picker.Current.Name
    $expand = $picker.GetCurrentPattern($ExpandPattern)
    $wanted = $null
    try {
        $group = Open-Picker $expand
        # Levels are capitalized; Codex also lists a lowercase 'persistent' modifier.
        $options = if ($null -eq $group) { @() } else {
            @($group.FindAll($Scope::Descendants, $RadioCondition) | Where-Object { $_.Current.Name -cmatch '^[A-Z]' })
        }
        if ($options.Count -gt 0) {
            $names = @($options | ForEach-Object { $_.Current.Name })
            $labels = @($names | ForEach-Object { $_ -replace '\s+Default$', '' })
            $defaultIndex = [Array]::FindIndex([string[]]$names, [Predicate[string]]{ param($name) $name -match '\s+Default$' })
            $script:levelsByModel[$before.model] = @{
                levels = $labels
                defaultLevel = if ($defaultIndex -ge 0) { $labels[$defaultIndex] } else { $null }
            }
            $selected = [Array]::FindIndex([object[]]$options, [Predicate[object]]{ param($option) $option.GetCurrentPattern($SelectionItemPattern).Current.IsSelected })
            if ($selected -lt 0) { $selected = [Array]::IndexOf([string[]]$labels, $before.level) }
            $target = if ($null -ne $Request.level) {
                [Array]::IndexOf([string[]]$labels, [string]$Request.level)
            } elseif ($null -ne $Request.delta) {
                [Math]::Min($options.Count - 1, [Math]::Max(0, $selected + [int]$Request.delta))
            } elseif ($defaultIndex -ge 0) { $defaultIndex } else { [Math]::Max(0, $selected) }
            if ($target -lt 0) { throw "$($before.model) has no '$($Request.level)' level." }
            if ($target -ne $selected) { $options[$target].GetCurrentPattern($SelectionItemPattern).Select() }
            $wanted = $labels[$target]

            # agentctrl never leaves Fast mode on when it changes reasoning.
            $speed = $script:window.FindFirst($Scope::Descendants, $FastModeGroup)
            if ($null -ne $speed) {
                $fast = $speed.FindFirst($Scope::Descendants, (New-And $RadioCondition (New-Condition $Automation::NameProperty 'Fast')))
                $standard = $speed.FindFirst($Scope::Descendants, (New-And $RadioCondition (New-Condition $Automation::NameProperty 'Standard')))
                if ($null -ne $fast -and $null -ne $standard -and $fast.GetCurrentPattern($SelectionItemPattern).Current.IsSelected) {
                    $standard.GetCurrentPattern($SelectionItemPattern).Select()
                }
            }
        }
    } finally {
        Close-Picker $expand
    }

    # Read back what T3 shows instead of trusting the click.
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        $after = Invoke-ReadReasoning
        if ($null -eq $wanted -or ($null -ne $after -and $after.level -eq $wanted)) { break }
        Start-Sleep -Milliseconds 10
    }
    if ($null -ne $after -and $null -eq $wanted) { $after.level = $null }
    return [ordered]@{ before = $before; after = $after }
}

# Steps the level with T3's composer.increaseEffort or composer.decreaseEffort key, which changes it
# without opening the picker. Keys only reach the foreground window, so T3 comes to the front first.
# 'after' stays at the old level when T3 ignored the key; the caller then falls back to the picker.
function Invoke-StepReasoning($Request) {
    $picker = Get-Picker
    if ($null -eq $picker) { return $null }
    $before = Get-ComposerState $picker.Current.Name
    if (-not (Set-T3Foreground)) { return [ordered]@{ before = $before; after = $before } }
    for ($step = 0; $step -lt [int]$Request.count; $step++) {
        [System.Windows.Forms.SendKeys]::SendWait([string]$Request.keys)
    }
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        $after = Invoke-ReadReasoning
        if ($null -ne $after -and $after.level -eq [string]$Request.expected) { break }
        Start-Sleep -Milliseconds 10
    }
    return [ordered]@{ before = $before; after = $after }
}

[Console]::Out.WriteLine('{"ready":true}')
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim().Length -eq 0) { continue }
    $id = $null
    try {
        $request = $line | ConvertFrom-Json
        $id = $request.id
        $data = switch ([string]$request.op) {
            'ping' { $true }
            'focus' { Invoke-Focus $request }
            'open' { Invoke-Open $request }
            'read-reasoning' { Invoke-ReadReasoning }
            'sidebar' { Invoke-Sidebar $request }
            'section' { Invoke-Section $request }
            'open-workflows' { Invoke-OpenWorkflows }
            'set-reasoning' { Invoke-SetReasoning $request }
            'step-reasoning' { Invoke-StepReasoning $request }
            default { throw "Unknown request '$($request.op)'." }
        }
        $response = [ordered]@{ id = $id; ok = $true; data = $data }
    } catch {
        # A failed request may leave stale element references behind; find them again next time.
        $script:window = $null
        $script:picker = $null
        $script:rows = @{}
        $script:sidebar = $null
        $response = [ordered]@{ id = $id; ok = $false; error = $_.Exception.Message }
    }
    [Console]::Out.WriteLine(($response | ConvertTo-Json -Compress -Depth 6))
}

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AppWindow,
  BrowserPage,
  BrowserTab,
  PageAction,
  ForegroundWindow,
  MicEntry,
  TabSwitch,
  WindowAction,
  WindowActionResult,
  WindowInspector,
  MediaSession,
} from './inspector';

/**
 * One PowerShell process stays running and answers each request with one line
 * of JSON. Starting PowerShell and compiling the user32 bindings took most of a
 * second, and used to happen on every lookup (twice per screen capture).
 */
export const SERVER_SCRIPT = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class LylaFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
// Real keystrokes: browsers ignore text set through UI Automation. Unicode input types any character as-is.
public static class LylaKeys {
  [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KI ki; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  static INPUT Make(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.ki.vk = vk; i.ki.scan = scan; i.ki.flags = flags; return i; }
  static void Send(params INPUT[] inputs) { SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))); }
  public static void Text(string s) { foreach (char c in s) Send(Make(0, c, 4), Make(0, c, 6)); }
  public static void Key(ushort vk) { Send(Make(vk, 0, 0), Make(vk, 0, 2)); }
  public static void Ctrl(ushort vk) { Send(Make(0x11, 0, 0), Make(vk, 0, 0), Make(vk, 0, 2), Make(0x11, 0, 2)); }
}
"@
function Get-LylaForeground {
  $h = [LylaFg]::GetForegroundWindow()
  if ($h -eq [IntPtr]::Zero) { return '{}' }
  $sb = New-Object System.Text.StringBuilder 2048
  [void][LylaFg]::GetWindowText($h, $sb, 2048)
  [uint32]$procId = 0
  [void][LylaFg]::GetWindowThreadProcessId($h, [ref]$procId)
  $r = New-Object LylaFg+RECT
  [void][LylaFg]::GetWindowRect($h, [ref]$r)
  $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
  $path = $null
  if ($proc) {
    try { $path = $proc.Path } catch { $path = $null }
  }
  $payload = @{
    title = $sb.ToString()
    processName = if ($proc) { $proc.ProcessName } else { '' }
    processId = [int]$procId
    exePath = $path
    bounds = @{
      x = $r.Left
      y = $r.Top
      width = [Math]::Max(0, $r.Right - $r.Left)
      height = [Math]::Max(0, $r.Bottom - $r.Top)
    }
  }
  return ($payload | ConvertTo-Json -Compress)
}
# Apps that used the microphone; LastUsedTimeStop is 0 while one still has it open.
function Get-LylaMic {
  $base = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'
  $items = @()
  foreach ($root in @($base, "$base\\NonPackaged")) {
    Get-ChildItem -Path $root -ErrorAction SilentlyContinue | ForEach-Object {
      $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
      if ($p -and $null -ne $p.LastUsedTimeStart) {
        $items += @{ app = $_.PSChildName; start = [int64]$p.LastUsedTimeStart; stop = [int64]$p.LastUsedTimeStop }
      }
    }
  }
  return (ConvertTo-Json -Compress -InputObject @($items))
}
# Browser tabs through UI Automation, the accessibility layer screen readers use; loaded on first use.
$LylaBrowsers = @('firefox', 'chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'librewolf', 'waterfox', 'zen', 'floorp', 'chromium', 'thorium')
function Get-LylaBrowserWindows {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $A = [System.Windows.Automation.AutomationElement]
  foreach ($w in $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    $p = Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue
    if ($p -and $LylaBrowsers -contains $p.ProcessName.ToLower()) { [pscustomobject]@{ win = $w; browser = $p.ProcessName } }
  }
}
function Get-LylaTabsIn($w) {
  $CT = [System.Windows.Automation.ControlType]
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $CT::TabItem)
  foreach ($t in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
    # Tabs inside a web page (YouTube's filter chips, GitHub's page tabs) sit under a Document; the browser's own don't.
    $p = $walker.GetParent($t)
    $inPage = $false
    while ($p -and -not $p.Equals($w)) {
      if ($p.Current.ControlType -eq $CT::Document) { $inPage = $true; break }
      $p = $walker.GetParent($p)
    }
    if (-not $inPage) { $t }
  }
}
function Test-LylaSelected($t) {
  try { return $t.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch { return $false }
}
function Get-LylaTabs {
  $items = @()
  foreach ($bw in Get-LylaBrowserWindows) {
    foreach ($t in Get-LylaTabsIn $bw.win) {
      $items += @{ window = [int64]$bw.win.Current.NativeWindowHandle; browser = $bw.browser; title = $t.Current.Name; selected = (Test-LylaSelected $t) }
    }
  }
  return (ConvertTo-Json -Compress -InputObject @($items))
}
function Select-LylaTab($req) {
  foreach ($bw in Get-LylaBrowserWindows) {
    if ([int64]$bw.win.Current.NativeWindowHandle -ne [int64]$req.window) { continue }
    $tabs = @(Get-LylaTabsIn $bw.win)
    $prev = $tabs | Where-Object { Test-LylaSelected $_ } | Select-Object -First 1
    $tab = $tabs | Where-Object { $_.Current.Name -eq $req.title } | Select-Object -First 1
    if (-not $tab) { return '{"ok":false,"error":"That tab is no longer open."}' }
    $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
    $previous = if ($prev) { $prev.Current.Name } else { $null }
    return (@{ ok = $true; previous = $previous; front = (Show-LylaWindow $bw.win) } | ConvertTo-Json -Compress)
  }
  return '{"ok":false,"error":"That browser window is closed."}'
}
# Brings a window forward; true when Windows let it.
function Show-LylaWindow($w) {
  $h = [IntPtr]$w.Current.NativeWindowHandle
  if ([LylaFg]::IsIconic($h)) { [void][LylaFg]::ShowWindow($h, 9) }
  try { $w.SetFocus() } catch {}
  if ([LylaFg]::GetForegroundWindow() -ne $h) { [void][LylaFg]::SetForegroundWindow($h) }
  return ([LylaFg]::GetForegroundWindow() -eq $h)
}
function Close-LylaTab($req) {
  foreach ($bw in Get-LylaBrowserWindows) {
    if ([int64]$bw.win.Current.NativeWindowHandle -ne [int64]$req.window) { continue }
    $tab = Get-LylaTabsIn $bw.win | Where-Object { $_.Current.Name -eq $req.title } | Select-Object -First 1
    if (-not $tab) { return '{"ok":false,"error":"That tab is no longer open."}' }
    $btn = $tab.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.Name -like '*close*' } | Select-Object -First 1
    if (-not $btn) { return '{"ok":false,"error":"That tab has no close button I can press."}' }
    $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    return '{"ok":true}'
  }
  return '{"ok":false,"error":"That browser window is closed."}'
}
# The page showing in the frontmost browser window. Every tab's page is in the tree; only the showing one is on screen.
function Get-LylaPage {
  $bw = Get-LylaBrowserWindows | Select-Object -First 1
  if (-not $bw) { return $null }
  $A = [System.Windows.Automation.AutomationElement]
  $docCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
  $doc = $bw.win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $docCond) | Where-Object { -not $_.Current.IsOffscreen } | Select-Object -First 1
  if (-not $doc) { return $null }
  return [pscustomobject]@{ win = $bw.win; browser = $bw.browser; doc = $doc }
}
$LylaRoles = @{ Hyperlink = 'link'; Button = 'button'; Edit = 'field'; ComboBox = 'combo box'; CheckBox = 'checkbox'; RadioButton = 'radio button'; MenuItem = 'menu item'; TabItem = 'tab' }
# Controls in page order, read in one round trip; an index means the same control while the page doesn't change.
function Get-LylaControls($doc) {
  $A = [System.Windows.Automation.AutomationElement]
  $conds = $LylaRoles.Keys | ForEach-Object { New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::$_) }
  $cache = New-Object System.Windows.Automation.CacheRequest
  foreach ($prop in @($A::NameProperty, $A::ControlTypeProperty, $A::IsOffscreenProperty, $A::IsPasswordProperty)) { $cache.Add($prop) }
  $cache.Push()
  try { return @($doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.OrCondition($conds)))) } finally { $cache.Pop() }
}
function Read-LylaPage {
  $page = Get-LylaPage
  if (-not $page) { return '{"ok":false,"error":"No browser page is showing."}' }
  $items = @()
  $i = 0
  foreach ($e in Get-LylaControls $page.doc) {
    $c = $e.Cached
    $name = $c.Name
    if ($name.Length -gt 100) { $name = $name.Substring(0, 100) }
    $items += @{ i = $i; role = $LylaRoles[$c.ControlType.ProgrammaticName.Replace('ControlType.', '')]; name = $name; offscreen = $c.IsOffscreen; password = $c.IsPassword }
    $i++
  }
  return (ConvertTo-Json -Compress -Depth 4 -InputObject @{ ok = $true; window = [int64]$page.win.Current.NativeWindowHandle; browser = $page.browser; title = $page.doc.Current.Name; elements = @($items) })
}
function Invoke-LylaPage($req) {
  $page = Get-LylaPage
  if (-not $page -or [int64]$page.win.Current.NativeWindowHandle -ne [int64]$req.window) { return '{"ok":false,"error":"The browser page changed; read it again."}' }
  $h = [IntPtr]$page.win.Current.NativeWindowHandle
  $keys = @{ down = 0x22; up = 0x21; top = 0x24; bottom = 0x23 }
  if ($req.action -eq 'scroll') {
    if (-not (Show-LylaWindow $page.win)) { return '{"ok":false,"error":"Windows kept the browser behind another app, so I could not scroll it."}' }
    try { $page.doc.SetFocus() } catch {}
    # Keys go to whatever has focus, so check it's still the browser.
    if ([LylaFg]::GetForegroundWindow() -ne $h) { return '{"ok":false,"error":"Another app took focus."}' }
    [LylaKeys]::Key($keys[[string]$req.direction])
    return '{"ok":true}'
  }
  $all = Get-LylaControls $page.doc
  $el = if ([int]$req.index -lt $all.Count) { $all[[int]$req.index] } else { $null }
  if (-not $el -or $el.Cached.Name.Substring(0, [Math]::Min(100, $el.Cached.Name.Length)) -ne $req.name) { return '{"ok":false,"error":"The page changed; read it again."}' }
  switch ($req.action) {
    'scrollto' { $el.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() }
    'click' {
      $pattern = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke() }
      elseif ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $pattern.Toggle() }
      elseif ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select() }
      elseif ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
        if ($pattern.Current.ExpandCollapseState -eq 'Expanded') { $pattern.Collapse() } else { $pattern.Expand() }
      } else { return '{"ok":false,"error":"That control can not be clicked from here."}' }
    }
    'type' {
      if ($el.Cached.IsPassword) { return '{"ok":false,"error":"I never type into password fields."}' }
      if (-not (Show-LylaWindow $page.win)) { return '{"ok":false,"error":"Windows kept the browser behind another app, so I did not type."}' }
      $el.SetFocus()
      Start-Sleep -Milliseconds 150
      # Some sites swap the field for a new one on focus (Wikipedia's search), so any text box with focus will do.
      $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
      $textBox = $focused -and ($focused.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -or $focused.Current.ControlType -eq [System.Windows.Automation.ControlType]::ComboBox)
      if ([LylaFg]::GetForegroundWindow() -ne $h -or -not ($el.Current.HasKeyboardFocus -or $textBox)) { return '{"ok":false,"error":"The field did not take focus, so I did not type."}' }
      if ($focused.Current.IsPassword) { return '{"ok":false,"error":"I never type into password fields."}' }
      [LylaKeys]::Ctrl(0x41)
      [LylaKeys]::Text([string]$req.text)
      if ($req.submit) { [LylaKeys]::Key(0x0D) }
    }
    default { return '{"ok":false,"error":"Unknown page action."}' }
  }
  return '{"ok":true}'
}
# The taskbar and desktop are windows too; they're never offered.
$LylaShellClasses = @('Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Progman', 'WorkerW')
function Get-LylaWindows {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $A = [System.Windows.Automation.AutomationElement]
  $items = @()
  foreach ($w in $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    $c = $w.Current
    if (-not $c.Name -or $LylaShellClasses -contains $c.ClassName) { continue }
    $h = [IntPtr]$c.NativeWindowHandle
    if ($h -eq [IntPtr]::Zero -or -not [LylaFg]::IsWindowVisible($h)) { continue }
    $p = Get-Process -Id $c.ProcessId -ErrorAction SilentlyContinue
    $items += @{ window = [int64]$c.NativeWindowHandle; process = if ($p) { $p.ProcessName } else { '' }; processId = [int]$c.ProcessId; title = $c.Name; minimized = [LylaFg]::IsIconic($h) }
  }
  return (ConvertTo-Json -Compress -InputObject @($items))
}
# Windows' now-playing sessions, through WinRT. The manager is made once and kept.
$script:LylaMedia = $null
function Wait-LylaOp($op, [type]$t) {
  $task = $script:LylaAsTask.MakeGenericMethod($t).Invoke($null, @($op))
  if (-not $task.Wait(3000)) { return $null }
  return $task.Result
}
function Get-LylaMedia {
  if (-not $script:LylaMedia) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
    $script:LylaAsTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' } | Select-Object -First 1
    $script:LylaMedia = Wait-LylaOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    if (-not $script:LylaMedia) { return 'null' }
  }
  $items = @()
  foreach ($s in $script:LylaMedia.GetSessions()) {
    $p = Wait-LylaOp ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $items += @{ app = $s.SourceAppUserModelId; playing = ($s.GetPlaybackInfo().PlaybackStatus -eq 'Playing'); title = if ($p) { $p.Title } else { '' }; artist = if ($p) { $p.Artist } else { '' } }
  }
  return (ConvertTo-Json -Compress -InputObject @($items))
}
function Set-LylaWindow($req) {
  $h = [IntPtr][int64]$req.window
  if (-not [LylaFg]::IsWindow($h)) { return '{"ok":false,"error":"That window is already gone."}' }
  switch ($req.action) {
    'minimize' { [void][LylaFg]::ShowWindow($h, 6) }
    'restore' { [void][LylaFg]::ShowWindow($h, 9); [void][LylaFg]::SetForegroundWindow($h) }
    # WM_CLOSE, the same as clicking X: the app can still ask to save. Nothing is force-quit.
    'close' { [void][LylaFg]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
    default { return '{"ok":false,"error":"Unknown window action."}' }
  }
  return '{"ok":true}'
}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq 'mic') {
    try { $out = Get-LylaMic } catch { $out = 'null' }
  } elseif ($line -eq 'media') {
    try { $out = Get-LylaMedia } catch { $out = 'null' }
  } elseif ($line -eq 'windows') {
    try { $out = Get-LylaWindows } catch { $out = 'null' }
  } elseif ($line.StartsWith('window ')) {
    try { $out = Set-LylaWindow ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(7))) | ConvertFrom-Json) } catch { $out = 'null' }
  } elseif ($line -eq 'page') {
    try { $out = Read-LylaPage } catch { $out = 'null' }
  } elseif ($line.StartsWith('pageact ')) {
    try { $out = Invoke-LylaPage ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(8))) | ConvertFrom-Json) } catch { $out = 'null' }
  } elseif ($line.StartsWith('closetab ')) {
    try { $out = Close-LylaTab ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(9))) | ConvertFrom-Json) } catch { $out = 'null' }
  } elseif ($line -eq 'tabs') {
    try { $out = Get-LylaTabs } catch { $out = 'null' }
  } elseif ($line.StartsWith('select ')) {
    # The request is base64 JSON, so a tab title can't break the one-line protocol.
    try { $out = Select-LylaTab ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(7))) | ConvertFrom-Json) } catch { $out = 'null' }
  } else {
    try { $out = Get-LylaForeground } catch { $out = '{}' }
  }
  [Console]::Out.WriteLine($out)
  [Console]::Out.Flush()
}
`.trim();

/** The first request also waits for PowerShell to start and compile the bindings. */
const REQUEST_TIMEOUT_MS = 10_000;

export class WindowsWindowInspector implements WindowInspector {
  readonly id = 'windows-user32';
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending: ((line: string | null) => void) | null = null;
  private buffer = '';
  private queue: Promise<unknown> = Promise.resolve();

  async getForegroundWindow(): Promise<ForegroundWindow | null> {
    return parseForegroundWindow(await this.enqueue('fg'));
  }

  async getMicrophoneUsers(): Promise<MicEntry[] | null> {
    return parseMicEntries(await this.enqueue('mic'));
  }

  async listBrowserTabs(): Promise<BrowserTab[] | null> {
    return parseBrowserTabs(await this.enqueue('tabs'));
  }

  async selectBrowserTab(tab: BrowserTab): Promise<TabSwitch | null> {
    const request = Buffer.from(JSON.stringify({ window: tab.window, title: tab.title }), 'utf8').toString('base64');
    return parseTabSwitch(await this.enqueue(`select ${request}`));
  }

  async getNowPlaying(): Promise<MediaSession[] | null> {
    return parseMediaSessions(await this.enqueue('media'));
  }

  async listWindows(): Promise<AppWindow[] | null> {
    return parseAppWindows(await this.enqueue('windows'));
  }

  async setWindow(window: number, action: WindowAction): Promise<WindowActionResult | null> {
    const request = Buffer.from(JSON.stringify({ window, action }), 'utf8').toString('base64');
    return parseWindowAction(await this.enqueue(`window ${request}`));
  }

  async closeBrowserTab(tab: BrowserTab): Promise<WindowActionResult | null> {
    return parseWindowAction(await this.enqueue(`closetab ${encode({ window: tab.window, title: tab.title })}`));
  }

  async readPage(): Promise<BrowserPage | { error: string } | null> {
    return parseBrowserPage(await this.enqueue('page'));
  }

  async actOnPage(action: PageAction): Promise<WindowActionResult | null> {
    return parseWindowAction(await this.enqueue(`pageact ${encode(action)}`));
  }

  private enqueue(command: string): Promise<string | null> {
    // One request at a time: answers come back in order on a single stream.
    const run = this.queue.then(() => this.request(command));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Stop the helper process. The next request starts a new one. */
  dispose(): void {
    const child = this.child;
    this.child = null;
    this.answer(null);
    child?.kill();
  }

  private async request(command: string): Promise<string | null> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.ensureChild();
    } catch {
      return null;
    }
    const line = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        // A stuck helper is replaced rather than waited on.
        this.dispose();
      }, REQUEST_TIMEOUT_MS);
      this.pending = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      child.stdin.write(`${command}\n`, (error) => {
        if (error) this.dispose();
      });
    });
    return line;
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    // From a file: encoded on the command line, the script is past Windows' 32,767-character limit.
    const script = path.join(os.tmpdir(), `lyla-window-helper-${process.pid}.ps1`);
    writeFileSync(script, SERVER_SCRIPT, 'utf8');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      windowsHide: true,
    });
    this.child = child;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let newline = this.buffer.indexOf('\n');
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line) this.answer(line);
        newline = this.buffer.indexOf('\n');
      }
    });
    child.stderr.resume();
    const ended = () => {
      if (this.child === child) {
        this.child = null;
        this.answer(null);
      }
    };
    child.on('exit', ended);
    child.on('error', ended);
    return child;
  }

  private answer(line: string | null): void {
    const pending = this.pending;
    this.pending = null;
    pending?.(line);
  }
}

export function parseForegroundWindow(raw: string | null): ForegroundWindow | null {
  if (!raw || raw === '{}') return null;
  try {
    const parsed = JSON.parse(raw) as {
      title?: string;
      processName?: string;
      processId?: number;
      exePath?: string | null;
      bounds?: { x?: number; y?: number; width?: number; height?: number };
    };
    return {
      title: (parsed.title ?? '').trim(),
      processName: (parsed.processName ?? '').trim(),
      processId: parsed.processId ?? null,
      exePath: parsed.exePath ?? null,
      bounds: parsed.bounds
        ? {
            x: parsed.bounds.x ?? 0,
            y: parsed.bounds.y ?? 0,
            width: parsed.bounds.width ?? 0,
            height: parsed.bounds.height ?? 0,
          }
        : null,
    };
  } catch {
    return null;
  }
}

export function parseMicEntries(raw: string | null): MicEntry[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
      .map((e) => ({ app: String(e.app ?? ''), start: Number(e.start) || 0, stop: Number(e.stop) || 0 }));
  } catch {
    return null;
  }
}

export function parseBrowserTabs(raw: string | null): BrowserTab[] | null {
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
      .map((e) => ({ window: Number(e.window) || 0, browser: String(e.browser ?? ''), title: String(e.title ?? '').trim(), selected: e.selected === true }))
      .filter((t) => t.window && t.title);
  } catch {
    return null;
  }
}

export function parseTabSwitch(raw: string | null): TabSwitch | null {
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw) as { ok?: boolean; error?: string; previous?: string | null; front?: boolean };
    if (parsed.ok === true) return { ok: true, previous: parsed.previous ?? null, front: parsed.front === true };
    return { ok: false, error: String(parsed.error ?? 'The tab could not be switched.') };
  } catch {
    return null;
  }
}

export function parseAppWindows(raw: string | null): AppWindow[] | null {
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
      .map((e) => ({
        window: Number(e.window) || 0,
        process: String(e.process ?? ''),
        processId: Number(e.processId) || 0,
        title: String(e.title ?? '').trim(),
        minimized: e.minimized === true,
      }))
      .filter((w) => w.window && w.title);
  } catch {
    return null;
  }
}

export function parseMediaSessions(raw: string | null): MediaSession[] | null {
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
      .map((e) => ({ app: String(e.app ?? ''), playing: e.playing === true, title: String(e.title ?? ''), artist: String(e.artist ?? '') }))
      .filter((s) => s.app);
  } catch {
    return null;
  }
}

export function parseWindowAction(raw: string | null): WindowActionResult | null {
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw) as { ok?: boolean; error?: string };
    return parsed.ok === true ? { ok: true } : { ok: false, error: String(parsed.error ?? 'The window could not be changed.') };
  } catch {
    return null;
  }
}

/** Base64 JSON, so text with quotes or newlines can't break the one-line protocol. */
const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

export function parseBrowserPage(raw: string | null): BrowserPage | { error: string } | null {
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.ok !== true) return { error: String(parsed.error ?? "Couldn't read the page.") };
    const elements = Array.isArray(parsed.elements) ? (parsed.elements as Record<string, unknown>[]) : [];
    return {
      window: Number(parsed.window) || 0,
      browser: String(parsed.browser ?? ''),
      title: String(parsed.title ?? ''),
      elements: elements
        .filter((e) => Boolean(e) && typeof e === 'object')
        .map((e) => ({
          index: Number(e.i),
          role: String(e.role ?? ''),
          name: String(e.name ?? ''),
          offscreen: e.offscreen === true,
          password: e.password === true,
        }))
        .filter((e) => Number.isInteger(e.index) && e.index >= 0),
    };
  } catch {
    return null;
  }
}

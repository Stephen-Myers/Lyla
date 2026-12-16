import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type {
  AppWindow,
  BrowserTab,
  ForegroundWindow,
  MicEntry,
  TabSwitch,
  WindowAction,
  WindowActionResult,
  WindowInspector,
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
    $h = [IntPtr]$bw.win.Current.NativeWindowHandle
    if ([LylaFg]::IsIconic($h)) { [void][LylaFg]::ShowWindow($h, 9) }
    try { $bw.win.SetFocus() } catch {}
    if ([LylaFg]::GetForegroundWindow() -ne $h) { [void][LylaFg]::SetForegroundWindow($h) }
    $previous = if ($prev) { $prev.Current.Name } else { $null }
    return (@{ ok = $true; previous = $previous; front = ([LylaFg]::GetForegroundWindow() -eq $h) } | ConvertTo-Json -Compress)
  }
  return '{"ok":false,"error":"That browser window is closed."}'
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
  } elseif ($line -eq 'windows') {
    try { $out = Get-LylaWindows } catch { $out = 'null' }
  } elseif ($line.StartsWith('window ')) {
    try { $out = Set-LylaWindow ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(7))) | ConvertFrom-Json) } catch { $out = 'null' }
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

  async listWindows(): Promise<AppWindow[] | null> {
    return parseAppWindows(await this.enqueue('windows'));
  }

  async setWindow(window: number, action: WindowAction): Promise<WindowActionResult | null> {
    const request = Buffer.from(JSON.stringify({ window, action }), 'utf8').toString('base64');
    return parseWindowAction(await this.enqueue(`window ${request}`));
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
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(SERVER_SCRIPT, 'utf16le').toString('base64'),
      ],
      { windowsHide: true },
    );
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

export function parseWindowAction(raw: string | null): WindowActionResult | null {
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw) as { ok?: boolean; error?: string };
    return parsed.ok === true ? { ok: true } : { ok: false, error: String(parsed.error ?? 'The window could not be changed.') };
  } catch {
    return null;
  }
}

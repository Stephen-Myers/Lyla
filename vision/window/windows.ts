import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ForegroundWindow, MicEntry, WindowInspector } from './inspector';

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
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq 'mic') {
    try { $out = Get-LylaMic } catch { $out = 'null' }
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

  private enqueue(command: 'fg' | 'mic'): Promise<string | null> {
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

  private async request(command: 'fg' | 'mic'): Promise<string | null> {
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

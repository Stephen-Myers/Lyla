/** Setting up the watch over its USB cable. The lines hold secrets: they never go into a command line, a log or an error. */
import { spawn } from 'node:child_process';
import type { Pairing } from './pairing';

/** Sends one line and gives back the watch's answer to it, or '' when there was none. */
export type SendLine = (line: string) => Promise<string>;

export interface UsbFound {
  ports: string[];
  /** Exactly as the network spells it: names may end in a space. Empty when unknown. */
  wifiName: string;
}

export interface WatchUsb {
  find(): Promise<UsbFound>;
  /** Throws, in words for the user, when the watch doesn't take every line. */
  send(port: string, lines: string[]): Promise<void>;
}

const hex = (text: string) => Buffer.from(text, 'utf8').toString('hex');
/** The watch drops longer lines, and four addresses fit in one. */
const MAX_ADDRESSES = 4;

export function setupLines(
  wifi: { name: string; password: string },
  pairing: Pairing,
  port: number,
  computer: string,
  addresses: string[],
): string[] {
  const nameBytes = Buffer.byteLength(wifi.name, 'utf8');
  if (!nameBytes || nameBytes > 32) throw new Error('Enter the name of your Wi-Fi, at most 32 letters.');
  const passwordBytes = Buffer.byteLength(wifi.password, 'utf8');
  if (passwordBytes && (passwordBytes < 8 || passwordBytes > 63)) {
    throw new Error('A Wi-Fi password has 8 to 63 letters. Leave it empty if yours has none.');
  }
  if (!addresses.length) throw new Error("This PC isn't connected to a network.");
  const findable = /^[A-Za-z0-9-]{1,63}$/.test(computer) ? computer : 'unknown';
  return [
    `wifi ${hex(wifi.name)} ${wifi.password ? hex(wifi.password) : '-'}`,
    `pair ${pairing.id} ${pairing.key.toString('hex')} ${port} ${findable} ${addresses.slice(0, MAX_ADDRESSES).join(',')}`,
  ];
}

/** The watch keeps local time. */
export function timeLine(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const date = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-');
  return `time ${date}T${[now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join(':')}`;
}

const MEANING: Record<string, string> = { time: 'the time', wifi: 'its Wi-Fi details', pair: 'the pairing', unpair: 'to forget' };

export async function sendAll(send: SendLine, lines: string[]): Promise<void> {
  for (const line of lines) {
    const command = line.split(' ')[0]!;
    const answer = await send(line);
    if (!answer) throw new Error('The watch did not answer. Unplug it, plug it in again, and wake it with its button.');
    if (answer.startsWith('err unknown')) throw new Error('The watch needs the newest program first.');
    if (!answer.startsWith('ok')) throw new Error(`The watch refused ${MEANING[command] ?? 'that'}.`);
  }
}

const FIND = `
$ports = @(Get-CimInstance Win32_PnPEntity -Filter "PNPDeviceID LIKE 'USB\\\\VID_303A&PID_1001%'" |
  ForEach-Object { if ($_.Name -match '\\((COM\\d+)\\)') { $matches[1] } })
$name = ''
try {
  $null = [Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]
  $wifi = [Windows.Networking.Connectivity.NetworkInformation]::GetConnectionProfiles() |
    Where-Object { $_.IsWlanConnectionProfile -and $_.GetNetworkConnectivityLevel() -ne 'None' } | Select-Object -First 1
  if ($wifi) { $name = $wifi.WlanConnectionProfileDetails.GetConnectedSsid() }
} catch {}
[Console]::Out.WriteLine(($ports -join ',') + ' ' + [BitConverter]::ToString([Text.Encoding]::UTF8.GetBytes($name)).Replace('-', ''))
`;

// The first line is the port. RTS would restart the watch, and without DTR it says nothing.
const TALK = `
$port = New-Object IO.Ports.SerialPort ([Console]::In.ReadLine()), 115200
$port.ReadTimeout = 200; $port.WriteTimeout = 2000; $port.NewLine = "\`n"; $port.DtrEnable = $true; $port.RtsEnable = $false
$port.Open()
try {
  while ($line = [Console]::In.ReadLine()) {
    $port.DiscardInBuffer()
    $port.WriteLine($line)
    $command = $line.Split(' ')[0]
    $answer = ''
    $until = [DateTime]::Now.AddSeconds(4)
    while (!$answer -and [DateTime]::Now -lt $until) {
      try { $heard = $port.ReadLine().Trim() } catch [TimeoutException] { continue }
      if ($heard -match "^(ok|err) $command( |$)" -or $heard -match '^err unknown') { $answer = $heard.Split(' ')[0..1] -join ' ' }
    }
    [Console]::Out.WriteLine("> $answer")
  }
} finally { $port.Close() }
`;

function powershell(script: string) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
}

export const windowsUsb: WatchUsb = {
  find: () =>
    new Promise((resolve) => {
      const child = powershell(FIND);
      const timer = setTimeout(() => child.kill(), 8000);
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
      child.on('error', () => resolve({ ports: [], wifiName: '' }));
      child.on('close', () => {
        clearTimeout(timer);
        const found = /^([A-Z0-9,]*) ([0-9A-F]*)\s*$/m.exec(out);
        resolve({
          ports: found?.[1] ? found[1].split(',') : [],
          wifiName: Buffer.from(found?.[2] ?? '', 'hex').toString('utf8'),
        });
      });
      child.stdin.end();
    }),

  send: async (port, lines) => {
    const child = powershell(TALK);
    let buffer = '';
    let waiting: ((answer: string) => void) | null = null;
    const answer = (text: string) => {
      const resolve = waiting;
      waiting = null;
      resolve?.(text);
    };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line.startsWith('>')) answer(line.slice(1).trim());
      }
    });
    child.stdin.on('error', () => answer(''));
    child.on('error', () => answer(''));
    // For example because another program has the port open.
    child.on('close', () => answer(''));
    const timer = setTimeout(() => child.kill(), 30_000);
    try {
      child.stdin.write(`${port}\n`);
      await sendAll(
        (line) =>
          new Promise((resolve) => {
            if (child.exitCode !== null) return resolve('');
            waiting = resolve;
            child.stdin.write(`${line}\n`);
          }),
        lines,
      );
    } finally {
      clearTimeout(timer);
      child.stdin.end();
    }
  },
};

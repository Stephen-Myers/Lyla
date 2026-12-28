# Sends one line to the watch and waits for a reply matching a pattern.
param(
  [Parameter(Mandatory)][string]$Port,
  [string]$Send = '',
  [Parameter(Mandatory)][string]$WaitFor,
  [int]$TimeoutSec = 5
)
$serial = New-Object System.IO.Ports.SerialPort $Port, 115200
$serial.NewLine = "`n"
$serial.ReadTimeout = 200
$serial.DtrEnable = $true
$found = $false
try {
  $serial.Open()
  if ($Send) { $serial.WriteLine($Send) }
  $end = (Get-Date).AddSeconds($TimeoutSec)
  while (-not $found -and (Get-Date) -lt $end) {
    try { $line = $serial.ReadLine().TrimEnd("`r") } catch [TimeoutException] { continue }
    Write-Output $line
    if ($line -match $WaitFor) { $found = $true }
  }
} finally {
  if ($serial.IsOpen) { $serial.Close() }
}
if ($found) { exit 0 }
Write-Output "No reply matching '$WaitFor' within $TimeoutSec s"
exit 1

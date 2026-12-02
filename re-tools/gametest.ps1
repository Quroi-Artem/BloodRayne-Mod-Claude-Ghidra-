# Start the game (Steam relaunches it under steam.exe), wait for the first frames, report plugin log lines and memory,
# then close it.   powershell -File gametest.ps1 [-Seconds 150] [-Pattern "refl|FAILED"]
param([int]$Seconds = 150, [string]$Pattern = "FAILED|exception|refl|hdr")
$g = if ($env:BR_GAME) { $env:BR_GAME } else { "C:\Program Files (x86)\Steam\steamapps\common\BloodRayne Terminal Cut" }; $log = "$g\plugins\enhance.log"
Get-Process rayne1 -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep -Seconds 2
$t0 = Get-Date; Start-Process -FilePath "$g\rayne1.exe" -WorkingDirectory $g
$drawn = $false; $peak = 0
while (((Get-Date) - $t0).TotalSeconds -lt $Seconds) {
  Start-Sleep -Seconds 5
  $p = Get-Process rayne1 -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($p) { $mb = [math]::Round($p.PrivateMemorySize64 / 1MB); if ($mb -gt $peak) { $peak = $mb } }
  if ((Test-Path $log) -and (Select-String -Path $log -Pattern "^draw" -Quiet)) { if (-not $drawn) { $drawn = $true; $first = [math]::Round(((Get-Date) - $t0).TotalSeconds) } }
  if ($drawn -and ((Get-Date) - $t0).TotalSeconds -gt $first + 25) { break }
}
"first frame: " + $(if ($drawn) { "$first s" } else { "none" }) + "  peak memory: $peak MB  running: " + [bool](Get-Process rayne1 -ErrorAction SilentlyContinue)
Select-String -Path $log -Pattern $Pattern | Select-Object -First 20 | ForEach-Object { $_.Line }
Get-Process rayne1 -ErrorAction SilentlyContinue | Stop-Process -Force

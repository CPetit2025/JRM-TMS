# Arranque de Docker Engine (distro WSL OnPremDocker) sin sesión iniciada. Lo ejecuta la tarea «OnPrem Docker» al
# encender el equipo. Mantiene vivo un wsl.exe (si no, WSL apaga la distro a los ~15 s) y deja un registro.
#   -Prueba: además registra cada minuto, durante 30 min, quién corre, el estado de WSL, docker y la API.
param([switch]$Prueba, [string]$Distro = 'OnPremDocker')
$ErrorActionPreference = 'Continue'
$logDir = 'C:\JRM-OnPrem\logs'; New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'arranque-docker.log'
function Write-Log([string]$t) { Add-Content -Encoding utf8 $log "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t" }
# wsl.exe de la app de la Store (más fiable en tareas sin sesión) y, si no está, el de System32.
$wsl = @("$env:ProgramFiles\WSL\wsl.exe", "$env:WINDIR\System32\wsl.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1

Write-Log "== inicio como $([Security.Principal.WindowsIdentity]::GetCurrent().Name), wsl=$wsl, prueba=$Prueba"
# Proceso que mantiene viva la distro (systemd arranca docker y los contenedores con restart: unless-stopped).
$keep = Start-Process -FilePath $wsl -ArgumentList '-d', $Distro, '-u', 'root', '--', '/bin/sleep', 'infinity' -WindowStyle Hidden -PassThru
Write-Log "keepalive pid=$($keep.Id)"

$fin = (Get-Date).AddMinutes(30)
while (-not $keep.HasExited) {
  if ($Prueba -and (Get-Date) -lt $fin) {
    $estado = (& $wsl -l -v 2>&1 | Out-String) -replace "`0", '' -replace '\s+', ' '
    $docker = (& $wsl -d $Distro -u root -- sh -c 'systemctl is-active docker; docker ps -q | wc -l' 2>&1 | Out-String) -replace "`0", '' -replace '\s+', ' '
    $api = try { (Invoke-WebRequest 'http://127.0.0.1:8000/auth/v1/health' -UseBasicParsing -TimeoutSec 5).StatusCode } catch { $_.Exception.Response.StatusCode.value__ }
    $ram = '{0:N1}' -f ((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB)
    Write-Log "wsl=[$estado] docker=[$docker] api8000=$api ramLibreGB=$ram"
  }
  Start-Sleep 60
}
Write-Log "keepalive terminó (código $($keep.ExitCode)); la tarea se reintentará"
exit 1

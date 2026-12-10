# Cierre de la fase 2.a, con administrador. Idempotente.
#   powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\admin-cierre-docker.ps1
# 1. Tarea «OnPrem Docker» sin -Prueba (deja de escribir el registro minuto a minuto; aplica desde el próximo arranque).
# 2. Desinstala Docker Desktop (ya no es el motor: todo corre en la distro OnPremDocker). Sus datos viejos quedan
#    respaldados en C:\JRM-OnPrem\respaldos\migracion-20261210-1202; migrar-a-distro.ps1 -Revertir deja de servir.
# 3. Distro por defecto de WSL = OnPremDocker; comprueba que la distro, los stacks y las apps sigan arriba.
# No toca las tareas JRM* (robots del ERP): las compara antes y después.
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Esta ventana no es de administrador: se abrirá otra como administrador (acepte el aviso de Windows).' -ForegroundColor Yellow
  Start-Process powershell.exe -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  exit 0
}
$log = 'C:\JRM-OnPrem\logs\admin-cierre-docker.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar cierre-docker-antes | Select-Object -First 1
  $wsl = @("$env:ProgramFiles\WSL\wsl.exe", "$env:WINDIR\System32\wsl.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1

  $t = Get-ScheduledTask -TaskName 'OnPrem Docker'
  $arg = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\JRM-OnPrem\app\onprem\wsl\arranque.ps1"'
  if ($t.Actions[0].Arguments -ne $arg) {
    Set-ScheduledTask -TaskName 'OnPrem Docker' -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg) | Out-Null
  }
  Write-Host "1. «OnPrem Docker» sin -Prueba (estado actual: $((Get-ScheduledTask -TaskName 'OnPrem Docker').State))."

  $inst = "$env:ProgramFiles\Docker\Docker\Docker Desktop Installer.exe"
  if (Test-Path $inst) {
    Get-Process 'Docker Desktop', 'com.docker.backend', 'com.docker.build' -ErrorAction SilentlyContinue | Stop-Process -Force
    $p = Start-Process -FilePath $inst -ArgumentList 'uninstall', '--quiet' -Wait -PassThru
    Write-Host "2. Docker Desktop desinstalado (código $($p.ExitCode))."
  } else { Write-Host '2. Docker Desktop ya no estaba instalado.' }

  & $wsl --set-default OnPremDocker | Out-Null
  # Si la desinstalación apagó WSL, la tarea vuelve a levantar la distro (los contenedores tienen restart unless-stopped).
  if ((Get-ScheduledTask -TaskName 'OnPrem Docker').State -ne 'Running') { Start-ScheduledTask -TaskName 'OnPrem Docker' }
  $ok = $false
  for ($i = 0; $i -lt 36 -and -not $ok; $i++) {
    Start-Sleep 5
    $ok = (& $wsl -d OnPremDocker -u root -- sh -c "docker ps --filter health=unhealthy -q | wc -l; docker ps -q | wc -l" 2>$null) -join ' ' -match '^0 (1[5-9]|[2-9][0-9])$'
  }
  $distros = ((& $wsl -l -v) -replace "`0", '' | Where-Object { $_.Trim() }) -join ' | '
  $api = foreach ($u in 'http://127.0.0.1:8000/auth/v1/health', 'http://127.0.0.1:8100/auth/v1/health', 'http://127.0.0.1:3000/login', 'http://127.0.0.1:3001/login') {
    try { "$u $((Invoke-WebRequest $u -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 0 -ErrorAction Stop).StatusCode)" } catch { "$u $($_.Exception.Response.StatusCode.value__)" }
  }
  Write-Host "3. WSL: $distros"; $api | ForEach-Object { Write-Host "   $_" }
  if (-not $ok) { Write-Warning 'Los contenedores no quedaron todos sanos en 3 min: revisar con «wsl -d OnPremDocker -u root -- docker ps».' }

  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar cierre-docker-antes | Select-Object -First 1
  'CIERRE_DOCKER_OK'
} catch { "CIERRE_DOCKER_ERROR: $_" } finally { Stop-Transcript | Out-Null }
Read-Host 'Listo. Pulse Enter para cerrar'

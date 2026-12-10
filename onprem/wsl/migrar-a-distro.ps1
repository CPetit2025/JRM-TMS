# Pasa el stack Supabase «jrm-tms» de Docker Desktop al Docker Engine de la distro OnPremDocker (arranca sin sesión).
# Reversible: los datos originales en C:\JRM-OnPrem\supabase\volumes NO se tocan; se COPIAN a /srv/jrm-tms (ext4).
#   powershell -ExecutionPolicy Bypass -File onprem\wsl\migrar-a-distro.ps1            # migrar
#   powershell -ExecutionPolicy Bypass -File onprem\wsl\migrar-a-distro.ps1 -Revertir  # volver a Docker Desktop
# Requisitos: respaldo previo (pg_dumpall + volumen db-config) e imágenes ya descargadas en la distro.
# Nunca deja dos stacks a la vez. No toca las tareas JRM* (las compara antes y después).
param([switch]$Revertir)
$ErrorActionPreference = 'Stop'
$wsl = 'C:\Program Files\WSL\wsl.exe'; if (-not (Test-Path $wsl)) { $wsl = 'wsl.exe' }
$distro = 'OnPremDocker'; $origen = 'C:\JRM-OnPrem\supabase'; $destino = '/srv/jrm-tms'
$wslconfig = "$env:USERPROFILE\.wslconfig"
$log = 'C:\JRM-OnPrem\logs\migrar-a-distro.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
function Write-Paso([string]$t) { $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t"; Write-Host $l; Add-Content -Encoding utf8 $log $l }
function Invoke-Distro([string]$cmd) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r = & $wsl -d $distro -u root -- sh -c $cmd 2>&1; $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  $r | ForEach-Object { Write-Paso "   $_" }
  if ($code) { throw "Falló en la distro (exit $code): $cmd" }
}
function Invoke-Nativo([scriptblock]$b) { $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; & $b 2>&1 | Out-String; $ErrorActionPreference = $prev }
function Set-WslConfig([bool]$mirrored) {
  $lineas = @('[wsl2]', 'memory=6GB')
  # mirrored: la distro comparte las IP de Windows (10.30.100.13:8000 llega directo). hostAddressLoopback: Windows
  # alcanza a la distro por su propia IP. El firewall de WSL hereda las reglas de Windows (AllowHostPolicyMerge).
  if ($mirrored) { $lineas += @('networkingMode=mirrored', '', '[experimental]', 'hostAddressLoopback=true') }
  [IO.File]::WriteAllLines($wslconfig, $lineas)
}
# Tras «wsl --shutdown» la instancia anterior de la tarea termina sola (≤60 s, su keepalive murió); se espera a que
# termine y se arranca de nuevo, porque la tarea ignora una segunda instancia. Sin keepalive WSL apaga la distro.
function Start-OnPremDocker {
  foreach ($i in 1..18) { if ((Get-ScheduledTask -TaskName 'OnPrem Docker').State -ne 'Running') { break }; Start-Sleep 5 }
  $desde = Get-Date
  Start-ScheduledTask -TaskName 'OnPrem Docker'
  # El keepalive corre en la sesión S4U de la tarea: su línea de comandos no es visible desde esta sesión. Se usa el
  # registro de la tarea («keepalive pid=N» posterior al arranque) y que ese proceso siga vivo.
  foreach ($i in 1..12) {
    Start-Sleep 5
    $linea = Get-Content 'C:\JRM-OnPrem\logs\arranque-docker.log' -Tail 20 | Where-Object { $_ -match '^(\S+ \S+) keepalive pid=(\d+)' -and [datetime]$Matches[1] -ge $desde.AddSeconds(-2) } | Select-Object -Last 1
    if ($linea -and $linea -match 'pid=(\d+)' -and (Get-Process -Id $Matches[1] -ErrorAction SilentlyContinue)) { Write-Paso "   keepalive de la tarea activo (pid $($Matches[1]))"; return }
  }
  throw 'La tarea OnPrem Docker no levantó el keepalive de la distro.'
}
function Wait-Api {
  foreach ($i in 1..60) {
    try { Invoke-WebRequest 'http://127.0.0.1:8000/auth/v1/health' -UseBasicParsing -TimeoutSec 5 | Out-Null; return $true }
    catch { if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) { return $true } }
    Start-Sleep 5
  }
  $false
}

& powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar migracion-antes | Select-Object -First 1
try {
  if (-not $Revertir) {
    Write-Paso '== Migración de jrm-tms a la distro OnPremDocker =='
    $resp = Get-Content C:\JRM-OnPrem\respaldos\ultimo-migracion.txt -ErrorAction SilentlyContinue
    if (-not $resp -or -not (Test-Path "$resp\pg_dumpall.sql.gz") -or -not (Test-Path "$resp\db-config.tgz")) { throw 'Falta el respaldo previo (pg_dumpall + db-config).' }
    Write-Paso "Respaldo previo: $resp"
    Write-Paso '1. Bajando el stack en Docker Desktop (los datos quedan en disco)...'
    Invoke-Nativo { Push-Location $origen; docker compose down; Pop-Location } | Out-Null
    Write-Paso '2. Cerrando Docker Desktop...'
    Invoke-Nativo { docker desktop stop } | Out-Null
    Start-Sleep 5; Get-Process 'Docker Desktop' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Write-Paso '3. Red mirrored en .wslconfig y reinicio de WSL...'
    if (-not (Test-Path "$wslconfig.antes-mirrored")) { Copy-Item $wslconfig "$wslconfig.antes-mirrored" }
    Set-WslConfig $true
    & $wsl --shutdown; Start-Sleep 8
    Start-OnPremDocker
    Invoke-Distro 'systemctl is-active docker'
    Write-Paso '4. Copiando datos de Postgres y Storage a ext4 (el original no se toca)...'
    $m = '/mnt/c/JRM-OnPrem/supabase/volumes'
    Invoke-Distro "set -e; cd $destino/volumes; rm -rf db/data storage; cp -a $m/db/data db/data; cp -a $m/storage storage; chown -R 100:101 db/data; chmod 700 db/data; du -sh db/data storage"
    Write-Paso '5. Volumen db-config (llave pgsodium) desde el respaldo...'
    $mr = ($resp -replace '^C:', '/mnt/c') -replace '\\', '/'
    Invoke-Distro "set -e; cd $destino; docker compose -p jrm-tms create -q 2>&1 | tail -3; docker run --rm -v jrm-tms_db-config:/v -v ${mr}:/b:ro alpine sh -c 'rm -rf /v/* && tar xzf /b/db-config.tgz -C /v && ls /v | wc -l'"
    Write-Paso '6. Levantando el stack en la distro...'
    Invoke-Distro "cd $destino && docker compose -p jrm-tms up -d 2>&1 | tail -15"
    if (-not (Wait-Api)) { throw 'La API no respondió en 127.0.0.1:8000 tras 5 minutos.' }
    Invoke-Distro "docker ps --format '{{.Names}} {{.Status}}' | sort"
    Write-Paso 'MIGRACION_OK (falta verificar datos y quitar Docker Desktop del arranque)'
  } else {
    Write-Paso '== Revertir: volver a Docker Desktop =='
    Invoke-Distro "cd $destino && docker compose -p jrm-tms down 2>&1 | tail -3; true"
    if (Test-Path "$wslconfig.antes-mirrored") { Copy-Item "$wslconfig.antes-mirrored" $wslconfig -Force } else { Set-WslConfig $false }
    & $wsl --shutdown; Start-Sleep 8
    Start-Process "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe"
    foreach ($i in 1..40) { Start-Sleep 5; Invoke-Nativo { docker info } | Out-Null; if ($LASTEXITCODE -eq 0) { break } }
    Invoke-Nativo { Push-Location $origen; docker compose up -d; Pop-Location } | Out-Null
    Start-OnPremDocker
    if (Wait-Api) { Write-Paso 'REVERTIR_OK: jrm-tms de nuevo en Docker Desktop' } else { throw 'La API no respondió tras revertir.' }
  }
} catch { Write-Paso "MIGRACION_ERROR: $_"; Write-Paso 'Para volver atrás: -Revertir' }
finally {
  $cmp = & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar migracion-antes
  Write-Paso ($cmp | Select-Object -First 1)
}

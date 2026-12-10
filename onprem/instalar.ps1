# Instala JRM local en la PC servidor: Supabase en Docker + la app web.
# Ejecutar en PowerShell como administrador, desde la carpeta del repositorio (rama onprem/base):
#   powershell -ExecutionPolicy Bypass -File onprem\instalar.ps1 -Servidor jrm-servidor
# No toca producción: crea una base nueva y vacía en este equipo.
param(
  [string]$Servidor = $env:COMPUTERNAME.ToLower(),  # nombre o IP con que las otras PC llegan a este equipo
  [string]$Carpeta = 'C:\JRM-OnPrem',
  [switch]$SinApp                                  # solo Supabase (útil para probar la copia de datos)
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$url = "http://$Servidor"

foreach ($cmd in 'docker', 'git', 'node', 'npm') {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "Falta '$cmd'. Vea onprem\README.md, sección Requisitos." }
}
docker info *> $null; if ($LASTEXITCODE) { throw 'Docker no está corriendo. Abra Docker Desktop y vuelva a intentar.' }

# Robots de producción (tareas JRM*): no se tocan. Se espera a que ninguno esté corriendo y al final se
# comprueba que siguen iguales. Las tareas de esta instalación se llaman OnPrem* para no mezclarse con ellas.
function FotoRobots { Get-ScheduledTask -TaskName 'JRM*' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.TaskPath)$($_.TaskName)|$($_.State)|$($_.Principal.UserId)|$(($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join ';')" } | Sort-Object }
$robotsAntes = FotoRobots
while (Get-ScheduledTask -TaskName 'JRM*' -ErrorAction SilentlyContinue | Where-Object State -eq 'Running') {
  Write-Host 'Un robot del ERP está corriendo; se espera a que termine para no competir por memoria...'
  Start-Sleep 30
}
$libreGB = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
if ($libreGB -lt 6) { Write-Warning ('Solo {0:N1} GB de RAM libres; Supabase usa 4-6 GB. Limite WSL en %UserProfile%\.wslconfig (ver README).' -f $libreGB) }

# 1. Archivos oficiales de Supabase autoalojado (carpeta docker del repositorio supabase/supabase)
$sb = Join-Path $Carpeta 'supabase'
if (-not (Test-Path "$sb\docker-compose.yml")) {
  $tmp = Join-Path $env:TEMP "supabase-src-$(Get-Random)"
  git clone --depth 1 --filter=blob:none --sparse https://github.com/supabase/supabase $tmp
  git -C $tmp sparse-checkout set docker
  # shortcut: toma la versión vigente de supabase/supabase; antes de producción fijar el commit anotado aquí
  New-Item -ItemType Directory -Force $Carpeta | Out-Null
  git -C $tmp rev-parse HEAD | Out-File -Encoding ascii "$Carpeta\supabase-commit.txt"
  Copy-Item -Recurse "$tmp\docker" $sb
  Remove-Item -Recurse -Force $tmp
}
if (-not (Test-Path "$sb\.env")) { Copy-Item "$sb\.env.example" "$sb\.env" }
node "$PSScriptRoot\generar-claves.mjs" "$sb\.env" $url
if ($LASTEXITCODE) { throw 'No se pudieron generar las claves.' }
# Ajustes propios sobre el compose oficial (Postgres y pooler solo en 127.0.0.1). El .env oficial fija COMPOSE_FILE,
# así que el override se agrega ahí de forma explícita (idempotente).
Copy-Item "$PSScriptRoot\supabase\docker-compose.override.yml" "$sb\docker-compose.override.yml" -Force
$envTxt = [IO.File]::ReadAllText("$sb\.env")
if ($envTxt -notmatch '(?m)^COMPOSE_FILE=.*docker-compose\.override\.yml') {
  $envTxt = $envTxt -replace '(?m)^COMPOSE_PATH_SEPARATOR=.*\r?\n', ''
  $envTxt = $envTxt -replace '(?m)^COMPOSE_FILE=.*$', "COMPOSE_PATH_SEPARATOR=,`nCOMPOSE_FILE=docker-compose.yml,docker-compose.override.yml"
  [IO.File]::WriteAllText("$sb\.env", $envTxt, (New-Object Text.UTF8Encoding $false))
}

# 2. Levantar Supabase
Push-Location $sb
docker compose -p jrm-tms up -d
if ($LASTEXITCODE) { Pop-Location; throw 'docker compose falló. Revise: docker compose -p jrm-tms logs' }
Pop-Location

$envSb = @{}
Get-Content "$sb\.env" | Where-Object { $_ -match '^[A-Z_]+=' } | ForEach-Object { $k, $v = $_ -split '=', 2; $envSb[$k] = $v }
Write-Host "Supabase listo. Panel de administración: $url`:8000 (usuario $($envSb.DASHBOARD_USERNAME); clave en $sb\.env)"
if ($SinApp) { return }

# 3. Variables de la app (.env.local, fuera de git)
@"
JRM_APP=tms
NEXT_PUBLIC_ONPREM_SYSTEM=tms
NEXT_PUBLIC_SUPABASE_URL=$url`:8000
NEXT_PUBLIC_SUPABASE_ANON_KEY=$($envSb.ANON_KEY)
SUPABASE_SERVICE_ROLE_KEY=$($envSb.SERVICE_ROLE_KEY)
NEXT_PUBLIC_TMS_ORIGIN=$url`:3000
NEXT_PUBLIC_WMS_ORIGIN=$url`:3001
TZ=America/Lima
"@ | ForEach-Object { [IO.File]::WriteAllText("$repo\.env.local", $_) }  # sin BOM: Next lee mal la primera variable con BOM

# 4. Compilar y dejar la app arrancando sola con Windows
Push-Location $repo
npm ci; if ($LASTEXITCODE) { Pop-Location; throw 'npm ci falló' }
npm run build; if ($LASTEXITCODE) { Pop-Location; throw 'npm run build falló' }
Pop-Location
$accion = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c npm start -- -p 3000 -H 0.0.0.0 >> `"$Carpeta\app.log`" 2>&1" -WorkingDirectory $repo
$inicio = New-ScheduledTaskTrigger -AtStartup
$ajustes = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName 'OnPrem App' -Action $accion -Trigger $inicio -Settings $ajustes -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName 'OnPrem App'
# Solo la red interna (LocalSubnet), nunca Any. Se recrean para corregir instalaciones anteriores con Remote=Any.
foreach ($r in @(@{ n = 'OnPrem App 3000'; p = 3000 }, @{ n = 'OnPrem Supabase 8000'; p = 8000 })) {
  Remove-NetFirewallRule -DisplayName $r.n -ErrorAction SilentlyContinue
  New-NetFirewallRule -DisplayName $r.n -Direction Inbound -Protocol TCP -LocalPort $r.p -RemoteAddress LocalSubnet -Action Allow | Out-Null
}
if (($robotsAntes -join "`n") -ne ((FotoRobots) -join "`n")) { Write-Warning 'Las tareas JRM* de los robots cambiaron durante la instalación: revíselas en el Programador de tareas.' } else { Write-Host 'Robots del ERP: sin cambios.' }
Write-Host "Listo. Las demás PC entran por $url`:3000"
Write-Host 'Siguiente paso: copiar datos de prueba con onprem\copiar-produccion.ps1'

# Segundo Supabase («jrm-wms») para el WMS, en la distro OnPremDocker, junto al del TMS. Idempotente.
#   powershell -ExecutionPolicy Bypass -File onprem\wsl\crear-stack-wms.ps1 [-Servidor http://10.30.100.13]
# - Claves propias (no comparte nada con el TMS). Copia maestra del .env en C:\JRM-OnPrem\supabase-wms\.env.
# - API en :8100 (red interna); Postgres/pooler solo en 127.0.0.1:5433/6544; contenedores con prefijo «wms-».
# - Stack mínimo para ahorrar RAM: db, auth, rest, realtime, storage, imgproxy y api-gw. Sin Studio, meta, funciones
#   ni pooler (la copia y los respaldos usan «docker exec» directo a wms-db).
param([string]$Servidor = 'http://10.30.100.13')
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\lib\docker.ps1"
$wsl = $script:OnPremWsl; $distro = 'OnPremDocker'
$dirWin = 'C:\JRM-OnPrem\supabase-wms'; $destino = '/srv/jrm-wms'; $base = '/srv/jrm-tms'
$servicios = 'db', 'auth', 'rest', 'realtime', 'storage', 'imgproxy', 'api-gw'
function Invoke-Distro([string]$cmd) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r = & $wsl -d $distro -u root --exec sh -c $cmd 2>&1; $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  $r | ForEach-Object { Write-Host "   $_" }
  if ($code) { throw "Falló en la distro (exit $code)" }
}

# 1. .env propio (solo la primera vez: regenerar claves invalidaría la base ya creada)
New-Item -ItemType Directory -Force $dirWin | Out-Null
icacls $dirWin /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F" 'SYSTEM:(OI)(CI)F' 'Administradores:(OI)(CI)F' | Out-Null
if (-not (Test-Path "$dirWin\.env")) {
  Copy-Item 'C:\JRM-OnPrem\supabase\.env.example' "$dirWin\.env"
  node "$PSScriptRoot\..\generar-claves.mjs" "$dirWin\.env" $Servidor
  if ($LASTEXITCODE) { throw 'generar-claves.mjs falló' }
  $t = [IO.File]::ReadAllText("$dirWin\.env")
  $ajustes = [ordered]@{
    SITE_URL = "${Servidor}:3001"; ADDITIONAL_REDIRECT_URLS = "${Servidor}:3001/**"
    API_EXTERNAL_URL = "${Servidor}:8100"; SUPABASE_PUBLIC_URL = "${Servidor}:8100"
    API_GW_HTTP_PORT = '8100'; KONG_HTTP_PORT = '8100'; KONG_HTTPS_PORT = '8543'
    POSTGRES_PORT = '5433'; POOLER_PROXY_PORT_TRANSACTION = '6544'; POOLER_TENANT_ID = 'jrm-wms'
    COMPOSE_PATH_SEPARATOR = ','; COMPOSE_FILE = 'docker-compose.yml,docker-compose.override.yml,docker-compose.wms.yml'
  }
  foreach ($k in $ajustes.Keys) {
    $rx = [regex]"(?m)^$k=.*$"
    $t = if ($rx.IsMatch($t)) { $rx.Replace($t, "$k=$($ajustes[$k])") } else { $t.TrimEnd() + "`n$k=$($ajustes[$k])`n" }
  }
  [IO.File]::WriteAllText("$dirWin\.env", $t, (New-Object Text.UTF8Encoding $false))
  Write-Host '1. .env del WMS generado con claves propias.'
} else { Write-Host '1. .env del WMS ya existía: se conserva.' }

# 2. Archivos del compose (mismas versiones que el TMS) sin datos, y override con nombres propios
$override = @'
# jrm-wms: nombres de contenedor propios (los del compose oficial chocarían con el stack del TMS).
services:
  db: { container_name: wms-db }
  auth: { container_name: wms-auth }
  rest: { container_name: wms-rest }
  realtime:
    container_name: wms-realtime
    networks: { default: { aliases: [realtime-dev.supabase-realtime] } }
  storage: { container_name: wms-storage }
  imgproxy: { container_name: wms-imgproxy }
  api-gw: { container_name: wms-envoy }
  meta: { container_name: wms-meta }
  studio: { container_name: wms-studio }
  functions: { container_name: wms-edge-functions }
  supavisor: { container_name: wms-pooler }
'@
[IO.File]::WriteAllText("$dirWin\docker-compose.wms.yml", $override.Replace("`r`n", "`n"), (New-Object Text.UTF8Encoding $false))
Invoke-Distro "set -e; mkdir -p $destino; cd $base; tar cf - --exclude=./.env --exclude=./volumes/db/data --exclude=./volumes/storage --exclude=./volumes/snippets . | tar xf - -C $destino; mkdir -p $destino/volumes/storage $destino/volumes/db/data; cp /mnt/c/JRM-OnPrem/supabase-wms/.env /mnt/c/JRM-OnPrem/supabase-wms/docker-compose.wms.yml $destino/; chmod 600 $destino/.env; echo archivos listos"
Write-Host '2. Archivos del compose en la distro.'

# 3. Levantar solo los servicios necesarios
Invoke-Distro "cd $destino && docker compose -p jrm-wms config --quiet && docker compose -p jrm-wms up -d $($servicios -join ' ') 2>&1 | tail -12"
foreach ($i in 1..60) {
  try { Invoke-WebRequest 'http://127.0.0.1:8100/auth/v1/health' -UseBasicParsing -TimeoutSec 5 | Out-Null; break }
  catch { if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) { break } }
  Start-Sleep 5
}
Invoke-Distro "docker ps --filter name=wms- --format '{{.Names}} {{.Status}}' | sort"
Write-Host 'STACK_WMS_OK: API en :8100'

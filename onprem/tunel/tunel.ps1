# Túnel de Cloudflare para JRM local (fase 4.1). Publica SOLO la app del conductor, el seguimiento de clientes,
# los enlaces de entrega para terceros y la API de Supabase que usan (ver config.yml.plantilla).
#
#   powershell -ExecutionPolicy Bypass -File onprem\tunel\tunel.ps1 -Validar     # prueba las reglas, no publica nada
#   powershell -ExecutionPolicy Bypass -File onprem\tunel\tunel.ps1 -Crear       # USUARIO: autoriza en el navegador y crea el túnel
#   powershell -ExecutionPolicy Bypass -File onprem\tunel\tunel.ps1 -ConfigurarAccess -Equipo <nombre> -AudOficina <AUD>
#                                                                                  # datos de la aplicación de Access de oficina.
#   powershell -ExecutionPolicy Bypass -File onprem\tunel\tunel.ps1 -Activar     # USUARIO: empieza a publicar
#   powershell -ExecutionPolicy Bypass -File onprem\tunel\tunel.ps1 -Detener     # deja de publicar al instante
#   powershell -ExecutionPolicy Bypass -File onprem\tunel\tunel.ps1 -Estado
#
# -Crear y -Activar son decisiones del usuario (regla del proyecto: no publicar el túnel sin su orden).
# El túnel corre como contenedor en la distro OnPremDocker (arranca con Docker al encender, sin sesión).
# Antes de -Activar hace falta cambiar-a-dominio.ps1: la app y Supabase deben usar los nombres públicos.
param(
  [switch]$Validar, [switch]$Crear, [switch]$Activar, [switch]$Detener, [switch]$Estado,
  [switch]$ConfigurarAccess, [string]$Equipo, [string]$AudOficina,
  [string]$Dominio = 'jrmlogistica.com', [string]$Ip = '10.30.100.13', [string]$Nombre = 'onprem-jrm'
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\lib\docker.ps1"
$imagen = 'cloudflare/cloudflared:2025.11.1'
$dirDistro = '/srv/onprem-tunel'
$log = 'C:\JRM-OnPrem\logs\tunel.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
function Write-Paso([string]$t) { $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t"; Write-Host $l; Add-Content -Encoding utf8 $log $l }
function Invoke-Distro([string]$cmd) { & $script:OnPremWsl -d OnPremDocker -u root -- sh -c $cmd; if ($LASTEXITCODE) { throw "Falló en la distro: $cmd" } }
function Write-Distro([string]$ruta, [string]$texto) {
  $tmp = Join-Path $env:TEMP ("onprem-tunel-" + [guid]::NewGuid().ToString('N'))
  [IO.File]::WriteAllText($tmp, $texto.Replace("`r`n", "`n"), (New-Object Text.UTF8Encoding $false))
  try { Invoke-Distro "cat '$(ConvertTo-OnPremRutaWsl $tmp)' > '$ruta'" } finally { Remove-Item $tmp }
}
function Get-Config([string]$id, [string]$equipo, [string]$aud) {
  if ($equipo -notmatch '^[a-z0-9-]+$' -or $aud -notmatch '^[A-Za-z0-9]+$') { throw 'Faltan o no son válidos el equipo y el AUD de Access (tunel.ps1 -ConfigurarAccess).' }
  (Get-Content -Raw -Encoding utf8 "$PSScriptRoot\config.yml.plantilla").Replace('__TUNEL_ID__', $id).Replace('__DOMINIO__', $Dominio).Replace('__IP__', $Ip).Replace('__EQUIPO__', $equipo).Replace('__AUD_OFICINA__', $aud)
}
# Equipo (nombre de la organización de Zero Trust) y AUD de la aplicación de Access de oficina, en la distro.
function Get-Access {
  $t = (& $script:OnPremWsl -d OnPremDocker -u root -- sh -c "cat $dirDistro/access.txt 2>/dev/null") -join "`n"
  @{ Equipo = [regex]::Match($t, '(?m)^EQUIPO=(.+)$').Groups[1].Value.Trim(); Aud = [regex]::Match($t, '(?m)^AUD_OFICINA=(.+)$').Groups[1].Value.Trim() }
}
function Get-TunelId {
  $j = & $script:OnPremWsl -d OnPremDocker -u root -- sh -c "ls $dirDistro/*.json 2>/dev/null | head -1"
  if ($j) { [IO.Path]::GetFileNameWithoutExtension(($j -join '').Trim()) }
}

# Casos de prueba: [url, servicio esperado]. Lo que no sea del conductor, seguimiento o su API debe dar 404.
$casos = @(
  @("https://tms.$Dominio/app/login", "http://${Ip}:3000"),
  @("https://tms.$Dominio/app/viajes", "http://${Ip}:3000"),
  @("https://tms.$Dominio/tracking/abc123", "http://${Ip}:3000"),
  @("https://tms.$Dominio/tracking/entrega/abc123", "http://${Ip}:3000"),
  @("https://tms.$Dominio/api/tercero/x", "http://${Ip}:3000"),
  @("https://tms.$Dominio/api/app-version", "http://${Ip}:3000"),
  @("https://tms.$Dominio/_next/static/chunks/main.js", "http://${Ip}:3000"),
  @("https://tms.$Dominio/icon-192.png", "http://${Ip}:3000"),
  @("https://tms.$Dominio/", 'http_status:404'),
  @("https://tms.$Dominio/login", 'http_status:404'),
  @("https://tms.$Dominio/despacho", 'http_status:404'),
  @("https://tms.$Dominio/api/admin/users", 'http_status:404'),
  @("https://tms.$Dominio/api/erp/carga", 'http_status:404'),
  @("https://tms.$Dominio/appx", 'http_status:404'),
  @("https://api-tms.$Dominio/auth/v1/token", 'http://127.0.0.1:8000'),
  @("https://api-tms.$Dominio/auth/v1/user", 'http://127.0.0.1:8000'),
  @("https://api-tms.$Dominio/auth/v1/recover", 'http://127.0.0.1:8000'),
  @("https://api-tms.$Dominio/auth/v1/signup", 'http_status:404'),
  @("https://api-tms.$Dominio/auth/v1/otp", 'http_status:404'),
  @("https://api-tms.$Dominio/auth/v1/admin/users", 'http_status:404'),
  @("https://api-tms.$Dominio/rest/v1/dispatches", 'http://127.0.0.1:8000'),
  @("https://api-tms.$Dominio/storage/v1/object/driver_evidence/a.jpg", 'http://127.0.0.1:8000'),
  @("https://api-tms.$Dominio/realtime/v1/websocket", 'http://127.0.0.1:8000'),
  @("https://api-tms.$Dominio/", 'http_status:404'),
  @("https://api-tms.$Dominio/pg/tables", 'http_status:404'),
  @("https://api-tms.$Dominio/functions/v1/x", 'http_status:404'),
  @("https://oficina.$Dominio/login", "http://${Ip}:3000"),
  @("https://oficina.$Dominio/despacho", "http://${Ip}:3000"),
  @("https://oficina.$Dominio/api/admin/users", "http://${Ip}:3000"),
  @("https://wms.$Dominio/", 'http_status:404'),
  @("https://otro.$Dominio/", 'http_status:404')
)

if ($ConfigurarAccess) {
  # Se copian del panel de Cloudflare: Zero Trust → Settings (nombre del equipo, la parte antes de .cloudflareaccess.com)
  # y Access → Applications → la de oficina → «Application Audience (AUD) Tag».
  if (-not $Equipo -or -not $AudOficina) { throw 'Uso: tunel.ps1 -ConfigurarAccess -Equipo <nombre> -AudOficina <AUD>' }
  $Equipo = $Equipo.Trim().ToLower() -replace '\.cloudflareaccess\.com$', ''
  [void](Get-Config 'x' $Equipo $AudOficina.Trim())   # valida el formato
  Invoke-Distro "mkdir -p $dirDistro && chmod 700 $dirDistro"
  Write-Distro "$dirDistro/access.txt" "EQUIPO=$Equipo`nAUD_OFICINA=$($AudOficina.Trim())`n"
  Invoke-Distro "chmod 600 $dirDistro/access.txt"
  Write-Paso "ACCESS_CONFIGURADO equipo=$Equipo. oficina.$Dominio solo responde con el token de Access."
  return
}

if ($Validar) {
  # Config con un ID ficticio en una carpeta temporal de la distro; no toca $dirDistro ni Cloudflare.
  $tmpDir = '/tmp/onprem-tunel-validar'
  Invoke-Distro "rm -rf $tmpDir && mkdir -p $tmpDir"
  $cfg = Get-Config '00000000-0000-0000-0000-000000000000' 'equipo-prueba' 'aud0prueba'
  # El panel de oficina debe salir SIEMPRE con la verificación de Access de cloudflared
  if ($cfg -notmatch "(?s)hostname: oficina\.[^\n]+\n\s+service: [^\n]+\n\s+originRequest:\s+access:\s+required: true") { throw 'TUNEL_VALIDAR_ERROR: la regla de oficina. no exige Access.' }
  Write-Distro "$tmpDir/config.yml" $cfg
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $v = docker run --rm -u 0 -v "${tmpDir}:/etc/cloudflared" $imagen tunnel --config /etc/cloudflared/config.yml ingress validate 2>&1
  Write-Paso "ingress validate: $(($v | ForEach-Object { "$_" }) -join ' | ')"
  $fallos = 0
  foreach ($c in $casos) {
    $r = (docker run --rm -u 0 -v "${tmpDir}:/etc/cloudflared" $imagen tunnel --config /etc/cloudflared/config.yml ingress rule $c[0] 2>&1 | ForEach-Object { "$_" }) -join ' '
    $ok = $r -match [regex]::Escape("service: $($c[1])")
    if (-not $ok) { $fallos++ }
    Write-Paso ("{0} {1} -> {2}" -f $(if ($ok) { 'OK   ' } else { 'FALLA' }), $c[0], $c[1])
  }
  $ErrorActionPreference = $prev
  Invoke-Distro "rm -rf $tmpDir"
  if ($fallos) { throw "TUNEL_VALIDAR_ERROR: $fallos casos no dieron lo esperado" }
  Write-Paso "TUNEL_VALIDAR_OK ($($casos.Count) casos). No se publicó nada."
  return
}

if ($Crear) {
  Write-Host ""
  Write-Host "Esto crea el túnel '$Nombre' en tu cuenta de Cloudflare y los nombres tms., api-tms. y oficina.$Dominio."
  Write-Host "No publica nada todavía (eso es -Activar), pero los nombres quedan creados en el DNS."
  if ((Read-Host "Escribe CREAR para seguir") -ne 'CREAR') { Write-Host 'Cancelado.'; return }
  Invoke-Distro "mkdir -p $dirDistro && chmod 700 $dirDistro"
  # 1. Autorizar: cloudflared muestra un enlace; ábrelo, elige jrmlogistica.com y autoriza. Guarda cert.pem.
  & $script:OnPremWsl -d OnPremDocker -u root --exec docker run -it --rm -u 0 -v "${dirDistro}:/root/.cloudflared" $imagen tunnel login
  if ($LASTEXITCODE) { throw 'No se completó la autorización en Cloudflare.' }
  # 2. Crear el túnel (credenciales <id>.json en $dirDistro) y los nombres DNS
  if (-not (Get-TunelId)) {
    & $script:OnPremWsl -d OnPremDocker -u root --exec docker run --rm -u 0 -v "${dirDistro}:/root/.cloudflared" $imagen tunnel create $Nombre
    if ($LASTEXITCODE) { throw 'No se pudo crear el túnel.' }
  }
  $id = Get-TunelId
  foreach ($h in "tms.$Dominio", "api-tms.$Dominio", "oficina.$Dominio") {
    & $script:OnPremWsl -d OnPremDocker -u root --exec docker run --rm -u 0 -v "${dirDistro}:/root/.cloudflared" $imagen tunnel route dns $id $h
  }
  Invoke-Distro "chmod 600 $dirDistro/*"
  Write-Paso "TUNEL_CREADO $id (sin publicar). Siguiente: Access (-ConfigurarAccess), cambiar-a-dominio.ps1 y tunel.ps1 -Activar."
  return
}

if ($Activar) {
  $id = Get-TunelId
  if (-not $id) { throw 'Primero tunel.ps1 -Crear.' }
  $envApp = [IO.File]::ReadAllText('C:\JRM-OnPrem\app\.env.local')
  if ($envApp -notmatch [regex]::Escape("https://api-tms.$Dominio")) { throw "La app aún no usa https://api-tms.${Dominio}: corre antes cambiar-a-dominio.ps1." }
  $acc = Get-Access
  $cfg = Get-Config $id $acc.Equipo $acc.Aud   # sin Access configurado no se publica nada
  if ((Read-Host "Esto PUBLICA tms., api-tms. y oficina.$Dominio (este último tras Access) en internet. Escribe PUBLICAR") -ne 'PUBLICAR') { Write-Host 'Cancelado.'; return }
  Write-Distro "$dirDistro/config.yml" $cfg
  Invoke-Distro "mkdir -p /srv/onprem-tunel-compose && cp '$(ConvertTo-OnPremRutaWsl "$PSScriptRoot\docker-compose.yml")' /srv/onprem-tunel-compose/docker-compose.yml"
  Invoke-Distro "cd /srv/onprem-tunel-compose && docker compose up -d"
  Write-Paso "TUNEL_ACTIVO $id"
  return
}

if ($Detener) {
  Invoke-Distro "cd /srv/onprem-tunel-compose 2>/dev/null && docker compose down || docker rm -f onprem-tunel 2>/dev/null || true"
  Write-Paso 'TUNEL_DETENIDO (ya no se publica nada).'
  return
}

# -Estado (por defecto)
$id = Get-TunelId
Write-Host "Túnel creado: $(if ($id) { $id } else { 'no' })"
$c = docker ps --filter name=onprem-tunel --format '{{.Status}}'
Write-Host "Publicando: $(if ($c) { "sí ($c)" } else { 'no' })"

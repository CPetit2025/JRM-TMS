# Chat del TMS dentro del WMS: deja en wms-app\.env.local (fuera de git) lo que necesita la ruta /api/chat/pase.
#   CHAT_TMS_JWT_SECRET   secreto con que la base del TMS valida tokens (se lee del contenedor supabase-auth; no se muestra)
#   CHAT_TMS_URL_PUBLICA  API del TMS tal como la usan los navegadores (la misma NEXT_PUBLIC_SUPABASE_URL del TMS)
# Idempotente. Después: `npm run build` del WMS y reiniciar las apps (admin-https.ps1).
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\docker.ps1')
$envWms = 'C:\JRM-OnPrem\wms-app\.env.local'
$envTms = 'C:\JRM-OnPrem\app\.env.local'

Set-Location $PSScriptRoot   # WSL no puede entrar a carpetas protegidas del usuario
$ErrorActionPreference = 'Continue'
$secreto = (docker exec supabase-auth printenv GOTRUE_JWT_SECRET 2>$null | Select-Object -First 1)
$ErrorActionPreference = 'Stop'
if (-not $secreto -or $secreto.Length -lt 32) { throw 'No se pudo leer el secreto JWT del TMS (contenedor supabase-auth).' }
$url = ([IO.File]::ReadAllLines($envTms) | Where-Object { $_ -match '^NEXT_PUBLIC_SUPABASE_URL=' } | Select-Object -First 1) -replace '^NEXT_PUBLIC_SUPABASE_URL=', ''
if (-not $url) { throw "Falta NEXT_PUBLIC_SUPABASE_URL en $envTms" }

$lineas = [Collections.Generic.List[string]]([IO.File]::ReadAllLines($envWms))
function Set-Variable-Env([string]$nombre, [string]$valor) {
  $i = $lineas.FindIndex([Predicate[string]] { param($l) $l -like "$nombre=*" })
  if ($i -ge 0) { $lineas[$i] = "$nombre=$valor" } else { $lineas.Add("$nombre=$valor") }
}
Set-Variable-Env 'CHAT_TMS_JWT_SECRET' $secreto
Set-Variable-Env 'CHAT_TMS_URL_PUBLICA' $url
[IO.File]::WriteAllLines($envWms, $lineas, (New-Object Text.UTF8Encoding $false))
Write-Host "Chat en el WMS configurado en $envWms (API del TMS: $url)."

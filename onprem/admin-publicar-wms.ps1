# Publica en el WMS local una compilación hecha aparte, con administrador. Corte de unos segundos.
#   1. Compilar sin tocar el sitio en marcha (usuario normal):
#        cd C:\JRM-OnPrem\wms-app; $env:ONPREM_DIST_DIR='.next-nuevo'; npx next build; Remove-Item Env:ONPREM_DIST_DIR
#   2. Publicar (administrador):  powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\admin-publicar-wms.ps1
#   Volver a la compilación anterior: ... admin-publicar-wms.ps1 -Revertir
# Detiene «OnPrem WMS App», cambia .next por .next-nuevo (la vigente queda en .next-anterior), la inicia y comprueba que el
# login y sus archivos respondan; si no, vuelve sola a la anterior. Compilar encima de .next tumbaba el sitio hasta
# reiniciar (14-dic). No toca las tareas JRM* (robots del ERP): las compara antes y después.
param([switch]$Revertir)
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Esta ventana no es de administrador: se abrirá otra como administrador (acepte el aviso de Windows).' -ForegroundColor Yellow
  $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""); if ($Revertir) { $a += '-Revertir' }
  Start-Process powershell.exe -Verb RunAs -ArgumentList $a
  exit 0
}
$app = 'C:\JRM-OnPrem\wms-app'
$vigente = Join-Path $app '.next'; $nueva = Join-Path $app '.next-nuevo'; $anterior = Join-Path $app '.next-anterior'
$log = 'C:\JRM-OnPrem\logs\admin-publicar-wms.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null

function Stop-App {
  Stop-ScheduledTask -TaskName 'OnPrem WMS App' -ErrorAction SilentlyContinue
  # Solo el next start del WMS (3001): no el del TMS (3000) ni los robots
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'next.*start.*3001|wms-app' -and $_.CommandLine -notmatch 'JRM-TMS|robots' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-Sleep 2
}
function Test-App {
  # El login y todos sus archivos /_next/static deben responder 200 (la falla del 14-dic: HTML con chunks inexistentes)
  for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep 2
    try { $r = Invoke-WebRequest 'http://127.0.0.1:3001/almacen/login' -UseBasicParsing -TimeoutSec 15 } catch { continue }
    if ($r.StatusCode -ne 200) { continue }
    $chunks = @([regex]::Matches($r.Content, '/_next/static/[^"''\s]+\.(js|css)') | ForEach-Object { $_.Value } | Select-Object -Unique)
    $malos = @($chunks | Where-Object { try { (Invoke-WebRequest "http://127.0.0.1:3001$_" -UseBasicParsing -TimeoutSec 15).StatusCode -ne 200 } catch { $true } })
    return @{ Ok = ($chunks.Count -gt 0 -and $malos.Count -eq 0); Texto = "login 200, $($chunks.Count - $malos.Count)/$($chunks.Count) archivos 200" }
  }
  return @{ Ok = $false; Texto = "sin respuesta del login en 90 s" }
}
function Switch-Dir([string]$entra, [string]$queda) {
  if (Test-Path $queda) { Remove-Item -Recurse -Force $queda }
  Rename-Item $vigente (Split-Path $queda -Leaf)
  Rename-Item $entra '.next'
}

try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar publicar-wms-antes | Select-Object -First 1
  $entra = if ($Revertir) { $anterior } else { $nueva }
  if (-not (Test-Path (Join-Path $entra 'BUILD_ID'))) { throw "No hay una compilación completa en $entra (falta BUILD_ID)." }
  Write-Host "Publicando $(Split-Path $entra -Leaf) (BUILD_ID $(Get-Content (Join-Path $entra 'BUILD_ID'))) en lugar de BUILD_ID $(Get-Content (Join-Path $vigente 'BUILD_ID'))"
  Stop-App
  # Al revertir, la que sale pasa a .next-nuevo (se puede volver a publicar); al publicar, a .next-anterior
  if ($Revertir) { $tmp = Join-Path $app '.next-sale'; Switch-Dir $entra $tmp; if (Test-Path $nueva) { Remove-Item -Recurse -Force $nueva }; Rename-Item $tmp '.next-nuevo' }
  else { Switch-Dir $entra $anterior }
  Start-ScheduledTask -TaskName 'OnPrem WMS App'
  $ok = Test-App
  if ($ok.Ok) { Write-Host "Sitio arriba: $($ok.Texto)." }
  elseif (-not $Revertir -and (Test-Path (Join-Path $anterior 'BUILD_ID'))) {
    Write-Host "La compilación nueva no respondió bien ($($ok.Texto)): se vuelve a la anterior." -ForegroundColor Yellow
    Stop-App
    $tmp = Join-Path $app '.next-sale'; Switch-Dir $anterior $tmp; if (Test-Path $nueva) { Remove-Item -Recurse -Force $nueva }; Rename-Item $tmp '.next-nuevo'
    Start-ScheduledTask -TaskName 'OnPrem WMS App'
    throw "Publicación revertida; sitio con la compilación anterior: $((Test-App).Texto)"
  } else { throw "El sitio no respondió bien: $($ok.Texto)" }
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar publicar-wms-antes | Select-Object -First 1
  'PUBLICAR_WMS_OK'
} catch { "PUBLICAR_WMS_ERROR: $_" } finally { Stop-Transcript | Out-Null }
Read-Host 'Listo. Pulse Enter para cerrar'

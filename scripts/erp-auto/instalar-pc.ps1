# Instala en esta PC los dos robots (carga del ERP al TMS/WMS e ingresos WMS para etiquetas) leyendo el ERP por SQL,
# sin Excel. Necesita Node.js LTS y la carpeta wms-auto (rama feature/warehouse-wms-portal) junto a erp-auto.
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\erp-auto\instalar-pc.ps1
# Pide tres cuentas en ventanas de Windows (quedan cifradas para este usuario en este equipo): ERP (FLEXLINE), TMS y WMS.
$ErrorActionPreference = 'Stop'
$wms = Join-Path (Split-Path $PSScriptRoot) 'wms-auto'
if (-not (Test-Path (Join-Path $wms 'ejecutar.ps1'))) { throw "Falta la carpeta $wms (robot de ingresos WMS)" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Instale Node.js LTS (winget install OpenJS.NodeJS.LTS), cierre y vuelva a abrir PowerShell.' }

$base = Join-Path $env:LOCALAPPDATA 'JRM-TMS'
$credSql = Join-Path $base 'flexline.xml'
New-Item -ItemType Directory -Force $base | Out-Null
if (-not (Test-Path $credSql)) {
  $c = Get-Credential -UserName ReportesDespachoFlex -Message 'Cuenta de solo lectura del ERP (FLEXLINE)'
  if (-not $c) { throw 'Instalación cancelada: falta la cuenta del ERP.' }
  $c | Export-Clixml $credSql
}

# Primero el del ERP: su erp-sql.mjs (y sus dependencias) lo usa también el robot WMS
& (Join-Path $PSScriptRoot 'ejecutar.ps1') -Instalar
& (Join-Path $PSScriptRoot 'ejecutar.ps1') -InstalarSolicitudes -SupabaseUrl 'https://eojfsbogysifxrlrnjvx.supabase.co' `
  -SupabaseAnon 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVvamZzYm9neXNpZnhybHJuanZ4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc4MzIyMTEsImV4cCI6MjEwMzQwODIxMX0.J4qKrthXQzgJDbbv2TUMyqUm3c079aveVkQoo8ey3RM'
& (Join-Path $wms 'ejecutar.ps1') -Instalar -SupabaseUrl 'https://glecgvomkaqmkfkhtxhi.supabase.co' `
  -SupabaseAnon 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdsZWNndm9ta2FxbWtma2h0eGhpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQwMjg3NjYsImV4cCI6MjEwOTYwNDc2Nn0.DKdTUC8UFRGekPE7g4BngDy6YqRBLdI1W5SwsR0TDX8'

Write-Output 'Prueba sin cargar nada (lee el ERP y revisa el TMS y el WMS):'
& (Join-Path $base 'erp-auto\ejecutar.ps1') -Revisar
& (Join-Path $base 'wms-auto\ejecutar.ps1') -Revisar

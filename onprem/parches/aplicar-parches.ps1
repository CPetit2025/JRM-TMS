# Aplica los parches SQL on-prem (onprem\parches\*.sql) a la base LOCAL del TMS, en orden. Son idempotentes.
# Ejecutar después de cada copiar-produccion.ps1 (la copia reemplaza public con lo de la nube).
#   powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\parches\aplicar-parches.ps1 [-Probar]
# -Probar: corre todo y deshace (ROLLBACK), mostrando cuántas filas cambiaría.
param([switch]$Probar)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\lib\docker.ps1"
# Sin esto PowerShell 5.1 manda la tubería en ASCII y los acentos de los parches llegan como «?».
$OutputEncoding = New-Object Text.UTF8Encoding $false
foreach ($f in Get-ChildItem $PSScriptRoot -Filter *.sql | Sort-Object Name) {
  $sql = [IO.File]::ReadAllText($f.FullName).Replace([string][char]0xFEFF, '')
  if ($Probar) {
    $sql = $sql -replace '(?m)^COMMIT;\s*$', @'
SELECT 'despachos derivados en 647/540: ' || count(*) FROM public.inv_movements WHERE active AND tipodocto = 'DESPACHO VENTAS'
  AND bodega IN ('647-04 ALM PT', '540-04 APT LB') AND comentario LIKE 'Derivado del ERP%';
SELECT 'traspasos de corrección (inventario): ' || count(*) FROM public.inv_movements WHERE numero LIKE 'ERP-T-STFIX-%';
SELECT 'traspasos de corrección (APT clásico): ' || count(*) FROM public.apt_movements WHERE documento LIKE 'ERP-T-STFIX-%';
ROLLBACK;
'@
  }
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r = $sql | docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 2>&1
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  $r | ForEach-Object { "  $_" }
  if ($code) { throw "Falló $($f.Name)" }
  "$($f.Name): $(if ($Probar) { 'probado (sin cambios)' } else { 'aplicado' })"
}

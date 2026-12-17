# Importa el Excel histórico «DESPACHOS» (hojas *2026*) a onprem_datos.guia_doc de la base LOCAL. Idempotente.
#   powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\importar-despachos-excel.ps1 -Archivo C:\ruta\DESPACHOS.xlsx
# -Sincronizar: además corre guias_doc_sincronizar(-Desde) antes de importar (enlaza con ERP/TMS).
# Lee el Excel con importar-despachos-excel.cjs (exceljs) y llama public.guias_doc_importar como supabase_admin.
param(
  [Parameter(Mandatory)][string]$Archivo,
  [switch]$Sincronizar,
  [datetime]$Desde = (Get-Date).AddDays(-120)
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib\docker.ps1"
$OutputEncoding = New-Object Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
if (-not (Test-Path $Archivo)) { throw "No existe $Archivo" }

$tmp = [IO.Path]::GetTempFileName()
try {
  $p = Start-Process node -ArgumentList @("`"$PSScriptRoot\importar-despachos-excel.cjs`"", "`"$Archivo`"", '--resumen') -NoNewWindow -Wait -PassThru `
    -RedirectStandardOutput $tmp -RedirectStandardError "$tmp.err"
  Get-Content "$tmp.err" -Encoding UTF8 | ForEach-Object { "  $_" }
  if ($p.ExitCode) { throw 'No se pudo leer el Excel' }
  $json = [IO.File]::ReadAllText($tmp, [Text.Encoding]::UTF8)
} finally { Remove-Item $tmp, "$tmp.err" -ErrorAction SilentlyContinue }
if ($json -match '\$imp\$') { throw 'El Excel contiene la secuencia $imp$' }

$sql = "BEGIN;`n"
if ($Sincronizar) { $sql += "SELECT 'sincronizar: ' || public.guias_doc_sincronizar('$($Desde.ToString('yyyy-MM-dd'))'::date)::text;`n" }
$sql += "SELECT 'importar: ' || public.guias_doc_importar(`$imp`$$json`$imp`$::jsonb)::text;`n"
$sql += @'
SELECT 'guías del Excel en la base: ' || count(*) FILTER (WHERE origen = 'EXCEL') || ' nuevas EXCEL, ' || count(*) || ' en total' FROM onprem_datos.guia_doc;
COMMIT;
'@
$prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
$r = $sql | docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 2>&1
$code = $LASTEXITCODE; $ErrorActionPreference = $prev
$r | ForEach-Object { "  $_" }
if ($code) { throw 'Falló la importación' }

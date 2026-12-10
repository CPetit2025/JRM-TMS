# Pasa TMS y WMS locales a HTTPS interno (fase 2.h). Reversible: -Revertir vuelve a las URL HTTP.
#   powershell -ExecutionPolicy Bypass -File onprem\cambiar-a-https.ps1 [-Revertir] [-SinCompilar]
# Hace, sin administrador:
#   1. Supabase (TMS y WMS): SITE_URL, API_EXTERNAL_URL, SUPABASE_PUBLIC_URL y redirecciones a https; recrea servicios.
#   2. Bases: URLs de Storage guardadas en filas (http://IP:8000/storage/ → https://IP:8443/storage/, igual 8100→8543).
#   3. Apps: .env.local con las URL https y `next build` de las dos (si no se pasa -SinCompilar).
# Después hace falta admin-https.ps1 (administrador): confiar en la raíz en este equipo y reiniciar las apps con
# NODE_EXTRA_CA_CERTS (el servidor Node de cada app llama a Supabase por https con la raíz propia).
# Los puertos HTTP siguen abiertos: quien aún no confía en la raíz puede volver con -Revertir.
param([switch]$Revertir, [switch]$SinCompilar, [string]$Ip = '10.30.100.13')
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib\docker.ps1"
$log = 'C:\JRM-OnPrem\logs\cambiar-a-https.log'
function Write-Paso([string]$t) { $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t"; Write-Host $l; Add-Content -Encoding utf8 $log $l }

# Pares http → https (el orden importa: los más largos primero)
$mapa = [ordered]@{
  "http://${Ip}:8000" = "https://${Ip}:8443"
  "http://${Ip}:8100" = "https://${Ip}:8543"
  "http://${Ip}:3000" = "https://${Ip}"
  "http://${Ip}:3001" = "https://${Ip}:3443"
}
if ($Revertir) { $m2 = [ordered]@{}; foreach ($k in $mapa.Keys) { $m2[$mapa[$k]] = $k }; $mapa = $m2 }
function Convert-Urls([string]$t) {
  foreach ($k in $mapa.Keys) { $t = [regex]::Replace($t, [regex]::Escape($k) + '(?![0-9:])', $mapa[$k].Replace('$', '$$')) }
  $t
}

Write-Paso "== Cambio a $(if ($Revertir) { 'HTTP' } else { 'HTTPS' }) =="
& powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar https-antes | Select-Object -First 1

# 1. Supabase: .env de cada stack en la distro (respaldo .antes-https la primera vez)
$stacks = @(
  @{ Dir = '/srv/jrm-tms'; Proyecto = 'jrm-tms'; App = "https://${Ip}"; AppHttp = "http://${Ip}:3000"; Db = 'supabase-db'; Puerto = 5432; Servicios = @() },
  @{ Dir = '/srv/jrm-wms'; Proyecto = 'jrm-wms'; App = "https://${Ip}:3443"; AppHttp = "http://${Ip}:3001"; Db = 'wms-db'; Puerto = 5433; Servicios = @('db', 'auth', 'rest', 'realtime', 'storage', 'imgproxy', 'api-gw') }  # WMS mínimo (crear-stack-wms.ps1)
)
foreach ($s in $stacks) {
  $envTxt = (wsl.exe -d OnPremDocker -u root -- cat "$($s.Dir)/.env") -join "`n"
  if ($LASTEXITCODE) { throw "No se pudo leer $($s.Dir)/.env" }
  $nuevo = Convert-Urls $envTxt
  # Redirecciones de inicio de sesión: ambas formas mientras dura el cambio
  $red = if ($Revertir) { "$($s.AppHttp)/**" } else { "$($s.App)/**,$($s.AppHttp)/**" }
  $nuevo = [regex]::Replace($nuevo, '(?m)^ADDITIONAL_REDIRECT_URLS=.*$', "ADDITIONAL_REDIRECT_URLS=$red")
  if ($nuevo -ne $envTxt) {
    $tmp = Join-Path $env:TEMP "onprem-env-$($s.Proyecto)"
    [IO.File]::WriteAllText($tmp, $nuevo.TrimEnd() + "`n", (New-Object Text.UTF8Encoding $false))
    $wtmp = '/mnt/' + $tmp.Substring(0, 1).ToLower() + ($tmp.Substring(2) -replace '\\', '/')
    wsl.exe -d OnPremDocker -u root -- sh -c "[ -f $($s.Dir)/.env.antes-https ] || cp $($s.Dir)/.env $($s.Dir)/.env.antes-https; cat $wtmp > $($s.Dir)/.env; chmod 600 $($s.Dir)/.env"
    Remove-Item $tmp
    if ($LASTEXITCODE) { throw "No se pudo escribir $($s.Dir)/.env" }
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    wsl.exe -d OnPremDocker -u root --cd $s.Dir -- docker compose -p $s.Proyecto up -d @($s.Servicios) 2>&1 | Where-Object { "$_" -match 'Recreat|Started|Error' } | ForEach-Object { Write-Paso "   $_" }
    $ErrorActionPreference = $prev
    Write-Paso "1. $($s.Proyecto): URLs actualizadas y servicios recreados."
  } else { Write-Paso "1. $($s.Proyecto): ya estaba." }

  # 2. URLs de Storage guardadas en las filas de public
  $pares = @($mapa.Keys | Where-Object { $_ -match ':(8000|8100|8443|8543)$' })
  foreach ($de in $pares) {
    $a = $mapa[$de]
    $sql = @"
do `$`$ declare r record; n bigint; total bigint := 0; begin
  for r in select c.table_name, c.column_name, c.data_type, c.udt_name from information_schema.columns c
           join information_schema.tables t on t.table_schema=c.table_schema and t.table_name=c.table_name and t.table_type='BASE TABLE'
           where c.table_schema='public' and c.is_generated='NEVER' and c.is_identity='NO' and (c.data_type in ('text','character varying','jsonb') or c.udt_name in ('_text','_varchar'))
             and not (c.table_name='app_versions' and c.column_name='installer_url') loop
    begin
      execute format('update public.%I set %I = replace(%I::text, %L, %L)::%s where strpos(%I::text, %L) > 0',
        r.table_name, r.column_name, r.column_name, '$de/storage/', '$a/storage/',
        case when r.data_type='jsonb' then 'jsonb' when r.udt_name='_text' then 'text[]' when r.udt_name='_varchar' then 'varchar[]' else 'text' end,
        r.column_name, '$de/storage/');
      get diagnostics n = row_count; total := total + n;
    exception when others then raise warning 'URL no reescrita en %.%: %', r.table_name, r.column_name, sqlerrm;
    end;
  end loop;
  raise notice 'filas: %', total;
end `$`$;
"@
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $sql | docker exec -i -e PGOPTIONS='-c session_replication_role=replica' $s.Db psql -U supabase_admin -p $s.Puerto -d postgres -X -q -v ON_ERROR_STOP=1 2>&1 | ForEach-Object { Write-Paso "2. $($s.Proyecto) $de → ${a}: $("$_".Trim())" }
    $ErrorActionPreference = $prev
  }
}

# 3. Apps: .env.local y compilación
foreach ($app in 'C:\JRM-OnPrem\app', 'C:\JRM-OnPrem\wms-app') {
  $f = Join-Path $app '.env.local'
  $txt = [IO.File]::ReadAllText($f)
  $nuevo = Convert-Urls $txt
  if ($nuevo -ne $txt) {
    if (-not (Test-Path "$f.antes-https")) { Copy-Item $f "$f.antes-https" }
    [IO.File]::WriteAllText($f, $nuevo, (New-Object Text.UTF8Encoding $false))
    Write-Paso "3. $f actualizado."
  }
  if (-not $SinCompilar) {
    Write-Paso "3. Compilando $app (unos minutos)..."
    Push-Location $app
    try {
      $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      & npm run build *> (Join-Path 'C:\JRM-OnPrem\logs' "build-$(Split-Path $app -Leaf).log")
      $code = $LASTEXITCODE; $ErrorActionPreference = $prev
    } finally { Pop-Location }
    if ($code) { throw "Falló la compilación de $app (ver C:\JRM-OnPrem\logs\build-$(Split-Path $app -Leaf).log)" }
    Write-Paso "3. $app compilada."
  }
}

& powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar https-antes | Select-Object -First 1
Write-Paso "CAMBIO_HTTPS_OK$(if ($Revertir) { ' (revertido a HTTP)' }). Falta: admin-https.ps1 como administrador para reiniciar las apps."

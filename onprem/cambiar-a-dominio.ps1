# Pasa el TMS local de la IP a nombres de dominio (fase 4): https://10.30.100.13 → https://tms.<dominio> y
# https://10.30.100.13:8443 → https://api-tms.<dominio>; oficina.<dominio> es el panel desde afuera (tras Access). Hace falta para el túnel: la app del conductor y los enlaces
# de seguimiento abren desde internet, y la app y Supabase tienen que darles direcciones que existan afuera.
#   powershell -ExecutionPolicy Bypass -File onprem\cambiar-a-dominio.ps1 [-Revertir] [-SinCompilar]
# Requisitos:
#   - Este servidor resuelve los nombres a sí mismo: tunel\hosts-oficina.ps1 (administrador). Igual en cada PC de
#     oficina, o en el DNS del router; si no, esas PC dependen de internet y del túnel para entrar.
#   - Ya en HTTPS interno (cambiar-a-https.ps1 + admin-https.ps1).
# Después: admin-https.ps1 (administrador) para reiniciar las apps. Los usuarios vuelven a iniciar sesión una vez
# (la cookie cambia de nombre con el dominio). El WMS se queda en la IP: no sale por el túnel.
# Reversible con -Revertir. Las direcciones por IP siguen funcionando en Caddy durante y después del cambio.
param([switch]$Revertir, [switch]$SinCompilar, [string]$Ip = '10.30.100.13', [string]$Dominio = 'jrmlogistica.com')
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib\docker.ps1"
$log = 'C:\JRM-OnPrem\logs\cambiar-a-dominio.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
function Write-Paso([string]$t) { $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t"; Write-Host $l; Add-Content -Encoding utf8 $log $l }
$app = "https://tms.$Dominio"; $api = "https://api-tms.$Dominio"

# Pares (los más largos primero; el lookahead evita tocar https://IP:8443 al cambiar https://IP)
$mapa = [ordered]@{ "https://${Ip}:8443" = $api; "https://${Ip}" = $app }
if ($Revertir) { $m2 = [ordered]@{}; foreach ($k in $mapa.Keys) { $m2[$mapa[$k]] = $k }; $mapa = $m2 }
function Convert-Urls([string]$t) {
  foreach ($k in $mapa.Keys) { $t = [regex]::Replace($t, [regex]::Escape($k) + '(?![0-9:.a-z-])', $mapa[$k].Replace('$', '$$')) }
  $t
}

Write-Paso "== Cambio a $(if ($Revertir) { 'IP' } else { "dominio $Dominio" }) =="
& powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar dominio-antes | Select-Object -First 1

if (-not $Revertir) {
  # 0. Los nombres deben resolver a este servidor (si no, la app llamaría a Supabase por internet)
  foreach ($h in "tms.$Dominio", "api-tms.$Dominio", "oficina.$Dominio") {
    $r = try { ([Net.Dns]::GetHostAddresses($h) | Select-Object -First 1).IPAddressToString } catch { '' }
    if ($r -ne $Ip) { throw "$h resuelve a '$r', no a $Ip. Corre antes: onprem\tunel\hosts-oficina.ps1 (administrador)." }
  }
  # 1. Caddy: sitios por nombre (certificados de la raíz interna)
  $caddy = (Get-Content -Raw -Encoding utf8 "$PSScriptRoot\https\Caddyfile").Replace("`r`n", "`n")
  $tmp = Join-Path $env:TEMP 'onprem-Caddyfile'
  [IO.File]::WriteAllText($tmp, $caddy, (New-Object Text.UTF8Encoding $false))
  & $script:OnPremWsl -d OnPremDocker -u root -- sh -c "cp '$(ConvertTo-OnPremRutaWsl $tmp)' /srv/onprem-https/Caddyfile && cd /srv/onprem-https && (grep -q '^ONPREM_DOMINIO=' .env || echo 'ONPREM_DOMINIO=$Dominio' >> .env) && docker compose up -d --force-recreate"
  Remove-Item $tmp
  if ($LASTEXITCODE) { throw 'No se pudo actualizar Caddy.' }
  Start-Sleep -Seconds 5
  $code = & curl.exe -s -o NUL -w '%{http_code}' --ssl-no-revoke --max-time 20 "$api/auth/v1/health"
  if ($code -ne '401' -and $code -ne '200') { throw "Caddy no responde por $api (código $code)." }
  Write-Paso "1. Caddy sirve $app y $api dentro de la red."
}

# 2. Supabase del TMS: URLs y redirecciones (respaldo .antes-dominio la primera vez)
$dir = '/srv/jrm-tms'
$envTxt = (& $script:OnPremWsl -d OnPremDocker -u root -- cat "$dir/.env") -join "`n"
if ($LASTEXITCODE) { throw "No se pudo leer $dir/.env" }
$nuevo = Convert-Urls $envTxt
$red = if ($Revertir) { "https://${Ip}/**,http://${Ip}:3000/**" } else { "$app/**,https://oficina.$Dominio/**,https://${Ip}/**" }
$nuevo = [regex]::Replace($nuevo, '(?m)^ADDITIONAL_REDIRECT_URLS=.*$', "ADDITIONAL_REDIRECT_URLS=$red")
if ($nuevo -ne $envTxt) {
  $tmp = Join-Path $env:TEMP 'onprem-env-tms'
  [IO.File]::WriteAllText($tmp, $nuevo.TrimEnd() + "`n", (New-Object Text.UTF8Encoding $false))
  & $script:OnPremWsl -d OnPremDocker -u root -- sh -c "[ -f $dir/.env.antes-dominio ] || cp $dir/.env $dir/.env.antes-dominio; cat '$(ConvertTo-OnPremRutaWsl $tmp)' > $dir/.env; chmod 600 $dir/.env"
  Remove-Item $tmp
  if ($LASTEXITCODE) { throw "No se pudo escribir $dir/.env" }
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  & $script:OnPremWsl -d OnPremDocker -u root --cd $dir -- docker compose -p jrm-tms up -d 2>&1 | Where-Object { "$_" -match 'Recreat|Started|Error' } | ForEach-Object { Write-Paso "   $_" }
  $ErrorActionPreference = $prev
  Write-Paso '2. jrm-tms: URLs actualizadas y servicios recreados.'
} else { Write-Paso '2. jrm-tms: ya estaba.' }

# 3. URLs de Storage guardadas en filas de public
$de = @($mapa.Keys)[0]; $a = $mapa[$de]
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
$sql | docker exec -i -e PGOPTIONS='-c session_replication_role=replica' supabase-db psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 2>&1 | ForEach-Object { Write-Paso "3. $de → ${a}: $("$_".Trim())" }
$ErrorActionPreference = $prev

# 4. App del TMS: .env.local y compilación
$f = 'C:\JRM-OnPrem\app\.env.local'
$txt = [IO.File]::ReadAllText($f)
$nuevo = Convert-Urls $txt
# Enlaces que salen de la empresa (seguimiento, terceros): siempre por el nombre público, aunque se creen desde
# la IP o desde oficina.<dominio> (src/lib/url-publica.ts)
$nuevo = [regex]::Replace($nuevo, '(?m)^NEXT_PUBLIC_URL_PUBLICA=.*\r?\n?', '')
if (-not $Revertir) { $nuevo = $nuevo.TrimEnd() + "`r`nNEXT_PUBLIC_URL_PUBLICA=$app`r`n" }
if ($nuevo -ne $txt) {
  if (-not (Test-Path "$f.antes-dominio")) { Copy-Item $f "$f.antes-dominio" }
  [IO.File]::WriteAllText($f, $nuevo, (New-Object Text.UTF8Encoding $false))
  Write-Paso "4. $f actualizado."
}
if (-not $SinCompilar) {
  Write-Paso '4. Compilando la app del TMS (unos minutos)...'
  Push-Location 'C:\JRM-OnPrem\app'
  try {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    & npm run build *> 'C:\JRM-OnPrem\logs\build-app-dominio.log'
    $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  } finally { Pop-Location }
  if ($code) { throw 'Falló la compilación (ver C:\JRM-OnPrem\logs\build-app-dominio.log).' }
  Write-Paso '4. App compilada.'
}

& powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar dominio-antes | Select-Object -First 1
Write-Paso "CAMBIO_DOMINIO_OK$(if ($Revertir) { ' (revertido a IP)' }). Falta: admin-https.ps1 como administrador para reiniciar las apps."

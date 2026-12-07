# Copia datos de PRUEBA desde una base de Supabase en la nube al Supabase local, SOLO EN LECTURA.
# La lectura usa pg_dump con default_transaction_read_only=on: la sesión de la nube no puede escribir nada.
# Uso (en la PC servidor, después de instalar.ps1):
#   powershell -ExecutionPolicy Bypass -File onprem\copiar-produccion.ps1
# Pide la cadena de conexión (Supabase > Project Settings > Database > Connection string, modo "Session").
# Reemplaza por completo el esquema public de la base LOCAL. No copia: archivos de Storage, tareas pg_cron.
param([string]$Contenedor = 'supabase-db')
$ErrorActionPreference = 'Stop'

$seguro = Read-Host 'Cadena de conexión de la base en la nube (postgresql://...)' -AsSecureString
$origen = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro))
if ($origen -notmatch '^postgres(ql)?://') { throw 'La cadena debe empezar con postgresql://' }

# pg_dump 17 (imagen oficial postgres:17) lee bases de la nube en versión 15 o 17; formato SQL plano para
# que el psql del Supabase local pueda cargarlo aunque su versión sea menor.
$tmp = Join-Path $env:TEMP "jrm-copia-$(Get-Random)"
New-Item -ItemType Directory $tmp | Out-Null
function Leer([string]$archivo, [string[]]$opciones) {
  docker run --rm -e 'PGOPTIONS=-c default_transaction_read_only=on' -v "${tmp}:/out" postgres:17 pg_dump $origen @opciones -f "/out/$archivo"
  if ($LASTEXITCODE) { throw "Falló la lectura ($archivo). Revise la cadena de conexión." }
  docker cp "$tmp\$archivo" "${Contenedor}:/tmp/$archivo"
  if ($LASTEXITCODE) { throw "No se pudo pasar $archivo al contenedor $Contenedor" }
}
function Local([string]$sql) {
  docker exec $Contenedor psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c $sql
  if ($LASTEXITCODE) { throw "Falló en la base local: $sql" }
}

try {
  Write-Host '1/4 Leyendo esquema y datos de public (solo lectura)...'
  Leer 'public.sql' @('--schema=public', '--no-owner')
  Write-Host '2/4 Leyendo usuarios (auth) y buckets de Storage (solo lectura)...'
  Leer 'auth.sql' @('--data-only', '--table=auth.users', '--table=auth.identities', '--table=storage.buckets')
} finally { Remove-Item -Recurse -Force $tmp }

Write-Host '3/4 Reemplazando public en la base LOCAL...'
Local 'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;'
# Sin ON_ERROR_STOP: avisos como "schema public already exists" o parámetros de otra versión son esperables
docker exec $Contenedor sh -c 'psql -U postgres -d postgres -q -f /tmp/public.sql > /dev/null 2> /tmp/restore-public.log; true'

Write-Host '4/4 Cargando usuarios y buckets...'
Local 'TRUNCATE auth.identities, auth.users CASCADE; DELETE FROM storage.buckets;'
docker exec $Contenedor sh -c "PGOPTIONS='-c session_replication_role=replica' psql -U postgres -d postgres -q -f /tmp/auth.sql > /dev/null 2> /tmp/restore-auth.log; true"

docker exec $Contenedor rm -f /tmp/public.sql /tmp/auth.sql
$errores = docker exec $Contenedor sh -c 'grep -h "ERROR" /tmp/restore-public.log /tmp/restore-auth.log'
$conteo = docker exec $Contenedor psql -U postgres -d postgres -tAc "select (select count(*) from information_schema.tables where table_schema='public') || ' tablas, ' || (select count(*) from auth.users) || ' usuarios'"
Write-Host "Copia terminada: $conteo"
if ($errores) {
  Write-Warning "La carga reportó $(@($errores).Count) error(es). Detalle: docker exec $Contenedor cat /tmp/restore-public.log /tmp/restore-auth.log"
  $errores | Select-Object -First 15 | ForEach-Object { Write-Host "  $_" }
}
Write-Host 'Las tareas programadas (pg_cron) NO se copiaron: la copia local no envía correos ni recalcula nada hasta activarlas.'

# Copia datos de PRUEBA desde una base de Supabase en la nube al Supabase local, SOLO EN LECTURA en la nube.
#   powershell -ExecutionPolicy Bypass -File onprem\copiar-produccion.ps1                 # TMS (pide la cadena 1 vez)
#   powershell -ExecutionPolicy Bypass -File onprem\copiar-produccion.ps1 -SoloInforme    # solo tamaños y pg_cron
#   ... -SoloRestaurar                                                                     # recarga lo ya descargado
#
# Por qué así (7-dic-2026): un único pg_dump de toda la base por el pooler se cortó a los 28 min dentro de una tabla
# grande («SSL connection has been closed unexpectedly») y había que empezar de cero. Ahora:
#   - la sesión de la nube es de solo lectura (default_transaction_read_only=on) y usa keepalive;
#   - primero el esquema, luego los datos TABLA POR TABLA (de la más chica a la más grande), 3 reintentos, y se
#     retoma donde quedó: lo ya leído se conserva en C:\JRM-OnPrem\copias\<Nombre>\datos;
#   - una sola conexión a la vez para no cargar la base de producción;
#   - la cadena se pide una vez y queda cifrada con DPAPI en C:\JRM-OnPrem\secretos (fuera de git).
# En la base LOCAL reemplaza por completo el esquema public; después recrea las políticas de storage.objects (las
# borra el DROP SCHEMA public CASCADE), ajusta las secuencias y reescribe las URLs absolutas de Storage a la URL local.
# Nota PowerShell 5.1: no pasar comillas dobles dentro de argumentos a docker (se pierden); en sh se usan comillas
# simples y `set -f` para que los ? y & de la cadena no se interpreten.
param(
  [string]$Secreto = 'nube-tms',
  [string]$Contenedor = 'supabase-db',
  [string]$Nombre = 'tms',
  [string]$UrlLocal,                  # por defecto, NEXT_PUBLIC_SUPABASE_URL de .env.local
  [switch]$SoloInforme,
  [switch]$SoloRestaurar,
  [string[]]$Esquemas = @('public'),  # WMS: public y wms_private
  [string[]]$SinDatos = @(),          # tablas de public cuyo contenido no se copia (solo estructura)
  [string]$RedDocker                  # solo para pruebas: red docker del origen (p. ej. jrm-tms_default)
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib\docker.ps1"  # docker = motor de la distro OnPremDocker
. "$PSScriptRoot\lib\secretos.ps1"
$repo = Split-Path $PSScriptRoot -Parent
$dir = "C:\JRM-OnPrem\copias\$Nombre"
New-Item -ItemType Directory -Force "$dir\datos" | Out-Null
$log = Join-Path $dir 'copia.log'
function Write-Paso([string]$t) { $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t"; Write-Host $l; Add-Content -Encoding utf8 $log $l }

$Esquemas = @($Esquemas -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })  # con -File llega como un solo texto
if ($Esquemas | Where-Object { $_ -notmatch '^[a-z_][a-z0-9_]*$' }) { throw 'Nombre de esquema inválido' }
$esqArgs = ($Esquemas | ForEach-Object { "--schema=$_" }) -join ' '
$esqLista = ($Esquemas | ForEach-Object { "'$_'" }) -join ','
# Archivo de datos de una tabla: «tabla» si es de public (compatible con copias anteriores), «esquema.tabla» si no.
function Get-NombreCompleto([string]$t) { if ($t.Contains('.')) { $t } else { "public.$t" } }

if (-not $UrlLocal) {
  $envLocal = Join-Path $repo '.env.local'
  if (Test-Path $envLocal) { $UrlLocal = @((Get-Content $envLocal) -match '^NEXT_PUBLIC_SUPABASE_URL=') -replace '^NEXT_PUBLIC_SUPABASE_URL=', '' | Select-Object -First 1 }
}

# Contenedor auxiliar con pg_dump/psql 17. La cadena entra por variable de entorno (-e ORIGEN), no en la línea de comandos.
$aux = "onprem-copia-$Nombre"
function Remove-Aux {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  docker rm -f $aux 2>&1 | Out-Null
  $ErrorActionPreference = $prev
}
function Start-Aux {
  Remove-Aux
  $cad = Get-OnPremSecreto $Secreto "Cadena de conexión de la base en la nube para '$Nombre' (postgresql://..., modo Session)"
  if ($cad -notmatch '^postgres(ql)?://') { Remove-OnPremSecreto $Secreto; throw 'La cadena debe empezar con postgresql://' }
  $sep = if ($cad.Contains('?')) { '&' } else { '?' }
  $env:ORIGEN = "$cad${sep}keepalives=1&keepalives_idle=30&keepalives_interval=10&keepalives_count=6&connect_timeout=30&application_name=onprem-copia-solo-lectura"
  $env:PGOPTIONS = '-c default_transaction_read_only=on -c statement_timeout=0'
  $red = if ($RedDocker) { @('--network', $RedDocker) } else { @() }
  try { docker run -d --name $aux @red -e ORIGEN -e PGOPTIONS -v "${dir}:/out" postgres:17 sleep infinity | Out-Null }
  finally { Remove-Item Env:ORIGEN, Env:PGOPTIONS -ErrorAction SilentlyContinue }
  if ($LASTEXITCODE) { throw 'No se pudo iniciar el contenedor auxiliar postgres:17' }
}
function Invoke-Nube([string]$sql) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  # El pooler de algunos proyectos ignora PGOPTIONS (10-dic, WMS: «solo lectura: off»). Por eso cada sesión fija
  # además el modo solo lectura con SET antes de la consulta (-q oculta el «SET»). pg_dump ya usa transacciones READ ONLY.
  # Tope de 2 min y reintento si la red corta (código 124 = timeout, 2 = conexión perdida); un error de SQL (3) no se reintenta.
  foreach ($intento in 1..4) {
    $r = "set default_transaction_read_only = on;`n$sql" | docker exec -i $aux sh -c 'set -f; timeout 120 psql $ORIGEN -X -q -At -v ON_ERROR_STOP=1 2>&1'
    $code = $LASTEXITCODE
    if ($code -ne 124 -and $code -ne 2) { break }
    Start-Sleep (5 * $intento)
  }
  $ErrorActionPreference = $prev
  if ($code) {
    $txt = ($r | Out-String)
    if ($txt -match 'password authentication failed|Tenant or user not found') { Remove-OnPremSecreto $Secreto; throw "La nube rechazó la cadena guardada; se borró para volver a pedirla. $txt" }
    throw "Falló la consulta en la nube: $txt"
  }
  $r
}
function Invoke-Dump([string]$argsDump, [string]$archivo) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  # timeout: con el pooler del WMS un pg_dump quedó colgado 14 min sin llegar a la base (10-dic). A los 20 min se corta
  # y entra el reintento (la tabla más grande del TMS tardó 2 min).
  docker exec $aux sh -c "set -f; timeout 1200 pg_dump `$ORIGEN $argsDump -f /out/$archivo.tmp && mv /out/$archivo.tmp /out/$archivo" 2>&1 | ForEach-Object { Write-Paso "   pg_dump: $_" }
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  return ($code -eq 0)
}
# Datos de UNA tabla con COPY directo (10-dic): pg_dump relee todo el catálogo por cada tabla (~10 s y consultas
# pesadas a pg_depend) y con el pooler del WMS esas consultas se colgaban o cortaban. COPY es una sola consulta.
# El archivo queda igual que el de pg_dump --data-only: «COPY t (cols) FROM stdin;», filas en texto y «\.».
# $cols: columnas no generadas, ya con quote_ident (las generadas no se pueden cargar, igual que hace pg_dump).
#
# Tablas grandes (más de $PaginasPorParte páginas de 8 kB): la conexión se cortaba a los ~2 min de descarga
# («Connection timed out», 10-dic, apt_movements 350 MB). Se leen por rangos de ctid (TID Range Scan, PG14+), cada
# parte en su archivo .parte; un reintento solo repite las partes que faltan. La última parte no tiene tope.
$PaginasPorParte = if ($env:ONPREM_PAGINAS_PARTE) { [int]$env:ONPREM_PAGINAS_PARTE } else { 500 }
function Invoke-CopiaTabla([string]$t, [string]$cols, [long]$paginas = 0) {
  if ($paginas -gt $PaginasPorParte) { return (Invoke-CopiaTablaPorPartes $t $cols $paginas) }
  $q = Get-NombreCompleto $t
  New-Item -ItemType Directory -Force "$dir\cmd" | Out-Null
  $utf8 = New-Object Text.UTF8Encoding $false
  [IO.File]::WriteAllText("$dir\cmd\$t.sql", "set default_transaction_read_only = on;`nset client_encoding = 'UTF8';`ncopy (select $cols from $q) to stdout;`n", $utf8)
  [IO.File]::WriteAllText("$dir\cmd\$t.head", "COPY $q ($cols) FROM stdin;`n", $utf8)
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  docker exec $aux sh -c "set -f; rm -f /out/datos/$t.data; timeout 1200 psql `$ORIGEN -X -q -v ON_ERROR_STOP=1 -f /out/cmd/$t.sql > /out/datos/$t.data && { cat /out/cmd/$t.head /out/datos/$t.data; printf '\\.\n'; } > /out/datos/$t.sql.tmp && mv /out/datos/$t.sql.tmp /out/datos/$t.sql; c=`$?; rm -f /out/datos/$t.data; exit `$c" 2>&1 | ForEach-Object { Write-Paso "   copy: $_" }
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  return ($code -eq 0)
}
function Invoke-CopiaTablaPorPartes([string]$t, [string]$cols, [long]$paginas) {
  $q = Get-NombreCompleto $t
  New-Item -ItemType Directory -Force "$dir\cmd" | Out-Null
  $utf8 = New-Object Text.UTF8Encoding $false
  $n = [int][Math]::Ceiling($paginas / $PaginasPorParte)
  for ($k = 0; $k -lt $n; $k++) {
    $desde = [long]$k * $PaginasPorParte
    # El nombre lleva la página inicial: las partes se unen en orden de nombre.
    $parte = '{0}.{1:D9}.parte' -f $t, $desde
    if (Test-Path "$dir\datos\$parte") { continue }
    $filtro = if ($k -eq $n - 1) { "ctid >= '($desde,0)'::tid" } else { "ctid >= '($desde,0)'::tid and ctid < '($($desde + $PaginasPorParte),0)'::tid" }
    [IO.File]::WriteAllText("$dir\cmd\$t.sql", "set default_transaction_read_only = on;`nset client_encoding = 'UTF8';`ncopy (select $cols from $q where $filtro) to stdout;`n", $utf8)
    # Cortes de red al azar (1 de cada 10-20 lecturas, 10-dic): cada parte (~4 MB, segundos) tiene tope de 2 min
    # y hasta 6 reintentos inmediatos antes de rendirse.
    $ok = $false
    foreach ($intento in 1..6) {
      $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      $salida = docker exec $aux sh -c "set -f; timeout 120 psql `$ORIGEN -X -q -v ON_ERROR_STOP=1 -f /out/cmd/$t.sql > /out/datos/$parte.data && mv /out/datos/$parte.data /out/datos/$parte" 2>&1
      $code = $LASTEXITCODE; $ErrorActionPreference = $prev
      if ($code -eq 0) { $ok = $true; break }
      Write-Paso "      ${t}: parte $($k + 1)/$n, intento $intento cortado ($(@($salida) | Select-Object -Last 1))"
      Start-Sleep (5 * $intento)
    }
    if (-not $ok) { return $false }
    if (($k + 1) % 10 -eq 0 -or $k -eq $n - 1) { Write-Paso ('      {0}: parte {1}/{2}' -f $t, ($k + 1), $n) }
  }
  [IO.File]::WriteAllText("$dir\cmd\$t.head", "COPY $q ($cols) FROM stdin;`n", $utf8)
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  docker exec $aux sh -c "{ cat /out/cmd/$t.head; cat /out/datos/$t.*.parte; printf '\\.\n'; } > /out/datos/$t.sql.tmp && mv /out/datos/$t.sql.tmp /out/datos/$t.sql && rm -f /out/datos/$t.*.parte" 2>&1 | ForEach-Object { Write-Paso "   unir: $_" }
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  return ($code -eq 0)
}
# En el Supabase local, postgres NO es superusuario: no puede usar session_replication_role (cargar sin disparadores
# ni llaves foráneas) ni borrar en storage. Para eso se usa supabase_admin. El esquema se carga como postgres para que
# las tablas queden con el mismo dueño que en la nube.
function Invoke-Local([string]$sql, [string]$Rol = 'postgres') {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r = $sql | docker exec -i $Contenedor psql -U $Rol -d postgres -X -At -v ON_ERROR_STOP=1 2>&1
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  if ($code) { throw "Falló en la base local: $sql`n$($r | Out-String)" }
  $r | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] }
}

# Antes de pedir nada: Docker encendido y la base local en marcha (tras un reinicio Docker Desktop no arranca solo).
$prevEap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
docker info --format '{{.ServerVersion}}' 2>&1 | Out-Null; $dockerOk = ($LASTEXITCODE -eq 0)
$estadoDb = if ($dockerOk) { (docker inspect -f '{{.State.Health.Status}}' $Contenedor 2>$null | Out-String).Trim() } else { '' }
$ErrorActionPreference = $prevEap
if (-not $dockerOk) { Write-Host 'Docker no está encendido. Abra Docker Desktop, espere a que diga «Engine running» y vuelva a ejecutar este script.' -ForegroundColor Yellow; exit 1 }
if ($estadoDb -ne 'healthy') { Write-Host "La base local '$Contenedor' no está lista (estado: $estadoDb). Espere un minuto y vuelva a ejecutar." -ForegroundColor Yellow; exit 1 }

try {
  if (-not $SoloRestaurar) {
    Write-Paso "== Copia '$Nombre' (solo lectura en la nube) =="
    Start-Aux
    $soloLectura = Invoke-Nube 'show default_transaction_read_only'
    Write-Paso "Conectado. Versión de la nube: $(Invoke-Nube 'show server_version') · solo lectura: $soloLectura"
    if ($soloLectura -ne 'on') { throw 'La sesión en la nube no quedó en solo lectura: se detiene sin leer nada.' }

    # Informe: tamaños, filas estimadas y pg_cron (para decidir qué copiar y vigilar la carga en producción)
    $inf = Join-Path $dir "informe-nube-$(Get-Date -Format yyyyMMdd-HHmm).txt"
    "Base: $(Invoke-Nube 'select pg_size_pretty(pg_database_size(current_database()))')" | Set-Content -Encoding utf8 $inf
    "`n== Tablas de public por tamaño (tabla | total con índices | filas estimadas)" | Add-Content -Encoding utf8 $inf
    Invoke-Nube "select c.relname || ' | ' || pg_size_pretty(pg_total_relation_size(c.oid)) || ' | ' || greatest(c.reltuples,0)::bigint from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') order by pg_total_relation_size(c.oid) desc" | Add-Content -Encoding utf8 $inf
    "`n== pg_cron (jobname | horario | activo)" | Add-Content -Encoding utf8 $inf
    try { Invoke-Nube "select jobname || ' | ' || schedule || ' | ' || active from cron.job order by jobname" | Add-Content -Encoding utf8 $inf } catch { 'sin acceso a cron.job' | Add-Content -Encoding utf8 $inf }
    $tz = try { Invoke-Nube 'show cron.timezone' } catch { '?' }
    "`n== cron.timezone: $tz" | Add-Content -Encoding utf8 $inf
    Write-Paso "Informe de la nube: $inf"
    Get-Content $inf | Select-Object -First 20 | ForEach-Object { Write-Host "   $_" }
    if ($SoloInforme) { return }

    if (-not (Test-Path "$dir\esquema.sql")) {
      Write-Paso '1/5 Esquema de public...'
      if (-not (Invoke-Dump "--schema-only $esqArgs --no-owner" 'esquema.sql')) { throw 'Falló la lectura del esquema' }
    }

    $tablas = @(Invoke-Nube "select case when n.nspname='public' then c.relname else n.nspname || '.' || c.relname end from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ($esqLista) and c.relkind in ('r','p') and not c.relispartition order by pg_total_relation_size(c.oid)")
    $tablas | Set-Content -Encoding utf8 "$dir\tablas.txt"
    $columnas = @{}
    foreach ($l in @(Invoke-Nube "select case when n.nspname='public' then c.relname else n.nspname || '.' || c.relname end || E'\t' || string_agg(quote_ident(a.attname), ',' order by a.attnum) from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and a.attgenerated='' where n.nspname in ($esqLista) and c.relkind in ('r','p') and not c.relispartition group by n.nspname, c.relname")) {
      $k, $v = $l -split "`t", 2; $columnas[$k] = $v
    }
    $paginasDe = @{}
    foreach ($l in @(Invoke-Nube "select case when n.nspname='public' then c.relname else n.nspname || '.' || c.relname end || E'\t' || (pg_relation_size(c.oid) / 8192) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ($esqLista) and c.relkind in ('r','p') and not c.relispartition")) {
      $k, $v = $l -split "`t", 2; $paginasDe[$k] = [long]$v
    }
    Write-Paso "2/5 Datos de $($tablas.Count) tablas con COPY (se retoma si ya hay archivos)..."
    $i = 0
    foreach ($t in $tablas) {
      $i++
      if ($SinDatos -contains $t) { Write-Paso "   [$i/$($tablas.Count)] ${t}: sin datos (pedido)"; continue }
      if ($t -notmatch '^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$') { Write-Paso "   [$i/$($tablas.Count)] ${t}: nombre con caracteres especiales, se omite"; continue }
      if (Test-Path "$dir\datos\$t.sql") { continue }
      $ok = $false; $t0 = Get-Date
      if (-not $columnas[$t]) { throw "Sin lista de columnas para $t" }
      foreach ($intento in 1..5) {
        if (Invoke-CopiaTabla $t $columnas[$t] $paginasDe[$t]) { $ok = $true; break }
        Write-Paso "   ${t}: intento $intento falló; se reintenta en $(20 * $intento) s"
        Start-Sleep (20 * $intento)
      }
      if (-not $ok) { throw "No se pudo leer la tabla $t tras 5 intentos. Lo ya leído se conserva: vuelva a correr el script para seguir." }
      Write-Paso ('   [{0}/{1}] {2}: {3:N1} MB en {4:N0} s' -f $i, $tablas.Count, $t, ((Get-Item "$dir\datos\$t.sql").Length / 1MB), ((Get-Date) - $t0).TotalSeconds)
    }

    Write-Paso '3/5 Usuarios (auth), buckets, secuencias, políticas de Storage y conteos de la nube...'
    # Con COPY, igual que las tablas (pg_dump se colgaba en el catálogo con el pooler del WMS, 10-dic). Se leen a
    # datos/ y se mueven a auth.sql para que el paso de datos de public no las cargue otra vez.
    if (-not (Test-Path "$dir\auth.sql")) {
      $colsAuth = @{}
      foreach ($l in @(Invoke-Nube "select n.nspname || '.' || c.relname || E'\t' || string_agg(quote_ident(a.attname), ',' order by a.attnum) from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and a.attgenerated='' where (n.nspname, c.relname) in (('auth','users'),('auth','identities'),('storage','buckets')) group by n.nspname, c.relname")) {
        $k, $v = $l -split "`t", 2; $colsAuth[$k] = $v
      }
      $partesAuth = @()
      foreach ($t in 'auth.users', 'auth.identities', 'storage.buckets') {
        $ok = $false
        foreach ($intento in 1..5) { if (Invoke-CopiaTabla $t $colsAuth[$t]) { $ok = $true; break }; Start-Sleep (10 * $intento) }
        if (-not $ok) { throw "Falló la lectura de $t" }
        $partesAuth += Get-Content -Raw -Encoding UTF8 "$dir\datos\$t.sql"
        Remove-Item "$dir\datos\$t.sql"
      }
      [IO.File]::WriteAllText("$dir\auth.sql", ($partesAuth -join ''), (New-Object Text.UTF8Encoding $false))
    }
    # WriteAllLines crea el archivo aunque la consulta no devuelva filas (Set-Content no lo crea con una lista vacía).
    $utf8 = New-Object Text.UTF8Encoding $false
    [IO.File]::WriteAllLines("$dir\secuencias.sql", [string[]]@(Invoke-Nube "select format('select setval(%L, %s, %s);', quote_ident(schemaname) || '.' || quote_ident(sequencename), coalesce(last_value, start_value), case when last_value is null then 'false' else 'true' end) from pg_sequences where schemaname in ($esqLista)"), $utf8)
    [IO.File]::WriteAllLines("$dir\politicas-storage.sql", [string[]]@(Invoke-Nube "select format('drop policy if exists %I on storage.%I; create policy %I on storage.%I as %s for %s to %s%s%s;', policyname, tablename, policyname, tablename, permissive, cmd, array_to_string(roles, ', '), coalesce(' using (' || qual || ')', ''), coalesce(' with check (' || with_check || ')', '')) from pg_policies where schemaname='storage'"), $utf8)
    [IO.File]::WriteAllLines("$dir\nube-usuarios.txt", [string[]]@(Invoke-Nube 'select count(*) from auth.users'), $utf8)
    # Dueño de cada archivo de Storage (migrar-storage.ps1 lo restaura: al subir con service_role queda vacío) y
    # conteo por bucket como referencia de verificación.
    [IO.File]::WriteAllLines("$dir\storage-duenos.tsv", [string[]]@(Invoke-Nube "select bucket_id || E'\t' || name || E'\t' || coalesce(owner::text, '') || E'\t' || coalesce(owner_id, '') from storage.objects"), $utf8)
    [IO.File]::WriteAllLines("$dir\storage-nube-conteo.txt", [string[]]@(Invoke-Nube "select bucket_id || '|' || count(*) || '|' || coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects group by bucket_id order by bucket_id"), $utf8)
    Write-Paso "Lectura de la nube terminada: $((Get-ChildItem "$dir\datos" -Filter *.sql).Count) archivos de datos."
  }

  # Restaurar en la base LOCAL
  foreach ($f in 'esquema.sql', 'auth.sql', 'secuencias.sql', 'politicas-storage.sql') { if (-not (Test-Path "$dir\$f")) { throw "Falta $dir\$f. Corra la copia sin -SoloRestaurar." } }
  Write-Paso "4/5 Reemplazando public en la base LOCAL ($Contenedor)..."
  docker exec $Contenedor sh -c 'rm -rf /tmp/onprem-copia; mkdir -p /tmp/onprem-copia/datos'
  foreach ($f in 'esquema.sql', 'auth.sql', 'secuencias.sql', 'politicas-storage.sql') { docker cp "$dir\$f" "${Contenedor}:/tmp/onprem-copia/$f" | Out-Null }
  docker cp "$dir\datos\." "${Contenedor}:/tmp/onprem-copia/datos" | Out-Null
  if ($LASTEXITCODE) { throw "No se pudieron pasar los archivos al contenedor $Contenedor" }
  foreach ($e in $Esquemas | Where-Object { $_ -ne 'public' }) { Invoke-Local "DROP SCHEMA IF EXISTS $e CASCADE;" | Out-Null }
  Invoke-Local 'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;' | Out-Null
  # Usuarios y buckets ANTES de crear public: TRUNCATE ... CASCADE vaciaría toda tabla de public con llave hacia
  # auth.users (pasó el 10-dic: 78 tablas quedaron en 0). Con public recién vacío, la cascada no alcanza nada nuestro.
  # storage.protect_delete() impide borrar buckets por SQL; en modo replica no corren los disparadores (solo esta sesión).
  Invoke-Local 'SET session_replication_role = replica; TRUNCATE auth.identities, auth.users CASCADE; DELETE FROM storage.buckets;' -Rol supabase_admin | Out-Null
  docker exec $Contenedor sh -c "PGOPTIONS='-c session_replication_role=replica' psql -U supabase_admin -d postgres -X -q -f /tmp/onprem-copia/auth.sql > /dev/null 2> /tmp/onprem-copia/restore-auth.log; true"
  docker exec $Contenedor sh -c 'psql -U postgres -d postgres -X -q -f /tmp/onprem-copia/esquema.sql > /dev/null 2> /tmp/onprem-copia/restore-esquema.log; true'
  Write-Paso '   Datos tabla por tabla (sin disparadores ni llaves foráneas durante la carga)...'
  docker exec $Contenedor sh -c "for f in /tmp/onprem-copia/datos/*.sql; do PGOPTIONS='-c session_replication_role=replica' psql -U supabase_admin -d postgres -X -q -f `$f > /dev/null 2>> /tmp/onprem-copia/restore-datos.log; done; true"
  docker exec $Contenedor sh -c 'psql -U supabase_admin -d postgres -X -q -f /tmp/onprem-copia/secuencias.sql > /dev/null 2> /tmp/onprem-copia/restore-secuencias.log; true'
  docker exec $Contenedor sh -c 'psql -U supabase_admin -d postgres -X -q -f /tmp/onprem-copia/politicas-storage.sql > /dev/null 2> /tmp/onprem-copia/restore-politicas.log; true'

  # URLs absolutas de Storage de la nube -> URL local (solo en la base LOCAL), en cualquier columna text/jsonb/arreglo de public.
  if ($UrlLocal) {
    Write-Paso "5/5 Reescribiendo URLs de Storage de la nube a $UrlLocal ..."
    $patron = 'https://[a-z0-9]{20}\.supabase\.co/storage/'
    $sqlUrls = @"
do `$`$ declare r record; n bigint; total bigint := 0; begin
  for r in select c.table_name, c.column_name, c.data_type, c.udt_name from information_schema.columns c
           join information_schema.tables t on t.table_schema=c.table_schema and t.table_name=c.table_name and t.table_type='BASE TABLE'
           where c.table_schema='public' and c.is_generated='NEVER' and c.is_identity='NO' and (c.data_type in ('text','character varying','jsonb') or c.udt_name in ('_text','_varchar'))
             -- app_versions.installer_url exige https (la APK baja de la nube): no se reescribe.
             and not (c.table_name='app_versions' and c.column_name='installer_url') loop
    begin  -- cada columna en su propio bloque: una restricción que falle no deshace las demás
      execute format('update public.%I set %I = regexp_replace(%I::text, %L, %L, %L)::%s where %I::text ~ %L',
        r.table_name, r.column_name, r.column_name, '$patron', '$UrlLocal/storage/', 'g',
        case when r.data_type='jsonb' then 'jsonb' when r.udt_name='_text' then 'text[]' when r.udt_name='_varchar' then 'varchar[]' else 'text' end,
        r.column_name, '$patron');
      get diagnostics n = row_count; total := total + n;
    exception when others then
      raise warning 'URL no reescrita en %.%: %', r.table_name, r.column_name, sqlerrm;
    end;
  end loop;
  raise notice 'filas con URL de Storage reescrita: %', total;
end `$`$;
"@
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $sqlUrls | docker exec -i -e PGOPTIONS='-c session_replication_role=replica' $Contenedor psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 2>&1 | ForEach-Object { Write-Paso "   $_" }
    $ErrorActionPreference = $prev
  } else { Write-Paso '5/5 Sin URL local conocida: no se reescriben URLs de Storage (use -UrlLocal).' }

  # Verificación: filas por tabla en local contra las líneas de datos leídas de la nube
  $locales = @{}
  foreach ($f in Get-ChildItem "$dir\datos" -Filter *.sql) {
    $t = $f.BaseName
    $enArchivo = 0; $dentro = $false
    foreach ($l in [IO.File]::ReadLines($f.FullName)) { if ($dentro) { if ($l -eq '\.') { $dentro = $false } else { $enArchivo++ } } elseif ($l -like 'COPY *') { $dentro = $true } }
    $enLocal = [int64](Invoke-Local "select count(*) from $(Get-NombreCompleto $t)")
    $locales[$t] = "$enArchivo|$enLocal"
  }
  $distintas = @($locales.GetEnumerator() | Where-Object { ($_.Value -split '\|')[0] -ne ($_.Value -split '\|')[1] })
  $locales.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Name)|$($_.Value)" } | Set-Content -Encoding utf8 "$dir\verificacion-filas.txt"
  $resumen = Invoke-Local "select (select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE') || ' tablas, ' || (select count(*) from auth.users) || ' usuarios, ' || (select count(*) from storage.buckets) || ' buckets, ' || (select count(*) from pg_policies where schemaname='storage') || ' politicas de Storage'"
  $nubeUsuarios = if (Test-Path "$dir\nube-usuarios.txt") { (Get-Content "$dir\nube-usuarios.txt" | Select-Object -First 1) } else { '?' }
  Write-Paso "Copia terminada: $resumen (usuarios en la nube: $nubeUsuarios)."
  if ($distintas.Count) { Write-Warning "$($distintas.Count) tabla(s) con filas distintas entre lo leído y lo cargado: ver $dir\verificacion-filas.txt (leído|local)"; $distintas | Select-Object -First 15 | ForEach-Object { Write-Host "  $($_.Name): $($_.Value)" } }
  else { Write-Paso "Filas: las $($locales.Count) tablas coinciden con lo leído de la nube." }
  # «schema public already exists» es esperable (el esquema se recrea antes de cargar el volcado).
  # También esperables: el rol «staging_export» solo existe en la nube (GRANT a ese rol) y postgres local no puede
  # cambiar privilegios por defecto de roles de la plataforma. Se cuentan aparte, no son fallos de la copia.
  $conocidos = docker exec $Contenedor sh -c 'cat /tmp/onprem-copia/restore-*.log 2>/dev/null | grep ERROR | grep -c -e staging_export -e default.privileges'
  if ([int]$conocidos) { Write-Paso "   $conocidos avisos esperables (rol staging_export de la nube, privilegios por defecto de la plataforma)." }
  $errores = docker exec $Contenedor sh -c 'cat /tmp/onprem-copia/restore-*.log 2>/dev/null | grep ERROR | grep -v -e already.exists -e staging_export -e default.privileges | sort | uniq -c | sort -rn'
  if ($errores) {
    $errores | Set-Content -Encoding utf8 "$dir\errores-restore.txt"
    Write-Warning "La carga reportó errores (agrupados): $dir\errores-restore.txt"
    $errores | Select-Object -First 15 | ForEach-Object { Write-Host "  $_" }
  }
  # Como en la nube: el rol de servicio tiene 120 s por consulta (la ruta /api/apt/procesar cuenta con eso). La copia no
  # trae la configuración de roles y sin esto heredaba los 8 s de authenticator (10-dic: «APT clásico ... statement timeout»).
  Invoke-Local "alter role service_role set statement_timeout = '120s'; notify pgrst, 'reload config';" -Rol supabase_admin | Out-Null
  docker exec $Contenedor rm -rf /tmp/onprem-copia/datos /tmp/onprem-copia/esquema.sql /tmp/onprem-copia/auth.sql
  Write-Paso 'Las tareas programadas (pg_cron) NO se activaron: ver docs\onprem\inventario-pg-cron.md.'
} finally {
  Remove-Aux
}

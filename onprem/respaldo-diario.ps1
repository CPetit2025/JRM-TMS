# Respaldo diario de TMS y WMS locales (fase 2.g). Por cada sistema guarda:
#   <sistema>.dump            base completa (pg_dump -Fc como supabase_admin: public, auth, storage, vault, ...)
#   <sistema>-storage.tgz     archivos de Storage (/srv/<stack>/volumes/storage en la distro)
#   <sistema>-db-config.tgz   volumen db-config (llave pgsodium: sin ella vault no se descifra)
#   manifiesto.txt            tamaños, SHA-256 y filas por tabla de public al momento del respaldo
# en una carpeta por fecha bajo -Destino, y borra las de más de -Dias días.
#
#   Respaldar ahora:        powershell -ExecutionPolicy Bypass -File onprem\respaldo-diario.ps1
#   + probar restauración:  ... -ProbarRestauracion      (restaura en una base desechable y compara filas)
#   Programar 02:30 (admin): ... -Registrar              (tarea «OnPrem Respaldo diario», usuario actual, S4U)
#
# La tarea NO corre como SYSTEM: la distro OnPremDocker es del usuario que la instaló y SYSTEM no la ve.
# Recomendado: copiar además -Destino a otro equipo o disco (un respaldo en el mismo disco no protege de su falla).
param(
  [string]$Destino = 'C:\JRM-OnPrem\respaldos\diario',
  [int]$Dias = 14,
  [string[]]$Sistemas = @('tms', 'wms'),
  [switch]$ProbarRestauracion,
  [switch]$Registrar
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib\docker.ps1"  # docker = motor de la distro OnPremDocker
$Sistemas = @($Sistemas | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$log = 'C:\JRM-OnPrem\logs\respaldo.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
function Write-Paso([string]$t) { $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t"; Write-Host $l; Add-Content -Encoding utf8 $log $l }

$stacks = @{
  tms = @{ Contenedor = 'supabase-db'; Puerto = 5432; Storage = '/srv/jrm-tms/volumes/storage'; Config = 'jrm-tms_db-config' }
  wms = @{ Contenedor = 'wms-db';      Puerto = 5433; Storage = '/srv/jrm-wms/volumes/storage'; Config = 'jrm-wms_db-config' }
}

if ($Registrar) {
  $yo = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $args2 = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Destino `"$Destino`" -Dias $Dias -Sistemas $($Sistemas -join ',')"
  $accion = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $args2
  $disparo = New-ScheduledTaskTrigger -Daily -At '02:30'
  $ppal = New-ScheduledTaskPrincipal -UserId $yo -LogonType S4U -RunLevel Highest
  $conf = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName 'OnPrem Respaldo diario' -Action $accion -Trigger $disparo -Principal $ppal -Settings $conf -Force | Out-Null
  Write-Host "Tarea «OnPrem Respaldo diario» registrada: todos los días 02:30, usuario $yo (S4U), destino $Destino"
  return
}

function Invoke-Db([hashtable]$s, [string]$sql, [string]$db = 'postgres') {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r = $sql | docker exec -i $s.Contenedor psql -U supabase_admin -p $s.Puerto -d $db -X -q -At -v ON_ERROR_STOP=1 2>&1
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  if ($code) { throw "Falló en $($s.Contenedor)/${db}: $($r | Out-String)" }
  $r | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }
}
# Filas exactas por tabla de public (para comparar respaldo y restauración)
$sqlFilas = @'
do $$ declare r record; n bigint; begin
  create temp table _filas(t text, n bigint);
  for r in select c.relname from pg_class c join pg_namespace s on s.oid=c.relnamespace
           where s.nspname='public' and c.relkind in ('r','p') and not c.relispartition loop
    execute format('select count(*) from public.%I', r.relname) into n; insert into _filas values (r.relname, n);
  end loop; end $$;
select t || '|' || n from _filas order by t;
'@
function Invoke-Native([scriptblock]$b, [string]$que) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $out = & $b 2>&1; $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  if ($code) { throw "$que falló: $($out | Out-String)" }
}

# El montaje de C: en la distro (9p) puede quedar roto tras días encendida («Input/output error» en /mnt/c, 14-dic):
# sin él, docker cp y tar no escriben el respaldo. Se vuelve a montar si no responde.
$prevM = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
$okC = & $script:OnPremWsl -d OnPremDocker -u root --cd / -- sh -c 'ls /mnt/c/JRM-OnPrem >/dev/null 2>&1 && echo OK' 2>$null
if ("$okC" -notmatch 'OK') {
  & $script:OnPremWsl -d OnPremDocker -u root --cd / -- sh -c 'umount -l /mnt/c; mount -t drvfs C: /mnt/c -o metadata,uid=0,gid=0' 2>&1 | Out-Null
  $okC = & $script:OnPremWsl -d OnPremDocker -u root --cd / -- sh -c 'ls /mnt/c/JRM-OnPrem >/dev/null 2>&1 && echo OK' 2>$null
  Write-Paso "C: no respondía en la distro; montaje rehecho: $(if ("$okC" -match 'OK') { 'OK' } else { 'SIGUE FALLANDO' })"
}
$ErrorActionPreference = $prevM

$carpeta = Join-Path $Destino (Get-Date -Format 'yyyyMMdd-HHmm')
New-Item -ItemType Directory -Force $carpeta | Out-Null
$wslCarpeta = '/mnt/' + $carpeta.Substring(0, 1).ToLower() + ($carpeta.Substring(2) -replace '\\', '/')
$manifiesto = Join-Path $carpeta 'manifiesto.txt'
"Respaldo $(Get-Date -Format s) · equipo $env:COMPUTERNAME" | Set-Content -Encoding utf8 $manifiesto
$fallos = @()

foreach ($n in $Sistemas) {
  $s = $stacks[$n]; if (-not $s) { throw "Sistema desconocido: $n" }
  try {
    Write-Paso "== $n ($($s.Contenedor)) =="
    $filas = @(Invoke-Db $s $sqlFilas)
    $tmp = "/tmp/onprem-respaldo-$n.dump"
    Invoke-Native { docker exec $s.Contenedor pg_dump -U supabase_admin -p $s.Puerto -d postgres -Fc -Z 6 -f $tmp } 'pg_dump'
    Invoke-Native { docker cp "$($s.Contenedor):$tmp" (Join-Path $carpeta "$n.dump") } 'docker cp'
    Invoke-Native { docker exec $s.Contenedor rm -f $tmp } 'limpieza'
    # El archivo se puede leer: pg_restore lista su contenido
    Invoke-Native { docker cp (Join-Path $carpeta "$n.dump") "$($s.Contenedor):$tmp" } 'docker cp (verificación)'
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $objetos = (docker exec $s.Contenedor sh -c "pg_restore -l $tmp | grep -c ';'" 2>$null | Select-Object -First 1)
    docker exec $s.Contenedor rm -f $tmp 2>$null | Out-Null
    $ErrorActionPreference = $prev
    if ([int]$objetos -lt 100) { throw "El respaldo de $n no se puede leer (objetos: $objetos)" }

    Invoke-Native { wsl.exe -d OnPremDocker -u root -- tar czf "$wslCarpeta/$n-storage.tgz" -C $s.Storage . } 'tar storage'
    Invoke-Native { docker run --rm -v "$($s.Config):/c:ro" -v "${carpeta}:/out" alpine tar czf "/out/$n-db-config.tgz" -C /c . } 'tar db-config'

    "`n== $n" | Add-Content -Encoding utf8 $manifiesto
    foreach ($f in "$n.dump", "$n-storage.tgz", "$n-db-config.tgz") {
      $p = Join-Path $carpeta $f
      "{0} | {1:N1} MB | sha256 {2}" -f $f, ((Get-Item $p).Length / 1MB), (Get-FileHash $p -Algorithm SHA256).Hash | Add-Content -Encoding utf8 $manifiesto
    }
    "objetos en el dump: $objetos · tablas de public: $($filas.Count)" | Add-Content -Encoding utf8 $manifiesto
    $filas | ForEach-Object { "filas $_" } | Add-Content -Encoding utf8 $manifiesto
    Write-Paso ("   {0}.dump {1:N1} MB, {2} objetos, {3} tablas" -f $n, ((Get-Item (Join-Path $carpeta "$n.dump")).Length / 1MB), $objetos, $filas.Count)

    if ($ProbarRestauracion) {
      # Base desechable en el mismo contenedor: mismos roles y extensiones disponibles. pg_cron/pg_net solo existen en
      # la base «postgres», así que sus objetos fallan aquí (esperado); lo que importa son los datos.
      $db = 'onprem_prueba_restauracion'
      Invoke-Db $s "drop database if exists $db with (force); create database $db;" | Out-Null
      Invoke-Native { docker cp (Join-Path $carpeta "$n.dump") "$($s.Contenedor):$tmp" } 'docker cp (restauración)'
      $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      $salida = docker exec $s.Contenedor pg_restore -U supabase_admin -p $s.Puerto -d $db $tmp 2>&1 | ForEach-Object { "$_" }
      docker exec $s.Contenedor rm -f $tmp 2>$null | Out-Null
      $ErrorActionPreference = $prev
      $errores = @($salida | Where-Object { $_ -match 'ERROR' })
      $restauradas = @(Invoke-Db $s $sqlFilas $db)
      $usuarios = @(Invoke-Db $s 'select count(*) from auth.users' $db)[0]
      Invoke-Db $s "drop database $db with (force);" | Out-Null
      $dif = @(Compare-Object $filas $restauradas | ForEach-Object { "$($_.SideIndicator) $($_.InputObject)" })
      $res = "restauración de prueba: $($restauradas.Count) tablas, $usuarios usuarios, errores de pg_restore $($errores.Count), diferencias de filas $($dif.Count)"
      $res | Add-Content -Encoding utf8 $manifiesto
      $errores | Select-Object -First 15 | ForEach-Object { "   $_" } | Add-Content -Encoding utf8 $manifiesto
      $dif | Select-Object -First 15 | ForEach-Object { "   $_" } | Add-Content -Encoding utf8 $manifiesto
      Write-Paso "   $res"
      if ($dif.Count) { throw "La restauración de prueba de $n no coincide en filas (ver $manifiesto)" }
    }
  } catch {
    $fallos += $n; Write-Paso "   ERROR en ${n}: $($_.Exception.Message)"
  }
}

Get-ChildItem $Destino -Directory | Where-Object { $_.Name -match '^\d{8}-\d{4}$' -and $_.CreationTime -lt (Get-Date).AddDays(-$Dias) } | ForEach-Object {
  Remove-Item -Recurse -Force $_.FullName; Write-Paso "   borrado respaldo antiguo $($_.Name)"
}
if ($fallos) { Write-Paso "RESPALDO_ERROR ($($fallos -join ', ')) en $carpeta"; exit 1 }
Write-Paso "RESPALDO_OK $carpeta"

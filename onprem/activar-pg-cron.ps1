# Activa por grupos las tareas pg_cron de TMS y WMS locales (fase 2.d). Inventario y motivos:
# docs\onprem\inventario-pg-cron.md. Todas son internas (no llaman afuera ni envían correos).
#   powershell -ExecutionPolicy Bypass -File onprem\activar-pg-cron.ps1 -Sistema tms -Grupo A
#   ... -Sistema tms -Tarea inventario-recalculo        (una sola, p. ej. del grupo B pesado)
#   ... -Sistema tms -Pausar                            (pausa todas sin borrarlas)
#   ... -Sistema tms -Estado                            (tareas y últimas corridas)
# Grupo A: livianas o de negocio. Grupo B: recálculos pesados (activar de a una mirando memoria).
# Idempotente: cron.schedule con un nombre existente actualiza la tarea. Nota: copiar-produccion.ps1 reemplaza public,
# así que lo que generen estas tareas se pierde en la siguiente copia (el esquema cron no se toca).
param(
  [Parameter(Mandatory)][ValidateSet('tms', 'wms')][string]$Sistema,
  [ValidateSet('A', 'B')][string]$Grupo,
  [string]$Tarea,
  [switch]$Pausar,
  [switch]$Estado
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib\docker.ps1"
$db = @{ tms = @{ C = 'supabase-db'; P = 5432 }; wms = @{ C = 'wms-db'; P = 5433 } }[$Sistema]

$tareas = @{
  tms = @(
    @{ G = 'A'; N = 'cmms-preventive-scheduler'; H = '0 11 * * *'; Q = "SELECT public.run_preventive_scheduler('CRON')" },
    @{ G = 'A'; N = 'cmms-expire-traffic-fines'; H = '10 11 * * *'; Q = 'SELECT public.expire_traffic_fines()' },
    @{ G = 'A'; N = 'lease-envio-mensual'; H = '5 13 * * *'; Q = 'SELECT public.lease_envio_recordatorio()' },
    @{ G = 'A'; N = 'soporte-alertas'; H = '*/15 * * * *'; Q = 'SELECT public.soporte_alertas()' },
    @{ G = 'A'; N = 'desempeno-alertas'; H = '12 * * * *'; Q = 'SELECT public.desempeno_alertas()' },
    @{ G = 'A'; N = 'kpi-historial'; H = '25 11 * * *'; Q = 'SELECT public.kpi_historial_job()' },
    @{ G = 'A'; N = 'servicios-peso-apt'; H = '23 * * * *'; Q = 'SELECT public.servicios_sync_peso_apt(NULL)' },
    @{ G = 'A'; N = 'dispatch-midnight-lima'; H = '* * * * *'; Q = 'SELECT public.close_daily_dispatch_operations();' },
    @{ G = 'A'; N = 'transport-margin-expire'; H = '10 5 * * *'; Q = 'SELECT public.transport_margin_expire();' },
    @{ G = 'A'; N = 'hhee-rutas-fuera-de-horario'; H = '*/10 * * * *'; Q = 'SELECT public.hhee_auto_route_requests()' },
    @{ G = 'A'; N = 'kpi-equipos-cierre'; H = '7 * * * *'; Q = 'SELECT public.kpi_eq_job()' },
    @{ G = 'A'; N = 'fr-dt-004-gps'; H = '*/15 * * * *'; Q = 'SELECT public.dispatch_gps_milestones_job()' },
    @{ G = 'A'; N = 'fr-dt-004-aprender'; H = '40 10 * * *'; Q = 'SELECT public.geo_points_learn()' },
    @{ G = 'B'; N = 'apt-cache-turno'; H = '* * * * *'; Q = 'SELECT public.apt_read_cache_claim()' },
    @{ G = 'B'; N = 'apt-cache-lecturas'; H = '* * * * *'; Q = "SET statement_timeout='5min'; SELECT public.cron_recalculo_en_cola('cache');" },
    @{ G = 'B'; N = 'apt-modelo-estadia'; H = '* * * * *'; Q = "SET statement_timeout='5min'; SELECT public.cron_recalculo_en_cola('estadia');" },
    @{ G = 'B'; N = 'apt-modelo-flujo'; H = '* * * * *'; Q = "SET statement_timeout='5min'; SELECT public.cron_recalculo_en_cola('flujo');" },
    @{ G = 'B'; N = 'inventario-recalculo'; H = '*/2 * * * *'; Q = "SELECT set_config('statement_timeout', public.inv_recalculo_timeout(), false); SELECT public.cron_recalculo_en_cola('inventario');" }
  )
  # WMS: comandos según las funciones que existen en su base (migraciones de la rama del WMS)
  wms = @(
    @{ G = 'A'; N = 'wh-exceptions-expire'; H = '*/10 * * * *'; Q = 'SELECT wms_private.wh_exceptions_expire()' },
    @{ G = 'A'; N = 'wh-returns-sync'; H = '17 * * * *'; Q = 'SELECT wms_private.wh_returns_sync()' },
    @{ G = 'B'; N = 'apt-cache-turno'; H = '* * * * *'; Q = 'SELECT public.apt_read_cache_claim()' },
    @{ G = 'B'; N = 'apt-cache-lecturas'; H = '* * * * *'; Q = "SET statement_timeout='5min'; SELECT public.apt_read_cache_warm();" },
    @{ G = 'B'; N = 'apt-modelo-estadia'; H = '* * * * *'; Q = "SET statement_timeout='5min'; SELECT public.apt_models_ensure_current_core('estadia');" },
    @{ G = 'B'; N = 'apt-modelo-flujo'; H = '* * * * *'; Q = "SET statement_timeout='5min'; SELECT public.apt_models_ensure_current_core('flujo');" },
    @{ G = 'B'; N = 'inventario-recalculo'; H = '*/2 * * * *'; Q = "SET statement_timeout = '5min'; SELECT public.inv_rebuild_if_dirty();" }
  )
}[$Sistema]

function Invoke-Sql([string]$sql) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r = $sql | docker exec -i $db.C psql -U supabase_admin -p $db.P -d postgres -X -q -At -v ON_ERROR_STOP=1 2>&1
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  if ($code) { throw "Falló en $($db.C): $($r | Out-String)" }
  $r | ForEach-Object { "$_" }
}
function Get-Dolar([string]$q) { '$cron_onprem$' + $q + '$cron_onprem$' }

# pg_cron ya está precargado en la imagen de Supabase; la copia trae solo public, así que la extensión se crea aquí.
Invoke-Sql "create extension if not exists pg_cron with schema pg_catalog; grant usage on schema cron to postgres; grant all privileges on all tables in schema cron to postgres;" | Out-Null
if ((Invoke-Sql 'show cron.timezone') -notin 'GMT', 'UTC', 'Etc/UTC') { throw 'cron.timezone no es GMT/UTC: los horarios del inventario están en UTC.' }

if ($Pausar) {
  Invoke-Sql "select count(cron.alter_job(jobid, active := false)) from cron.job where active" | ForEach-Object { "Pausadas: $_" }
} elseif ($Grupo -or $Tarea) {
  $sel = @($tareas | Where-Object { ($Grupo -and $_.G -eq $Grupo) -or ($Tarea -and $_.N -eq $Tarea) })
  if (-not $sel) { throw "Nada que activar (grupo '$Grupo', tarea '$Tarea')" }
  foreach ($t in $sel) {
    Invoke-Sql "select cron.schedule('$($t.N)', '$($t.H)', $(Get-Dolar $t.Q)); select cron.alter_job(jobid, active := true) from cron.job where jobname = '$($t.N)';" | Out-Null
    Write-Host "Activada $Sistema/$($t.N) [$($t.H)]"
  }
}
Write-Host "`n== $Sistema · tareas"
Invoke-Sql "select jobname || ' | ' || schedule || ' | ' || case when active then 'activa' else 'pausada' end from cron.job order by jobname"
Write-Host "`n== $Sistema · últimas corridas (2 h)"
Invoke-Sql "select j.jobname || ' | ' || to_char(d.start_time at time zone 'America/Lima', 'HH24:MI:SS') || ' | ' || d.status || ' | ' || coalesce(extract(epoch from d.end_time - d.start_time)::int || ' s', '-') || ' | ' || left(coalesce(d.return_message, ''), 80) from cron.job_run_details d join cron.job j using (jobid) where d.start_time > now() - interval '2 hours' order by d.start_time desc limit 25"

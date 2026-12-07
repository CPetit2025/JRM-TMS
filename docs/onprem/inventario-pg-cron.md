# Inventario de tareas pg_cron (paso 2.d)

Fuente: `supabase/migrations` (515 migraciones, de `00001_initial_schema.sql` a `20261231800000_*`), `supabase/tests`
y `docs/`. Se tomó la versión **más reciente** de cada tarea y de cada función que ejecuta, incluidas las
redefiniciones por parche (`pg_get_functiondef` + `replace`). Revisión de solo lectura: no se consultó ninguna base.

## Resumen

- **19 nombres de tarea** aparecen en las migraciones: **18 vigentes** y **1 desprogramada** (`cierre-operativo-rutas`,
  reemplazada por `dispatch-midnight-lima`).
- **Ninguna tarea toca afuera.** En todo el repositorio no hay `pg_net` (`net.http_post/http_get`), extensión `http`,
  `supabase_functions.http_request`, webhooks de base, `dblink`, `COPY ... TO` ni edge functions (no existe
  `supabase/functions`). Las únicas extensiones creadas son `pg_cron`, `pgcrypto` y `uuid-ossp`.
- **Ninguna envía correos.** Los "avisos" usan `public.notif_emit()`, que solo inserta en `public.notifications`
  (campana de la app vía Realtime, con `dedupe_key`). La app tampoco tiene Resend, SMTP, nodemailer ni push de servidor.
  Ojo: `lease-envio-mensual` se llama "envío" pero solo **recuerda** a Flota/Caja que deben enviar la liquidación;
  no envía nada.
- Las 18 vigentes son **INTERNAS** → se pueden activar. Lo que hay que vigilar: las que **modifican datos de negocio**
  (cierre de rutas, vencimientos, OT preventivas, solicitudes HHEE, cierres de KPI) y las **pesadas** (inventario,
  modelos APT y caché APT), que en la nube llegaron a agotar la memoria (ver `20261231660000`).

Horario: pg_cron interpreta el cron en `cron.timezone` (en Supabase nube = GMT/UTC). Lima = UTC−5 todo el año
(sin horario de verano). **Antes de activar, confirmar en local que `SHOW cron.timezone;` devuelve `GMT`/`UTC`**; si
estuviera en `America/Lima` las tareas diarias correrían 5 horas tarde.

## Tabla de tareas vigentes

| # | job | horario (cron UTC → hora Lima) | qué hace | toca afuera | recomendación | motivo / a vigilar |
|---|---|---|---|---|---|---|
| 1 | `cmms-preventive-scheduler` | `0 11 * * *` → todos los días 06:00 | `run_preventive_scheduler('CRON')`: recorre `vw_maintenance_projections` con planes VENCIDO/URGENTE sin OT abierta y crea la OT preventiva con `generate_preventive_wo()`; deja bitácora en `preventive_scheduler_runs`. | No | Activar | Interna. **Crea OT de mantenimiento** en la base local. |
| 2 | `cmms-expire-traffic-fines` | `10 11 * * *` → 06:10 | `expire_traffic_fines()`: `UPDATE traffic_fines SET status='VENCIDA'` donde PENDIENTE y `due_date` < hoy (Lima). | No | Activar | Interna, liviana. Cambia estado de multas (depende de `now()`). |
| 3 | `lease-envio-mensual` | `5 13 * * *` → 08:05 | `lease_envio_recordatorio()`: día 1 avisa por cada contrato de alquiler ACTIVO que falta enviar la liquidación del mes anterior; desde el día 3, aviso diario de atraso (el día 2 no hace nada). Solo `notif_emit` (campana). | No | Activar | Interna. No envía correo pese al nombre. Genera notificaciones a Flota y Caja-Liquidaciones. |
| 4 | `soporte-alertas` | `*/15 * * * *` → cada 15 min | `soporte_alertas()`: avisa fallas REPORTADAS sin atención fuera de SLA (últimos 30 días) y, desde las 08:00 Lima, recordatorio/atraso del informe mensual de cada técnico de soporte. Solo `notif_emit`. | No | Activar | Interna. Solo notificaciones (deduplicadas). Depende de `now()`. |
| 5 | `desempeno-alertas` | `12 * * * *` → minuto 12 de cada hora | `desempeno_alertas()`: desde las 08:00 Lima, recordatorio/atraso del informe mensual de supervisores (`kpi_roles`); el día 1 calcula (`desempeno_calcular`) y notifica a cada conductor su índice del mes anterior. | No | Activar | Interna. Solo notificaciones; el día 1 hace un cálculo por conductor (algo de carga). |
| 6 | `kpi-historial` | `25 11 * * *` → 06:25 | `kpi_historial_job()`: hasta el día 10 (o si falta) cierra el mes anterior con `kpi_cerrar_mes()` (upsert en `kpi_historial`); el día 5 notifica que el tablero está listo. | No | Activar | Interna. Reescribe (upsert) la foto mensual de KPI. |
| 7 | `servicios-peso-apt` | `23 * * * *` → minuto 23 de cada hora (antes 06:40, cambiado en `20261006170000`) | `servicios_sync_peso_apt(NULL)`: recalcula para todos los `contract_services` el peso desde las guías de APT y lo guarda en `contract_service_peso_apt`. | No | Activar | Interna. Recorre todos los servicios: carga moderada cada hora. |
| 8 | `dispatch-midnight-lima` | `* * * * *` → cada minuto | `close_daily_dispatch_operations()`: pasa a `CIERRE_OPERATIVO` (hasta 500 por corrida) los despachos activos cuyo `daily_cutoff_at` ya pasó (00:00 Lima del día operativo). El trigger `dispatch_daily_release_event` libera la unidad e inserta avisos. | No | Activar | Interna, pero **cambia el estado de rutas**. Con una copia de varios días, en el primer minuto cerrará en bloque las rutas atrasadas (igual que haría la nube). |
| 9 | `apt-cache-turno` | `* * * * *` → cada minuto | `apt_read_cache_claim()`: limpia la cola `apt_read_cache_requests` (borra solicitudes > 1 día o con 3 intentos) y asigna la siguiente solicitud. | No | Activar | Interna. **Borra** filas viejas de la cola de caché (datos desechables). Va junto con la 10. |
| 10 | `apt-cache-lecturas` | `* * * * *` → cada minuto | `cron_recalculo_en_cola('cache')` → `apt_read_cache_warm()`: precalcula en `apt_read_cache` `apt_operational_summary`/`apt_dashboard` y la solicitud asignada; borra caché vieja (> 2 días o de otra versión). Usa `apt_read_cache_actor()` (se hace pasar por un usuario activo con acceso APT dentro de la transacción). | No | Activar (con las pesadas) | Interna. **Pesada**; comparte turno (`cron_recalculo_pesado`) con 12, 14 y 15. |
| 11 | `transport-margin-expire` | `10 5 * * *` → 00:10 | `transport_margin_expire()`: desactiva ampliaciones de margen de transporte vencidas (`active=false`, `revoke_reason='Vencida'`) y recalcula el saldo con `transport_margin_refresh()`. | No | Activar | Interna. Modifica márgenes comerciales (depende de `now()`). |
| 12 | `inventario-recalculo` | `*/2 * * * *` → cada 2 min | `set_config('statement_timeout', inv_recalculo_timeout())` (20 min si `inv_layers` vacía, si no 5 min) + `cron_recalculo_en_cola('inventario')` → `inv_rebuild_if_dirty()`: si el inventario está "sucio" o vacío, `inv_rebuild()` completo (TRUNCATE y rehace tablas derivadas UNLOGGED, incluye sinceramiento SF y contratos ocultos) y `inv_cache_refresh()`. Espera hasta 20 s el turno. | No | Activar (con las pesadas) | Interna. **La más pesada.** Si la copia trae vacías las tablas UNLOGGED (`inv_layers`, `inv_stock_cache`, `inv_read_cache`), la primera corrida es un recálculo completo de hasta 20 min. Su migración conserva el estado `active`: en la nube puede estar pausada a mano. |
| 13 | `hhee-rutas-fuera-de-horario` | `*/10 * * * *` → cada 10 min | `hhee_auto_route_requests()` (versión `20261029090000`): si `hhee_settings.auto_route_requests` está activo, para rutas propias EN_CURSO/EN RUTA/RETORNO crea o actualiza el borrador de solicitud de horas extra (`hhee_route_request_for`, versión por tramos de `20261031090000`) y avisa al responsable. | No | Activar | Interna, pero **crea solicitudes HHEE** y notificaciones. Depende de `now()` y del estado de rutas. |
| 14 | `apt-modelo-estadia` | `* * * * *` → cada minuto | `cron_recalculo_en_cola('estadia')` → `apt_models_ensure_current_core('estadia')`: si hubo carga APT o cambio de parámetros posterior al último cálculo, ejecuta `apt_rebuild()`. | No | Activar (con las pesadas) | Interna. **Pesada** cuando hay carga nueva; si no, termina en milisegundos. |
| 15 | `apt-modelo-flujo` | `* * * * *` → cada minuto | Igual que 14 con `apt_flow_rebuild_core()`. | No | Activar (con las pesadas) | Interna. **Pesada** cuando hay carga nueva. |
| 16 | `kpi-equipos-cierre` | `7 * * * *` → minuto 7 de cada hora | `kpi_eq_job()`: cierra automáticamente (foto en `kpi_eq_cierres`) los periodos SEMANAL/QUINCENAL/MENSUAL vencidos sin cierre (ventana de arranque 8 semanas/6 quincenas/3 meses) y notifica el último. | No | Activar | Interna. **Crea cierres oficiales** de indicadores por equipo (el revisor puede reabrir). |
| 17 | `fr-dt-004-gps` | `*/15 * * * *` → cada 15 min | `dispatch_gps_milestones_job()`: para despachos (≤ 45 días) con puntos GPS nuevos calcula salida de planta, llegada/salida por parada y retorno (`dispatch_compute_gps_milestones`). | No | Activar | Interna. Solo sirve si llegan puntos GPS a la base local (app de conductores sigue en la nube hasta la fase 4). |
| 18 | `fr-dt-004-aprender` | `40 10 * * *` → 05:40 | `geo_points_learn()`: ajusta `geo_points` DESTINO (no corregidos a mano) con la mediana de llegadas precisas (±50 m, 2 o más). | No | Activar | Interna, liviana. Upsert en `geo_points`. |

## Tarea desprogramada (no activar)

| job | horario | qué hacía | estado |
|---|---|---|---|
| `cierre-operativo-rutas` | `0 5 * * *` → 00:00 Lima | `dispatch_midnight_close()`: cerraba con `dispatch_operational_close()` las rutas propias de días anteriores. | Creada en `20261011090000`, **desprogramada** en `20261011110000_daily_route_cutoff.sql` y reemplazada por `dispatch-midnight-lima` (#8). No reactivar: duplicaría el cierre. |

Nota: `apt-cache-lecturas`, `apt-modelo-estadia`, `apt-modelo-flujo` e `inventario-recalculo` fueron reprogramadas
varias veces; su comando vigente es el que pasa por `cron_recalculo_en_cola()` (turno único) y, en inventario, con
el límite de `inv_recalculo_timeout()`. `apt-cache-turno` no fue tocada después de `20261012100000` y sigue vigente.

## Recomendaciones de activación en local

1. Verificar `SHOW cron.timezone;` (debe ser GMT/UTC) y que `pg_cron` esté en la base `postgres`.
2. Activar primero las livianas (grupo A). Las tareas solo afectan la copia local, pero ten en cuenta que
   `copiar-produccion.ps1` reemplaza el esquema `public` completo: lo que generen se pierde en la siguiente copia.
3. Las pesadas (grupo B) solo tienen trabajo real cuando los robots del ERP escriban en la base local (paso 2.f).
   Activarlas al final, de a una, mirando memoria/CPU del contenedor `supabase-db` y `cron.job_run_details`.
4. Si la copia local se usa en paralelo con la nube, los usuarios que entren a la local verán avisos y cambios
   (rutas cerradas, OT, HHEE) generados en la local, distintos de los de la nube.

## SQL para activar en local (solo internas: las 18 vigentes)

```sql
-- Revisar antes: debe devolver GMT o UTC
SHOW cron.timezone;

-- Grupo A: livianas / de negocio
SELECT cron.schedule('cmms-preventive-scheduler', '0 11 * * *', $cron$SELECT public.run_preventive_scheduler('CRON')$cron$);
SELECT cron.schedule('cmms-expire-traffic-fines', '10 11 * * *', $cron$SELECT public.expire_traffic_fines()$cron$);
SELECT cron.schedule('lease-envio-mensual', '5 13 * * *', $cron$SELECT public.lease_envio_recordatorio()$cron$);
SELECT cron.schedule('soporte-alertas', '*/15 * * * *', $cron$SELECT public.soporte_alertas()$cron$);
SELECT cron.schedule('desempeno-alertas', '12 * * * *', $cron$SELECT public.desempeno_alertas()$cron$);
SELECT cron.schedule('kpi-historial', '25 11 * * *', $cron$SELECT public.kpi_historial_job()$cron$);
SELECT cron.schedule('servicios-peso-apt', '23 * * * *', $cron$SELECT public.servicios_sync_peso_apt(NULL)$cron$);
SELECT cron.schedule('dispatch-midnight-lima', '* * * * *', $job$SELECT public.close_daily_dispatch_operations();$job$);
SELECT cron.schedule('transport-margin-expire', '10 5 * * *', 'SELECT public.transport_margin_expire();');
SELECT cron.schedule('hhee-rutas-fuera-de-horario', '*/10 * * * *', $cron$SELECT public.hhee_auto_route_requests()$cron$);
SELECT cron.schedule('kpi-equipos-cierre', '7 * * * *', $cron$SELECT public.kpi_eq_job()$cron$);
SELECT cron.schedule('fr-dt-004-gps', '*/15 * * * *', 'SELECT public.dispatch_gps_milestones_job()');
SELECT cron.schedule('fr-dt-004-aprender', '40 10 * * *', 'SELECT public.geo_points_learn()');

-- Grupo B: recálculos pesados (activar al final, de a uno, vigilando memoria)
SELECT cron.schedule('apt-cache-turno', '* * * * *', $job$SELECT public.apt_read_cache_claim()$job$);
SELECT cron.schedule('apt-cache-lecturas', '* * * * *', $c$SET statement_timeout='5min'; SELECT public.cron_recalculo_en_cola('cache');$c$);
SELECT cron.schedule('apt-modelo-estadia', '* * * * *', $c$SET statement_timeout='5min'; SELECT public.cron_recalculo_en_cola('estadia');$c$);
SELECT cron.schedule('apt-modelo-flujo', '* * * * *', $c$SET statement_timeout='5min'; SELECT public.cron_recalculo_en_cola('flujo');$c$);
SELECT cron.schedule('inventario-recalculo', '*/2 * * * *',
  $c$SELECT set_config('statement_timeout', public.inv_recalculo_timeout(), false); SELECT public.cron_recalculo_en_cola('inventario');$c$);

-- NO activar: 'cierre-operativo-rutas' (desprogramada, reemplazada por dispatch-midnight-lima)

-- Comprobación
SELECT jobid, jobname, schedule, active FROM cron.job ORDER BY jobname;
-- Pausar una sin borrarla:  SELECT cron.alter_job(jobid, active := false) FROM cron.job WHERE jobname = '...';
```

Nota: en pg_cron 1.3+ `cron.schedule` con un nombre ya existente actualiza el job, así que el bloque se puede
volver a ejecutar sin duplicar.

## Migraciones donde aparece cada tarea

| job | migraciones (programación) | función vigente definida en |
|---|---|---|
| `cmms-preventive-scheduler` | `20260927160000_f5_planificacion_preventiva.sql` | mismo archivo (`run_preventive_scheduler`, `generate_preventive_wo`) |
| `cmms-expire-traffic-fines` | `20260928090000_f9_cumplimiento.sql` | mismo archivo |
| `lease-envio-mensual` | `20261005130000_alquiler_envio_mensual.sql` | mismo archivo; `notif_emit` en `20261004120000_notificaciones_por_rol.sql` |
| `soporte-alertas` | `20261005150000_soporte_mecanico.sql` | mismo archivo |
| `desempeno-alertas` | `20261005180000_desempeno_por_rol.sql` | mismo archivo |
| `kpi-historial` | `20261006120000_kpi_tablero.sql` | mismo archivo (`kpi_historial_job`, `kpi_cerrar_mes`) |
| `servicios-peso-apt` | `20261006130000_servicios_peso_apt.sql` (06:40) → `20261006170000_tercero_tax_id_peso_apt_async.sql` (cada hora) | `20261006130000_servicios_peso_apt.sql` |
| `cierre-operativo-rutas` (desprogramada) | `20261011090000_cierre_operativo_rutas.sql` → unschedule en `20261011110000_daily_route_cutoff.sql` | `20261011090000_cierre_operativo_rutas.sql` |
| `dispatch-midnight-lima` | `20261011110000_daily_route_cutoff.sql` | mismo archivo |
| `apt-cache-turno` | `20261012100000_apt_cache_lecturas.sql` | mismo archivo |
| `apt-cache-lecturas` | `20261012100000_apt_cache_lecturas.sql` → `20261231660000_cron_recalculos_en_cola.sql` | `20261012100000` (`apt_read_cache_warm`); `cron_recalculo_en_cola` en `20261231760000_recalculo_inventario_espera_turno.sql` |
| `transport-margin-expire` | `20261015100000_transport_margin_override.sql` | mismo archivo |
| `inventario-recalculo` | `20261020130000_inventario_recalculo_programado.sql` → `20261020170000_inventario_lecturas_rapidas.sql` → `20261231660000_cron_recalculos_en_cola.sql` → `20261231710000_inventario_recalculo_tras_reinicio.sql` (incluye `cron.alter_job` para conservar pausa) | `inv_rebuild_if_dirty` en `20261020200000_inventario_tablas_derivadas_sin_wal.sql`; `inv_rebuild` parchado en `20261020200000`, `20261231260000_inv_contratos_ocultos.sql`, `20261231720000_inv_sinceramiento_almacen_sf.sql`; `cron_recalculo_en_cola` en `20261231760000` |
| `hhee-rutas-fuera-de-horario` | `20261021100000_rutas_auxiliar_hhee_automatica.sql` | `hhee_auto_route_requests` en `20261029090000_gestion_personal.sql`; `hhee_route_request_for` en `20261031090000_personal_turnos_tramos.sql` |
| `apt-modelo-estadia` | `20261103150000_apt_automatic_model_recovery.sql` → `20261231660000_cron_recalculos_en_cola.sql` | `20261103150000`; `cron_recalculo_en_cola` en `20261231760000` |
| `apt-modelo-flujo` | `20261103150000_apt_automatic_model_recovery.sql` → `20261231660000_cron_recalculos_en_cola.sql` | ídem |
| `kpi-equipos-cierre` | `20261231290000_indicadores_equipos.sql` | mismo archivo |
| `fr-dt-004-gps` | `20261231670000_tms_geocercas_fr_dt_004.sql` | mismo archivo |
| `fr-dt-004-aprender` | `20261231670000_tms_geocercas_fr_dt_004.sql` | mismo archivo |

Otras referencias: `supabase/tests/` (f5, f9, caja_c82, c84, c147, c162, c244, c247 comprueban nombres/horarios),
`docs/onprem/contexto.md`, `docs/onprem/arquitectura.md`, `docs/alquiler-valorizacion.md`, `docs/hhee-flujo-simple.md`,
`docs/cmms/05-fase5-preventivos.md`, `docs/cmms/09-fase9-cumplimiento.md`, `onprem/copiar-produccion.ps1`.

## Dudas abiertas

- Los documentos hablan de "19 tareas": las migraciones dan 18 vigentes + 1 desprogramada. Conviene confirmarlo
  contra la nube (consulta de solo lectura `SELECT jobname, schedule, active FROM cron.job;`) por si alguna se creó o
  pausó a mano desde el panel de Supabase, sin migración. En particular, saber si `inventario-recalculo` está pausada.
- Si `pg_dump` de la copia omitió los datos de tablas UNLOGGED, el primer `inventario-recalculo` será completo (hasta 20 min).

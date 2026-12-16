-- Alertas de ruta sin señal GPS (pedido del usuario 16-dic-2026: «cada 30 minutos enviar una alerta a las app que no
-- están activas»). Idempotente: se vuelve a aplicar después de cada copia de producción (aplicar-parches.ps1).
--
-- Capa 1 (servidor): cada 5 min pg_cron busca los despachos EN RUTA de hoy cuyo celular no envía GPS hace 30 min o
--   más. Por cada uno deja una fila en gps_signal_alerts (como mucho una cada 30 min por despacho) y un aviso en la
--   campana del panel para monitoreo / torre de control.
-- Capa 2 (push): el celular registra su token de Firebase con native_push_register (misma credencial del dispositivo
--   que usa native_tracking_sync). onprem\alertas-gps\enviar-push.mjs toma las alertas sin enviar
--   (gps_alerts_pending_push), manda el push que despierta la app y marca el resultado (gps_alert_mark_push).
begin;

alter table public.driver_tracking_devices
  add column if not exists push_token text,
  add column if not exists push_token_at timestamptz;

create table if not exists public.gps_signal_alerts (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  dispatch_id uuid not null references public.dispatches(id) on delete cascade,
  driver_id uuid not null references public.drivers(id) on delete cascade,
  last_signal_at timestamptz,
  minutes_silent integer not null,
  push_sent_at timestamptz,
  push_result text,
  recovered_at timestamptz
);
create index if not exists gps_signal_alerts_dispatch_idx on public.gps_signal_alerts (dispatch_id, created_at desc);
create index if not exists gps_signal_alerts_pending_idx on public.gps_signal_alerts (created_at) where push_sent_at is null;

alter table public.gps_signal_alerts enable row level security;
drop policy if exists gps_signal_alerts_read on public.gps_signal_alerts;
create policy gps_signal_alerts_read on public.gps_signal_alerts for select to authenticated
  using (public.is_tms_admin() or public.has_tms_read_permission('monitoreo') or public.has_tms_read_permission('torre-control'));
revoke all on public.gps_signal_alerts from anon;
grant select on public.gps_signal_alerts to authenticated;

-- Regla visible en la configuración de notificaciones: ahí se cambia quién la recibe o se apaga
insert into public.notif_reglas (evento, categoria, descripcion, severidad, permisos, al_solicitante, activo)
values ('RUTA_SIN_SENAL_GPS', 'DESPACHO', 'Ruta en curso sin señal GPS del celular (30 min o más)', 'warn',
        array['monitoreo', 'torre-control'], false, true)
on conflict (evento) do nothing;

-- Detector. p_minutes: minutos sin señal para alertar, y también cada cuánto se repite la alerta del mismo despacho.
create or replace function public.gps_detect_silent_routes(p_minutes integer default 30)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_min integer := greatest(coalesce(p_minutes, 30), 5);
  v_today date := (now() at time zone 'America/Lima')::date;
  r record;
  n integer := 0;
  v_aviso boolean;
  v_perms text[];
begin
  select activo, permisos into v_aviso, v_perms from public.notif_reglas where evento = 'RUTA_SIN_SENAL_GPS';
  v_aviso := coalesce(v_aviso, true);
  v_perms := coalesce(v_perms, array['monitoreo', 'torre-control']);

  -- Rutas que volvieron a enviar: se cierra su alerta abierta (sirve para medir cuánto tardan en reactivarse)
  update public.gps_signal_alerts a
     set recovered_at = now()
   where a.recovered_at is null
     and exists (select 1 from public.route_track_points p
                  where p.dispatch_id = a.dispatch_id and p.recorded_at > a.created_at);

  for r in
    with act as (
      select d.id, d.driver_id, d.vehicle_plate, d.dispatch_number, d.site_id,
             coalesce(d.departure_time, d.start_odometer_at, d.scheduled_departure, d.created_at) as salida
        from public.dispatches d
       where d.status in ('EN_CURSO', 'EN RUTA')
         and d.driver_id is not null
         and coalesce(d.vehicle_plate, '') <> 'EXTERNO'
         and (coalesce(d.scheduled_departure, d.created_at) at time zone 'America/Lima')::date = v_today
    ), sig as (
      select a.*,
             greatest((select max(p.recorded_at) from public.route_track_points p where p.dispatch_id = a.id),
                      (select pr.recorded_at from public.driver_app_presence pr where pr.driver_id = a.driver_id)) as ultima
        from act a
    )
    select s.*, dr.first_name, dr.last_name,
           floor(extract(epoch from now() - coalesce(s.ultima, s.salida)) / 60)::int as minutos
      from sig s
      join public.drivers dr on dr.id = s.driver_id
     where coalesce(s.ultima, s.salida) < now() - make_interval(mins => v_min)
       and not exists (select 1 from public.gps_signal_alerts g
                        where g.dispatch_id = s.id and g.created_at > now() - make_interval(mins => v_min - 2))
  loop
    insert into public.gps_signal_alerts (dispatch_id, driver_id, last_signal_at, minutes_silent)
    values (r.id, r.driver_id, r.ultima, r.minutos);

    -- Regla apagada: el push al celular sigue, solo se omite el aviso en la campana del panel
    if not v_aviso then n := n + 1; continue; end if;
    insert into public.notifications (evento, categoria, severidad, titulo, cuerpo, link, permisos, dedupe_key)
    values ('RUTA_SIN_SENAL_GPS', 'DESPACHO', case when r.minutos >= 60 then 'crit' else 'warn' end,
            'Ruta sin señal GPS: ' || coalesce(nullif(btrim(concat_ws(' ', r.first_name, r.last_name)), ''), 'Conductor'),
            coalesce(r.vehicle_plate, 'Sin placa') || coalesce(' · despacho ' || r.dispatch_number::text, '') ||
              ' · ' || r.minutos || ' min sin enviar ubicación' ||
              case when r.ultima is null then ' (no envió ningún punto desde la salida)' else '' end ||
              '. Si sigue sin señal, llame al conductor.',
            '/torre-control?despacho=' || r.id,
            v_perms,
            'gps-silencio:' || r.id || ':' || floor(extract(epoch from now()) / (v_min * 60))::bigint)
    on conflict do nothing;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.gps_detect_silent_routes(integer) from public, anon, authenticated;

-- El celular registra (o cambia) su token de Firebase. Misma validación que native_tracking_sync.
create or replace function public.native_push_register(p_token text, p_push text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_id uuid;
begin
  if p_token is null or length(p_token) <> 64 or p_push is null or length(p_push) not between 20 and 4096 then
    return jsonb_build_object('success', false, 'error', 'Datos no válidos');
  end if;
  select t.id into v_id
    from public.driver_tracking_devices t
    join public.drivers d on d.id = t.driver_id and d.is_active and d.profile_id = t.profile_id
    join public.profiles p on p.id = t.profile_id and p.is_active
   where t.token_hash = public.tracking_token_hash(p_token) and t.revoked_at is null;
  if v_id is null then return jsonb_build_object('success', false, 'error', 'Dispositivo no autorizado'); end if;
  -- Un token de Firebase es de un solo teléfono: si otro dispositivo lo tenía (reinstalación), se le quita
  update public.driver_tracking_devices set push_token = null where push_token = p_push and id <> v_id;
  update public.driver_tracking_devices set push_token = p_push, push_token_at = now() where id = v_id;
  return jsonb_build_object('success', true);
end $$;
revoke all on function public.native_push_register(text, text) from public;
grant execute on function public.native_push_register(text, text) to anon, authenticated;

-- Para el enviador (solo postgres / service_role): alertas de las últimas 2 h sin push, con los tokens del conductor
create or replace function public.gps_alerts_pending_push()
returns jsonb
language sql
security definer
set search_path to 'public', 'pg_temp'
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'dispatch_id', a.dispatch_id, 'minutes', a.minutes_silent,
           'tokens', (select coalesce(jsonb_agg(t.push_token), '[]'::jsonb)
                        from public.driver_tracking_devices t
                       where t.driver_id = a.driver_id and t.revoked_at is null and t.push_token is not null))
         order by a.id), '[]'::jsonb)
    from public.gps_signal_alerts a
   where a.push_sent_at is null and a.created_at > now() - interval '2 hours';
$$;
revoke all on function public.gps_alerts_pending_push() from public, anon, authenticated;

create or replace function public.gps_alert_mark_push(p_id bigint, p_result text, p_invalid_tokens text[] default '{}')
returns void
language sql
security definer
set search_path to 'public', 'pg_temp'
as $$
  update public.gps_signal_alerts set push_sent_at = now(), push_result = left(p_result, 500) where id = p_id;
  -- Tokens que Firebase dio por inválidos (app desinstalada): se borran para no reintentar
  update public.driver_tracking_devices set push_token = null where push_token = any(coalesce(p_invalid_tokens, '{}'));
$$;
revoke all on function public.gps_alert_mark_push(bigint, text, text[]) from public, anon, authenticated;

-- Cada 5 min; la alerta del mismo despacho se repite cada 30 min mientras siga sin señal
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'gps-rutas-sin-senal';
  perform cron.schedule('gps-rutas-sin-senal', '*/5 * * * *', 'select public.gps_detect_silent_routes(30)');
end $$;

commit;

-- Supervisor de flota: responsable fijo de las órdenes de trabajo de mantenimiento.
-- mant_settings (fila única id=1) guarda quién es; el formulario de Nueva OT lo asigna como responsable.
-- Idempotente: se vuelve a aplicar después de cada copia de producción (aplicar-parches.ps1).
-- Valor inicial: Alejandro Camargo (rol Supervisor de Transporte), indicado por el usuario el 12-dic-2026.
-- Si se quiere otro supervisor, actualizar mant_settings.supervisor_flota_id; el parche no lo pisa si ya tiene valor.
begin;

alter table public.mant_settings
  add column if not exists supervisor_flota_id uuid references public.profiles(id) on delete set null;

comment on column public.mant_settings.supervisor_flota_id is
  'Supervisor de flota: responsable por defecto (y fijo en el alta) de las OT de mantenimiento';

update public.mant_settings s
   set supervisor_flota_id = (
         select p.id
           from public.profiles p
           join public.roles r on r.id = p.role_id
          where p.is_active
            and r.name = 'Supervisor de Transporte'
            and p.first_name ilike 'alejandro%'
            and p.last_name ilike '%camargo%'
          order by p.created_at
          limit 1),
       updated_at = now()
 where s.id = 1
   and s.supervisor_flota_id is null;

-- Personal asignable a una OT. La RLS de profiles solo deja ver el propio perfil a quien no es administrador, así que
-- el formulario no podía listar al supervisor ni a los mecánicos. Devuelve solo id, nombre y rol de los perfiles activos
-- de Supervisor de Transporte y Soporte Mecánico (más el supervisor de flota configurado), y solo a quien ve OT.
create or replace function public.mant_ot_personal()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_sup uuid;
begin
  if auth.uid() is not null and not public.has_tms_read_permission('mantenimiento-ot') then
    return jsonb_build_object('supervisor_flota_id', null, 'personal', '[]'::jsonb);
  end if;
  select supervisor_flota_id into v_sup from public.mant_settings where id = 1;
  return jsonb_build_object(
    'supervisor_flota_id', v_sup,
    'personal', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id,
               'nombre', nullif(trim(regexp_replace(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, ''), '\s+', ' ', 'g')), ''),
               'rol', r.name)
             order by p.first_name, p.last_name)
        from public.profiles p
        left join public.roles r on r.id = p.role_id
       where p.is_active
         and (r.name in ('Supervisor de Transporte', 'Soporte Mecánico') or p.id = v_sup)), '[]'::jsonb));
end
$fn$;

revoke all on function public.mant_ot_personal() from public, anon;
grant execute on function public.mant_ot_personal() to authenticated;

do $$
begin
  if not exists (select 1 from public.mant_settings where id = 1 and supervisor_flota_id is not null) then
    raise warning 'supervisor-flota: no se encontró a Alejandro Camargo activo; el formulario mostrará la lista de supervisores';
  end if;
end $$;

commit;
